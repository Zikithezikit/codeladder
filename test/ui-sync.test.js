// Tests for the file sync between the editor and the exercise folder in the
// guest (src/ui/sync.js), with a fake VM.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

import { FOLDER_FAILED_NOTE, RESTARTED_NOTE } from '../src/ui/shell-text.js';
import {
  conflictNotice, createFileSync, ensureFolder, folderPreparer, notTextNotice, takenNotice,
} from '../src/ui/sync.js';

const encode = (text) => new TextEncoder().encode(text);
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fakeVm({ status = 0 } = {}) {
  const listeners = new Map();
  const vm = {
    generation: 1,
    status,
    puts: [],
    watches: [],
    putFiles(dir, files) {
      vm.puts.push({ dir, files });
      return vm.putResult ? vm.putResult() : Promise.resolve(vm.status);
    },
    watchFile(dir, name) {
      vm.watches.push(`${dir}/${name}`);
    },
    on(event, fn) {
      listeners.set(event, fn);
      return () => listeners.delete(event);
    },
    /** clmux reports the watched file (CLFILE). */
    fileChanged(change) {
      listeners.get('fileChanged')?.(change);
    },
    listening: () => listeners.size,
  };
  return vm;
}

/** An editor, a fake VM and the sync between them. */
function setup({ text = 'int x;\n', delayMs, vm = fakeVm(), undoKey } = {}) {
  const editor = { text, sets: [] };
  const notes = [];
  const quiet = [];
  const announced = [];
  const guestChanges = [];
  const sync = createFileSync({
    vm,
    on: vm.on,
    dir: 'copy-file',
    name: 'copy_file.c',
    getText: () => editor.text,
    setText: (t) => {
      editor.sets.push(t);
      editor.text = t;
    },
    notify: (t) => notes.push(t),
    note: (t) => quiet.push(t),
    announce: (t) => announced.push(t),
    onGuestChange: () => guestChanges.push(1),
    ...(delayMs === undefined ? {} : { delayMs }),
    ...(undoKey === undefined ? {} : { undoKey }),
  });
  const type = (t) => {
    editor.text = t;
    sync.edited();
  };
  const guest = (data) => vm.fileChanged({ dir: 'copy-file', name: 'copy_file.c', data: typeof data === 'string' ? encode(data) : data });
  return { vm, editor, notes, quiet, announced, guestChanges, sync, type, guest };
}

const ex = {
  slug: 'copy-file',
  files: { solution: 'copy_file.c', header: 'copy_file.h', test: 'test_copy_file.c' },
  contents: {
    'copy_file.h': 'header',
    'test_copy_file.c': 'tests',
    'ladder.h': 'harness',
    'input.bin': new Uint8Array([1, 2, 3]),
  },
};
const loadFiles = async () => ({ 'upper.c': 'demo', Makefile: 'test: ...' });

/** The folder written as the exercise page does: the sync sees the solution's write. */
const writeFolder = (vm, sync, solutionText) => ensureFolder({
  vm, ex, solutionText, loadFiles,
  putFiles: (dir, files) => sync.track(files['copy_file.c'], vm.putFiles(dir, files)),
});

describe('file sync', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => mock.timers.reset());

  test('writes the editor text 500 ms after the last edit', () => {
    const { vm, type } = setup();
    type('int a;\n');
    mock.timers.tick(400);
    type('int ab;\n');
    mock.timers.tick(499);
    assert.equal(vm.puts.length, 0);
    mock.timers.tick(1);
    assert.deepEqual(vm.puts, [{ dir: 'copy-file', files: { 'copy_file.c': 'int ab;\n' } }]);
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1);
  });

  test('an edit undone before the delay writes nothing', () => {
    const { vm, type } = setup({ text: 'int x;\n' });
    type('int y;\n');
    type('int x;\n');
    mock.timers.tick(1000);
    assert.equal(vm.puts.length, 0);
  });

  test('a guest change that replaces the editor text is announced; one that matches it is not', () => {
    const { editor, announced, guest } = setup({ text: 'int x;\n' });
    guest('int x;\n');
    assert.deepEqual(announced, []);
    guest('int x; /* vi */\n');
    assert.equal(editor.text, 'int x; /* vi */\n');
    assert.deepEqual(announced, [takenNotice('copy_file.c')]);
    assert.match(takenNotice('copy_file.c'), /^copy_file\.c was updated from the terminal \(Ctrl\+Z in the editor undoes it\)\.$/);
  });

  test('a guest change that replaces the editor text is also shown, quietly, with the undo key given', () => {
    const { quiet, notes, announced, guest } = setup({ text: 'int x;\n', undoKey: '⌘Z' });
    guest('int x;\n');
    assert.deepEqual(quiet, []);
    guest('int x; /* vi */\n');
    const text = 'copy_file.c was updated from the terminal (⌘Z in the editor undoes it).';
    assert.equal(takenNotice('copy_file.c', '⌘Z'), text);
    assert.deepEqual(quiet, [text]);
    assert.deepEqual(announced, [text]);
    assert.deepEqual(notes, [], 'not a notice: nothing was overwritten');
  });

  test('the undo key defaults to Ctrl+Z', () => {
    const { quiet, guest } = setup({ text: 'int x;\n' });
    guest('int y;\n');
    assert.deepEqual(quiet, ['copy_file.c was updated from the terminal (Ctrl+Z in the editor undoes it).']);
  });

  test('takes a guest change when the editor is clean', () => {
    const { vm, editor, notes, guestChanges, guest } = setup();
    guest('int changed_in_vi;\n');
    assert.deepEqual(editor.sets, ['int changed_in_vi;\n']);
    assert.deepEqual(notes, []);
    assert.equal(guestChanges.length, 1);
    // The editor's onChange calls edited(): nothing to write back.
    mock.timers.tick(1000);
    assert.equal(vm.puts.length, 0);
  });

  test('conflict keeps the editor and notifies', () => {
    const { vm, editor, notes, guestChanges, type, guest } = setup();
    type('int typed;\n');
    mock.timers.tick(100);
    guest('int from_vi;\n');
    assert.equal(editor.text, 'int typed;\n');
    assert.deepEqual(editor.sets, []);
    assert.deepEqual(vm.puts.map((p) => p.files), [{ 'copy_file.c': 'int typed;\n' }]);
    assert.deepEqual(notes, ["copy_file.c was changed in the terminal and replaced by the editor's version."]);
    assert.equal(notes[0], conflictNotice('copy_file.c'));
    assert.equal(guestChanges.length, 1);
    mock.timers.tick(1000); // the pending write was the one just made
    assert.equal(vm.puts.length, 1);
  });

  test('ignores a guest file over the limit', () => {
    const { vm, editor, notes, guestChanges, guest } = setup();
    guest(null);
    assert.equal(editor.text, 'int x;\n');
    assert.deepEqual(editor.sets, []);
    assert.deepEqual(notes, ['copy_file.c in the terminal is too large or not text; the editor keeps its version.']);
    assert.equal(notes[0], notTextNotice('copy_file.c'));
    assert.equal(guestChanges.length, 1);
    assert.equal(vm.puts.length, 0);
  });

  test('ignores a guest file that is not UTF-8 text', () => {
    const { editor, notes, guest } = setup();
    guest(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0xff, 0xfe]));
    guest(new Uint8Array([0x61, 0x00, 0x62]));
    assert.deepEqual(editor.sets, []);
    assert.deepEqual(notes, [notTextNotice('copy_file.c'), notTextNotice('copy_file.c')]);
  });

  test('an empty guest file is text', () => {
    const { editor, guest } = setup();
    guest(new Uint8Array(0));
    assert.deepEqual(editor.sets, ['']);
  });

  test("the page's own writes coming back are not guest changes", async () => {
    const { editor, notes, guestChanges, type, guest } = setup();
    type('int one;\n');
    mock.timers.tick(500);
    type('int two;\n');
    mock.timers.tick(500);
    type('int three;\n'); // not written yet
    // clmux reports each PUT of the watched file.
    guest('int one;\n');
    guest('int two;\n');
    assert.deepEqual(editor.sets, []);
    assert.deepEqual(notes, []);
    assert.equal(guestChanges.length, 0);
    // A stale report after a newer one is a change again.
    guest('int one;\n');
    assert.equal(guestChanges.length, 1);
    assert.deepEqual(notes, [conflictNotice('copy_file.c')]);
  });

  test('reset writes the text at once and drops a pending write', async () => {
    const { vm, type, sync } = setup();
    type('int typed;\n');
    await sync.reset('int stub;\n');
    assert.deepEqual(vm.puts.map((p) => p.files), [{ 'copy_file.c': 'int stub;\n' }]);
    mock.timers.tick(1000);
    assert.equal(vm.puts.length, 1);
  });

  test('dispose writes a pending edit and stops listening', () => {
    const { vm, type, sync, guest, editor } = setup();
    type('int last;\n');
    sync.dispose();
    assert.deepEqual(vm.puts.map((p) => p.files), [{ 'copy_file.c': 'int last;\n' }]);
    assert.equal(vm.listening(), 0);
    guest('int later;\n');
    assert.deepEqual(editor.sets, []);
    mock.timers.tick(1000);
    assert.equal(vm.puts.length, 1);
  });

  test('a write Linux did not take leaves the edit unsynced', async () => {
    const { vm, editor, notes, type, guest } = setup();
    vm.status = -1; // timed out, or Linux restarted
    const warn = mock.method(console, 'warn', () => {});
    type('int typed;\n');
    mock.timers.tick(500);
    await settle();
    // The guest still has the old text; the learner saves it from vi.
    guest('int x; /* vi */\n');
    assert.equal(editor.text, 'int typed;\n');
    assert.deepEqual(editor.sets, []);
    assert.deepEqual(notes, [conflictNotice('copy_file.c')]);
    assert.deepEqual(vm.puts.map((p) => p.files['copy_file.c']), ['int typed;\n', 'int typed;\n']);
    await settle();
    warn.mock.restore();
  });

  test('a write that throws leaves the edit unsynced too', async () => {
    const { vm, editor, notes, type, guest } = setup();
    vm.putFiles = () => Promise.reject(new Error('Linux did not start'));
    const warn = mock.method(console, 'warn', () => {});
    type('int typed;\n');
    mock.timers.tick(500);
    await settle();
    guest('int x; /* vi */\n');
    assert.equal(editor.text, 'int typed;\n');
    assert.deepEqual(notes, [conflictNotice('copy_file.c')]);
    await settle();
    assert.equal(warn.mock.callCount(), 2); // the write and the one after the conflict
    warn.mock.restore();
  });

  test('the next edit tries a failed write again', async () => {
    const { vm, editor, sync } = setup();
    vm.status = -1;
    const warn = mock.method(console, 'warn', () => {});
    editor.text = 'int stub;\n';
    await sync.reset(editor.text);
    vm.status = 0;
    sync.edited(); // the learner types on
    mock.timers.tick(500);
    assert.deepEqual(vm.puts.map((p) => p.files['copy_file.c']), ['int stub;\n', 'int stub;\n']);
    warn.mock.restore();
  });

  test('a write that ends after a guest change does not hide it', async () => {
    const { vm, editor, notes, type, guest } = setup();
    let finish;
    vm.putFiles = () => new Promise((resolve) => { finish = resolve; });
    type('int typed;\n');
    mock.timers.tick(500);
    guest('int typed;\n');             // clmux reports the PUT
    guest('int typed; /* vi */\n');    // then the learner saves in vi
    assert.equal(editor.text, 'int typed; /* vi */\n');
    finish(0);
    await settle();
    guest('int typed; /* vi again */\n');
    assert.equal(editor.text, 'int typed; /* vi again */\n');
    assert.deepEqual(notes, []);
  });

  test('other files and folders are not the solution', () => {
    const { vm, editor } = setup();
    vm.fileChanged({ dir: 'copy-file', name: 'copy_file.h', data: encode('x') });
    vm.fileChanged({ dir: 'other', name: 'copy_file.c', data: encode('x') });
    assert.deepEqual(editor.sets, []);
  });
});

describe('exercise folder', () => {
  test('writes the demos, the solution, header, tests, ladder.h, Makefile and extra files', async () => {
    const vm = fakeVm();
    await ensureFolder({ vm, ex, solutionText: 'int mine;\n', loadFiles });
    assert.deepEqual(vm.puts, [{
      dir: 'copy-file',
      files: {
        'upper.c': 'demo',
        Makefile: 'test: ...',
        'copy_file.h': 'header',
        'test_copy_file.c': 'tests',
        'ladder.h': 'harness',
        'input.bin': new Uint8Array([1, 2, 3]),
        'copy_file.c': 'int mine;\n',
      },
    }]);
  });

  test('writes the folder once per generation', async () => {
    const vm = fakeVm();
    await Promise.all([
      ensureFolder({ vm, ex, solutionText: 'a', loadFiles }),
      ensureFolder({ vm, ex, solutionText: 'a', loadFiles }),
    ]);
    await ensureFolder({ vm, ex, solutionText: 'b', loadFiles });
    assert.equal(vm.puts.length, 1);
    // Another exercise has its own folder.
    await ensureFolder({ vm, ex: { ...ex, slug: 'other' }, solutionText: 'a', loadFiles });
    assert.deepEqual(vm.puts.map((p) => p.dir), ['copy-file', 'other']);
  });

  test('rewrites the folder after a reboot', async () => {
    const vm = fakeVm();
    await ensureFolder({ vm, ex, solutionText: 'before', loadFiles });
    vm.generation += 1;
    await ensureFolder({ vm, ex, solutionText: 'after', loadFiles });
    assert.equal(vm.puts.length, 2);
    assert.equal(vm.puts[1].files['copy_file.c'], 'after');
    assert.equal(vm.puts[1].files.Makefile, 'test: ...');
    assert.match(RESTARTED_NOTE, /^Linux was restarted: programs stopped and files made in the terminal are gone\. Your solution was written back\.$/);
  });

  test('the folder written after a restart counts as the guest copy', async () => {
    const { vm, editor, notes, sync, guest } = setup();
    vm.status = -1; // Linux restarts while the stub is written
    const warn = mock.method(console, 'warn', () => {});
    editor.text = 'int stub;\n';
    await sync.reset(editor.text);
    warn.mock.restore();
    vm.status = 0;
    vm.generation += 1;
    await ensureFolder({
      vm, ex, solutionText: editor.text, loadFiles,
      putFiles: (dir, files) => sync.track(files['copy_file.c'], vm.putFiles(dir, files)),
    });
    guest('int stub; /* vi */\n');
    assert.equal(editor.text, 'int stub; /* vi */\n');
    assert.deepEqual(notes, []);
  });

  test('a failed write is tried again on the next call', async () => {
    const vm = fakeVm({ status: -1 });
    await assert.rejects(ensureFolder({ vm, ex, solutionText: 'a', loadFiles }), /could not write/);
    vm.status = 0;
    await ensureFolder({ vm, ex, solutionText: 'a', loadFiles });
    await ensureFolder({ vm, ex, solutionText: 'a', loadFiles });
    assert.equal(vm.puts.length, 2);
    await settle();
  });
});

describe('revisiting an exercise', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => mock.timers.reset());

  test('a guest change made from another exercise\'s terminal reaches the editor; nothing is overwritten', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int v1;\n' });
    await writeFolder(vm, first.sync, 'int v1;\n');
    first.sync.dispose();
    // In another exercise's terminal: vi ../copy-file/copy_file.c. That
    // exercise's file was watched, so the page heard nothing.
    const again = setup({ vm, text: 'int v1;\n' });
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1, 'nothing written on the revisit');
    // WATCH reports the file as it is.
    again.guest('int v1; /* vi */\n');
    assert.equal(again.editor.text, 'int v1; /* vi */\n');
    assert.deepEqual(again.notes, []);
    assert.deepEqual(again.announced, [takenNotice('copy_file.c')]);
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1);
    // The next edit builds on the vi work.
    again.type('int v1; /* vi */ int v2;\n');
    mock.timers.tick(500);
    assert.equal(vm.puts.at(-1).files['copy_file.c'], 'int v1; /* vi */ int v2;\n');
  });

  test('newer editor text from another tab is written once the watch reports the guest unchanged', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int old;\n' });
    await writeFolder(vm, first.sync, 'int old;\n');
    first.sync.dispose();
    // Another tab saved newer code; this tab's Linux still has the old.
    const again = setup({ vm, text: 'int newer;\n' });
    assert.equal(vm.puts.length, 1, 'nothing written before the report');
    again.guest('int old;\n'); // the report on WATCH: the guest has what it had
    assert.deepEqual(vm.puts.at(-1), { dir: 'copy-file', files: { 'copy_file.c': 'int newer;\n' } });
    assert.equal(again.editor.text, 'int newer;\n');
    await settle();
    again.guest('int newer;\n'); // the write's own report
    assert.deepEqual(again.editor.sets, []);
    assert.deepEqual(again.notes, []);
    assert.deepEqual(again.announced, []);
    assert.equal(vm.puts.length, 2);
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 2);
  });

  test('editor and guest both changed since the last visit: the editor wins, with the conflict notice', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int t;\n' });
    await writeFolder(vm, first.sync, 'int t;\n');
    first.sync.dispose();
    // In this tab, another exercise's terminal: vi ../copy-file/copy_file.c
    // makes it T'. Another tab saved E for this exercise.
    const again = setup({ vm, text: 'int e;\n' });
    again.type('int e2;\n'); // typing while the report is awaited writes nothing yet
    mock.timers.tick(1000);
    assert.equal(vm.puts.length, 1);
    again.guest("int t; /* T' */\n"); // the report on WATCH
    assert.equal(again.editor.text, 'int e2;\n');
    assert.deepEqual(again.editor.sets, []);
    assert.deepEqual(vm.puts.at(-1).files, { 'copy_file.c': 'int e2;\n' });
    assert.deepEqual(again.notes, [conflictNotice('copy_file.c')]);
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 2);
  });

  test('no report on a revisit (no file, or a slow guest): the editor text is written after 2 s', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int old;\n' });
    await writeFolder(vm, first.sync, 'int old;\n');
    first.sync.dispose();
    const again = setup({ vm, text: 'int newer;\n' });
    mock.timers.tick(1999);
    assert.equal(vm.puts.length, 1);
    mock.timers.tick(1);
    assert.deepEqual(vm.puts.at(-1).files, { 'copy_file.c': 'int newer;\n' });
    assert.deepEqual(again.notes, []);
    // A report that comes late is the write's echo or a change, as usual.
    await settle();
    again.guest('int newer;\n');
    assert.deepEqual(again.editor.sets, []);
    assert.deepEqual(again.notes, []);
  });

  test('a page closed while it waits for the report writes nothing', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int old;\n' });
    await writeFolder(vm, first.sync, 'int old;\n');
    first.sync.dispose();
    const again = setup({ vm, text: 'int newer;\n' });
    again.sync.dispose();
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1);
  });

  /** A first visit that leaves with an edit whose write is held (a job holds the guest). */
  async function leaveWithAHeldWrite(vm, known, edit) {
    const first = setup({ vm, text: known });
    await writeFolder(vm, first.sync, known);
    const held = [];
    vm.putResult = () => new Promise((resolve) => { held.push(resolve); });
    first.type(edit);
    first.sync.dispose(); // writes the edit; its PUT waits
    return held;
  }

  test("the last visit's write coming back late is not a change made in the terminal", async () => {
    const vm = fakeVm();
    const held = await leaveWithAHeldWrite(vm, 'int t;\n', 'int e1;\n');
    const again = setup({ vm, text: 'int e1;\n' });
    again.type('int e2;\n');
    again.guest('int t;\n'); // the report on WATCH: the old write has not run yet
    assert.deepEqual(vm.puts.at(-1).files, { 'copy_file.c': 'int e2;\n' });
    again.guest('int e1;\n'); // the old write runs
    again.guest('int e2;\n'); // then the new one
    for (const resolve of held) resolve(0);
    await settle();
    assert.equal(again.editor.text, 'int e2;\n');
    assert.deepEqual(again.editor.sets, []);
    assert.deepEqual(again.notes, []);
    assert.deepEqual(again.quiet, []);
    assert.deepEqual(again.guestChanges, []);
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 3);
  });

  test("the last visit's write as the first report: no change, and a newer edit is written", async () => {
    const vm = fakeVm();
    await leaveWithAHeldWrite(vm, 'int t;\n', 'int e1;\n');
    const same = setup({ vm, text: 'int e1;\n' });
    same.guest('int e1;\n');
    assert.deepEqual(same.guestChanges, []);
    assert.deepEqual(same.notes, []);
    assert.equal(vm.puts.length, 2, 'the editor already has what the guest has');
    same.sync.dispose();

    const vm2 = fakeVm();
    await leaveWithAHeldWrite(vm2, 'int t;\n', 'int e1;\n');
    const typed = setup({ vm: vm2, text: 'int e1;\n' });
    typed.type('int e2;\n');
    typed.guest('int e1;\n');
    assert.deepEqual(typed.guestChanges, []);
    assert.deepEqual(typed.notes, []);
    assert.deepEqual(vm2.puts.at(-1).files, { 'copy_file.c': 'int e2;\n' });
  });

  test('handed-on writes that ended while another exercise was open are not echoes: their text made again in the terminal is a change', async () => {
    const vm = fakeVm();
    const held = [];
    vm.putResult = () => new Promise((resolve) => { held.push(resolve); });
    // A job holds the guest (another exercise's Run). This page's folder
    // write and an edit both wait.
    const first = setup({ vm, text: 'int t;\n' });
    const folder = writeFolder(vm, first.sync, 'int t;\n');
    await settle();
    first.type('int e1;\n');
    first.sync.dispose(); // writes the edit; its PUT waits
    assert.equal(held.length, 2);
    // The job ends; both PUTs run while the other exercise is watched, so
    // their reports go to that page.
    for (const resolve of held) resolve(0);
    await folder;
    await settle();
    // From that exercise's terminal the starting code is put back.
    const again = setup({ vm, text: 'int e1;\n' });
    again.guest('int t;\n'); // the report on WATCH
    assert.equal(again.editor.text, 'int t;\n');
    assert.deepEqual(again.guestChanges, [1]);
    assert.deepEqual(again.announced, [takenNotice('copy_file.c')]);
    assert.deepEqual(again.notes, []);
  });

  test('a report of the newest write confirms the older ones: a later visit takes an older text back as a change', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int t;\n' });
    await writeFolder(vm, first.sync, 'int t;\n');
    first.type('int e1;\n');
    mock.timers.tick(500);
    await settle();
    first.type('int e2;\n');
    mock.timers.tick(500);
    await settle(); // every PUT ended (CLPUT) before any report came
    first.guest('int e2;\n'); // one report for the three writes
    first.sync.dispose();
    // From another exercise's terminal, vi ../copy-file/copy_file.c makes it
    // e1 again.
    const again = setup({ vm, text: 'int e2;\n' });
    again.guest('int e1;\n'); // the report on WATCH
    assert.equal(again.editor.text, 'int e1;\n');
    assert.deepEqual(again.guestChanges, [1]);
    assert.deepEqual(again.announced, [takenNotice('copy_file.c')]);
    assert.deepEqual(again.notes, []);
    again.type('int e1; int e3;\n');
    mock.timers.tick(500);
    assert.deepEqual(vm.puts.at(-1).files, { 'copy_file.c': 'int e1; int e3;\n' });
    assert.deepEqual(again.notes, []);
  });

  test('writes from before a reboot are not handed on: their text made again in the terminal is a change', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int t;\n' });
    await writeFolder(vm, first.sync, 'int t;\n');
    first.type('int e1;\n');
    mock.timers.tick(500);
    await settle(); // neither write reported before Linux restarts
    vm.generation += 1;
    await writeFolder(vm, first.sync, 'int e1;\n'); // the folder, written again
    first.sync.dispose(); // before the watch reports it
    // From another exercise's terminal the starting code is put back.
    const again = setup({ vm, text: 'int e1;\n' });
    again.guest('int t;\n'); // the report on WATCH
    assert.equal(again.editor.text, 'int t;\n');
    assert.deepEqual(again.guestChanges, [1]);
    assert.deepEqual(again.announced, [takenNotice('copy_file.c')]);
  });

  test('a report after a reboot is never the echo of a write from before it', async () => {
    const vm = fakeVm();
    const page = setup({ vm, text: 'int t;\n' });
    await writeFolder(vm, page.sync, 'int t;\n');
    page.type('int e1;\n');
    mock.timers.tick(500);
    await settle();
    vm.generation += 1;
    page.guest('int t;\n');
    assert.equal(page.editor.text, 'int t;\n');
    assert.deepEqual(page.guestChanges, [1]);
  });

  test('the first visit after a boot writes nothing extra and says nothing', async () => {
    const vm = fakeVm();
    const old = setup({ vm, text: 'int a;\n' });
    await writeFolder(vm, old.sync, 'int a;\n');
    old.sync.dispose();
    vm.generation += 1; // Linux restarted: the folder is gone
    const visit = setup({ vm, text: 'int b;\n' });
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1);
    await writeFolder(vm, visit.sync, 'int b;\n');
    visit.guest('int b;\n'); // the report on WATCH
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 2);
    assert.deepEqual(visit.editor.sets, []);
    assert.deepEqual(visit.notes, []);
    assert.deepEqual(visit.announced, []);
    assert.deepEqual(visit.guestChanges, []);
  });
});

describe('preparing the terminal for an exercise page', () => {
  /** prepare() of a page whose sync is `sync`; dispose() closes the page. */
  function page(vm, sync, text = 'int x;\n') {
    let disposed = false;
    const notes = [];
    const prepare = folderPreparer({
      getVm: () => vm,
      ex,
      getText: () => text,
      track: (t, put) => sync.track(t, put),
      isDisposed: () => disposed,
      printNote: (t) => notes.push(t),
      loadFiles,
    });
    return { prepare, notes, dispose: () => { disposed = true; } };
  }

  test('writes the folder, then watches the solution; after a restart it says so', async () => {
    const { vm, sync } = setup();
    const p = page(vm, sync);
    await p.prepare();
    assert.equal(vm.puts.length, 1);
    assert.deepEqual(vm.watches, ['copy-file/copy_file.c']);
    await p.prepare();
    assert.equal(vm.puts.length, 1);
    assert.deepEqual(p.notes, []);
    vm.generation += 1;
    await p.prepare();
    assert.equal(vm.puts.length, 2);
    assert.deepEqual(p.notes, [RESTARTED_NOTE]);
    assert.equal(vm.watches.length, 3);
  });

  test('a failed write says so and still watches', async () => {
    const { vm, sync } = setup();
    vm.status = 254;
    const warn = mock.method(console, 'warn', () => {});
    const p = page(vm, sync);
    await p.prepare();
    warn.mock.restore();
    assert.deepEqual(p.notes, [FOLDER_FAILED_NOTE]);
    assert.deepEqual(vm.watches, ['copy-file/copy_file.c']);
  });

  test('a page closed while its folder is written sends no WATCH', async () => {
    const { vm, sync } = setup();
    let finish;
    vm.putResult = () => new Promise((resolve) => { finish = resolve; });
    const a = page(vm, sync);
    const prepared = a.prepare();
    await settle();
    // The learner went on to another exercise, which watches its file.
    a.dispose();
    vm.watchFile('other', 'other.c');
    finish(0);
    await prepared;
    assert.deepEqual(vm.watches, ['other/other.c']);
    assert.deepEqual(a.notes, []);
  });

  test('a page closed while its folder write fails sends no WATCH and no note', async () => {
    const { vm, sync } = setup();
    let fail;
    vm.putResult = () => new Promise((resolve) => { fail = () => resolve(-1); });
    const warn = mock.method(console, 'warn', () => {});
    const a = page(vm, sync);
    const prepared = a.prepare();
    await settle();
    a.dispose();
    fail();
    await prepared;
    warn.mock.restore();
    assert.deepEqual(vm.watches, []);
    assert.deepEqual(a.notes, []);
  });
});
