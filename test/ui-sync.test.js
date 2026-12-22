// Tests for the file sync between the editor and the exercise folder in the
// guest (src/ui/sync.js), with a fake VM. clmux tags each report of the
// file: p (fromPage) when it is exactly what the last PUT wrote there, t
// otherwise; the scenarios S1-S15 are those of the sync's design.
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
    // An array: PUTs wait there (a job holds the guest) until finish(), in
    // order, as the client queues them; the first is in flight.
    held: null,
    putFiles(dir, files, { onEnd } = {}) {
      vm.puts.push({ dir, files });
      if (vm.held) {
        return new Promise((resolve) => {
          vm.held.push({
            end: (s) => {
              onEnd?.(s);
              resolve(s);
            },
            watches: [],
          });
        });
      }
      const s = vm.status;
      return Promise.resolve().then(() => {
        onEnd?.(s);
        return s;
      });
    },
    /** Run: a job holds the guest; PUTs queue behind it. */
    runJob() {
      vm.held ??= [];
      vm.held.push({ end: () => {}, watches: [], job: true });
    },
    /**
     * The oldest held job or PUT ends (CLEND, CLPUT): a PUT's onEnd at
     * once, as the client does. clmux runs a WATCH sent meanwhile now.
     */
    finish(s = 0) {
      const op = vm.held.shift();
      op.end(s);
      for (const resolve of op.watches) resolve();
    },
    /** As the client: resolves when clmux runs it, after the job or PUT in flight. */
    watchFile(dir, name) {
      vm.watches.push(`${dir}/${name}`);
      const op = vm.held?.[0];
      return op ? new Promise((resolve) => op.watches.push(resolve)) : Promise.resolve();
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event).delete(fn);
    },
    /** clmux reports the watched file (CLFILE). */
    fileChanged(change) {
      for (const fn of listeners.get('fileChanged') ?? []) fn(change);
    },
    listening: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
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
  /** The page sends its WATCH (folderPreparer does, after the folder write). */
  const watch = () => sync.watching(vm.watchFile('copy-file', 'copy_file.c'));
  const report = (data, tag) => vm.fileChanged({
    dir: 'copy-file', name: 'copy_file.c', data: typeof data === 'string' ? encode(data) : data, fromPage: tag === 'p',
  });
  /** A report tagged t: the file changed in the guest. */
  const guest = (data) => report(data, 't');
  /** A report tagged p: the file is what the last PUT wrote. */
  const echo = (data) => report(data, 'p');
  /** Nothing said, nothing taken, no change seen. */
  const quietPage = () => {
    assert.deepEqual(notes, []);
    assert.deepEqual(quiet, []);
    assert.deepEqual(announced, []);
    assert.deepEqual(guestChanges, []);
    assert.deepEqual(editor.sets, []);
  };
  return { vm, editor, notes, quiet, announced, guestChanges, sync, type, watch, guest, echo, quietPage };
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
  putFiles: (dir, files) => ('copy_file.c' in files
    ? sync.track(files['copy_file.c'], (onEnd) => vm.putFiles(dir, files, { onEnd }))
    : vm.putFiles(dir, files)),
});

const written = (vm) => vm.puts.map((put) => put.files['copy_file.c']);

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

  test('S10: a vi save while the editor has unsynced edits: the editor wins, with the conflict notice', () => {
    const { vm, editor, notes, guestChanges, type, guest } = setup();
    type('int typed;\n');
    mock.timers.tick(100);
    guest('int from_vi;\n');
    assert.equal(editor.text, 'int typed;\n');
    assert.deepEqual(editor.sets, []);
    assert.deepEqual(vm.puts.map((p) => p.files), [{ 'copy_file.c': 'int typed;\n' }]);
    assert.deepEqual(notes, ["You changed copy_file.c in the editor and in the terminal. The editor's version was kept."]);
    assert.equal(notes[0], conflictNotice('copy_file.c'));
    assert.equal(guestChanges.length, 1);
    mock.timers.tick(1000); // the pending write was the one just made
    assert.equal(vm.puts.length, 1);
  });

  test('S10: a vi save while the editor\'s write waits (a job holds the guest): the conflict notice too', () => {
    const { vm, editor, notes, type, guest } = setup({ text: 'int a;\n' });
    vm.held = [];
    type('int typed;\n');
    mock.timers.tick(500);
    guest('int from_vi;\n'); // saved before the PUT ran
    assert.equal(editor.text, 'int typed;\n');
    assert.deepEqual(notes, [conflictNotice('copy_file.c')]);
    assert.deepEqual(written(vm), ['int typed;\n', 'int typed;\n']);
  });

  test('a vi save while a write is still on its way, the editor back to what the guest had: the conflict path', () => {
    const { vm, editor, notes, quiet, type, guest } = setup({ text: 'int t;\n' });
    vm.held = [];
    type('int e1;\n');
    mock.timers.tick(500); // e1's PUT waits
    type('int t;\n'); // undone: nothing new to write
    mock.timers.tick(500);
    assert.deepEqual(written(vm), ['int e1;\n']);
    guest('int t; /* vi */\n'); // saved before e1's PUT ran: e1 will land on it
    assert.equal(editor.text, 'int t;\n');
    assert.deepEqual(quiet, []);
    assert.deepEqual(notes, [conflictNotice('copy_file.c')]);
    assert.deepEqual(written(vm), ['int e1;\n', 'int t;\n']);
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

  test("the page's own writes coming back (p) are not guest changes; an older text made again (t) is", async () => {
    const { editor, notes, guestChanges, type, echo, guest } = setup();
    type('int one;\n');
    mock.timers.tick(500);
    await settle();
    type('int two;\n');
    mock.timers.tick(500);
    await settle();
    type('int three;\n'); // not written yet
    echo('int two;\n'); // one report for both writes
    assert.deepEqual(editor.sets, []);
    assert.deepEqual(notes, []);
    assert.equal(guestChanges.length, 0);
    // vi puts back the first: a change, and the editor has an unsynced edit.
    guest('int one;\n');
    assert.equal(guestChanges.length, 1);
    assert.deepEqual(notes, [conflictNotice('copy_file.c')]);
    assert.equal(editor.text, 'int three;\n');
  });

  test('S5/S11: vi saves an older buffer while the editor is synced: the editor takes it, visibly, each time', async () => {
    const { vm, editor, notes, quiet, announced, type, echo, guest } = setup({ text: 'int t;\n', undoKey: '⌘Z' });
    type('int e1;\n');
    mock.timers.tick(500);
    await settle();
    echo('int e1;\n');
    type('int e2;\n');
    mock.timers.tick(500);
    await settle();
    echo('int e2;\n');
    // vi still holds e1 and saves it: e1's write was not the last, so t.
    guest('int e1;\n');
    assert.equal(editor.text, 'int e1;\n');
    const taken = takenNotice('copy_file.c', '⌘Z');
    assert.deepEqual(quiet, [taken]);
    assert.deepEqual(announced, [taken]);
    assert.deepEqual(notes, []);
    // The learner goes on in vi and saves again: taken again, no conflict.
    guest('int e1; /* more */\n');
    assert.equal(editor.text, 'int e1; /* more */\n');
    assert.deepEqual(quiet, [taken, taken]);
    assert.deepEqual(notes, []);
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 2);
  });

  test('S15: the terminal writing what the page last wrote is tagged p: no change (the guest has the page\'s write)', async () => {
    const { vm, type, echo, quietPage } = setup({ text: 'int t;\n' });
    type('int e1;\n');
    mock.timers.tick(500);
    await settle();
    echo('int e1;\n');
    echo('int e1;\n'); // cp e1-copy.c copy_file.c in the terminal: clmux says p
    quietPage();
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1);
  });

  test('a t report of what the page knows the guest has is no change (clmux forgot that write: over 128 files ago)', async () => {
    const { vm, editor, type, guest, quietPage } = setup({ text: 'int t;\n' });
    type('int e1;\n');
    mock.timers.tick(500);
    await settle();
    guest('int e1;\n');
    quietPage();
    // With a newer edit in the editor, that edit is written as usual.
    editor.text = 'int e2;\n';
    guest('int e1;\n');
    quietPage();
    assert.deepEqual(written(vm), ['int e1;\n', 'int e2;\n']);
  });

  test('reset writes the text at once and drops a pending write', async () => {
    const { vm, type, sync } = setup();
    type('int typed;\n');
    await sync.reset('int stub;\n');
    assert.deepEqual(vm.puts.map((p) => p.files), [{ 'copy_file.c': 'int stub;\n' }]);
    mock.timers.tick(1000);
    assert.equal(vm.puts.length, 1);
  });

  test("S14: Reset writes the stub; its report is p: no notice", async () => {
    const { vm, editor, sync, echo, quietPage } = setup({ text: 'int mine;\n' });
    editor.text = 'int stub;\n'; // the page puts the stub in the editor
    await sync.reset('int stub;\n');
    echo('int stub;\n');
    quietPage();
    mock.timers.tick(5000);
    assert.deepEqual(written(vm), ['int stub;\n']);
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

  for (const status of [-1, 254]) {
    test(`S9: a failed PUT (status ${status}): no notice, nothing lost; the next edit writes again`, async () => {
      const { vm, editor, type, quietPage } = setup({ text: 'int t;\n' });
      const warn = mock.method(console, 'warn', () => {});
      vm.held = [];
      type('int e1;\n');
      mock.timers.tick(500);
      vm.finish(status);
      await settle();
      mock.timers.tick(5000);
      assert.deepEqual(written(vm), ['int e1;\n']);
      quietPage();
      type('int e1; int e2;\n');
      mock.timers.tick(500);
      vm.finish(0);
      assert.deepEqual(written(vm), ['int e1;\n', 'int e1; int e2;\n']);
      assert.equal(editor.text, 'int e1; int e2;\n');
      await settle();
      warn.mock.restore();
    });
  }

  for (const status of [254, 127]) {
    test(`S9 after a take: a PUT that wrote nothing (status ${status}), then the unchanged file reported t: no notice`, async () => {
      // 254: no archive, no fork, no folder; 127: no tar. The guest still
      // has the text the editor took, so its report again (WATCH after
      // the shell's exit, or the record dropped) is no change.
      const { vm, editor, notes, guestChanges, type, echo, guest } = setup({ text: 'int t;\n' });
      const warn = mock.method(console, 'warn', () => {});
      type('int e;\n');
      mock.timers.tick(500);
      await settle();
      echo('int e;\n');
      guest('int vi;\n'); // vi's save: taken
      assert.equal(editor.text, 'int vi;\n');
      vm.status = status;
      type('int vi; int typed;\n');
      mock.timers.tick(500);
      await settle();
      vm.status = 0;
      guest('int vi;\n');
      assert.deepEqual(notes, []);
      assert.deepEqual(guestChanges, [1]);
      assert.equal(editor.text, 'int vi; int typed;\n');
      assert.deepEqual(written(vm), ['int e;\n', 'int vi; int typed;\n', 'int vi; int typed;\n']);
      await settle();
      warn.mock.restore();
    });
  }

  test('S9: a PUT given up on (-1) that the guest runs later comes back p: no notice', async () => {
    const { vm, type, echo, guest, editor, quietPage } = setup({ text: 'int t;\n' });
    const warn = mock.method(console, 'warn', () => {});
    vm.held = [];
    type('int e1;\n');
    mock.timers.tick(500);
    vm.finish(-1); // the page stopped waiting
    await settle();
    echo('int e1;\n'); // the guest ran it after all
    quietPage();
    // Now the guest has e1, and a vi save is taken.
    guest('int e1; /* vi */\n');
    assert.equal(editor.text, 'int e1; /* vi */\n');
    warn.mock.restore();
  });

  test('S9: a PUT whose tar wrote the file and then failed, the editor typed on: its report is not a change', async () => {
    const { vm, editor, notes, quiet, guestChanges, type, guest } = setup({ text: 'int t;\n' });
    const warn = mock.method(console, 'warn', () => {});
    vm.held = [];
    type('int y;\n');
    mock.timers.tick(500);
    type('int y; int z;\n'); // waits for its delay
    vm.finish(2); // tar wrote copy_file.c, then failed: nothing recorded
    await settle();
    guest('int y;\n'); // so clmux tags it t
    assert.deepEqual(notes, []);
    assert.deepEqual(quiet, []);
    assert.deepEqual(guestChanges, []);
    assert.equal(editor.text, 'int y; int z;\n');
    mock.timers.tick(500);
    vm.finish(0);
    assert.deepEqual(written(vm), ['int y;\n', 'int y; int z;\n']);
    // The failed write's text is the page's only until a report or a write:
    // vi saving it later is a change.
    guest('int z;\n');
    guest('int y;\n');
    assert.equal(editor.text, 'int y;\n');
    assert.deepEqual(notes, []);
    await settle();
    warn.mock.restore();
  });

  test('S9: after a PUT given up on (-1), a t report of what the page knew is not taken for no change', async () => {
    // The guest may have run the write later (no p reached this page); a t
    // report of the older text is then the terminal putting it back.
    const { vm, editor, notes, guestChanges, type, guest } = setup({ text: 'int t;\n' });
    const warn = mock.method(console, 'warn', () => {});
    type('int k;\n');
    mock.timers.tick(500);
    await settle();
    vm.held = [];
    type('int y;\n');
    mock.timers.tick(500);
    vm.finish(-1);
    await settle();
    guest('int k;\n'); // cp orig copy_file.c in the terminal
    assert.equal(editor.text, 'int y;\n');
    assert.deepEqual(guestChanges, [1]);
    assert.deepEqual(notes, [conflictNotice('copy_file.c')]);
    assert.deepEqual(written(vm), ['int k;\n', 'int y;\n', 'int y;\n']);
    vm.held = null;
    await settle();
    warn.mock.restore();
  });

  test('R1: after the editor took a change, the terminal putting back the page\'s last write (t) is taken too', async () => {
    // clmux drops a file's record when it reports a change, so the page's
    // last write made again (vi undo, cp from a backup) is t, not p.
    const { vm, editor, notes, quiet, type, echo, guest } = setup({ text: 'int t;\n' });
    type('int e2;\n');
    mock.timers.tick(500);
    await settle();
    echo('int e2;\n');
    guest('int x;\n'); // sed -i in the terminal: taken, no write
    assert.equal(editor.text, 'int x;\n');
    guest('int e2;\n'); // cp /tmp/bak copy_file.c
    assert.equal(editor.text, 'int e2;\n');
    assert.deepEqual(quiet, [takenNotice('copy_file.c'), takenNotice('copy_file.c')]);
    assert.deepEqual(notes, []);
    mock.timers.tick(5000);
    assert.deepEqual(written(vm), ['int e2;\n']);
  });

  test('S12: a report of the write before its CLPUT, or after it: no conflict, and vi saves after it are taken', async () => {
    const { vm, editor, type, echo, guest, notes } = setup({ text: 'int t;\n' });
    vm.held = [];
    type('int typed;\n');
    mock.timers.tick(500);
    echo('int typed;\n'); // before its CLPUT
    vm.finish(0);
    echo('int typed;\n'); // and after it
    assert.deepEqual(notes, []);
    assert.deepEqual(editor.sets, []);
    guest('int typed; /* vi */\n');
    assert.equal(editor.text, 'int typed; /* vi */\n');
    guest('int typed; /* vi again */\n');
    assert.equal(editor.text, 'int typed; /* vi again */\n');
    assert.deepEqual(notes, []);
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1);
  });

  test('S13: a recreated folder (rm -r, then an edit in the editor): its report is p, no conflict', async () => {
    const vm = fakeVm();
    const page = setup({ vm, text: 'int x;\n' });
    await writeFolder(vm, page.sync, 'int x;\n');
    page.echo('int x;\n');
    // rm -r ~/copy-file: nothing is reported. Then an edit makes it again.
    page.type('int y;\n');
    mock.timers.tick(500);
    await settle();
    page.echo('int y;\n'); // clmux watches the new folder and sends the file
    page.quietPage();
    mock.timers.tick(5000);
    assert.deepEqual(written(vm), ['int x;\n', 'int y;\n']);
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
    assert.match(RESTARTED_NOTE, /^Linux was restarted\. Programs stopped and files you made in the terminal are gone, but your solution is back in its folder\.$/);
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
      putFiles: (dir, files) => sync.track(files['copy_file.c'], (onEnd) => vm.putFiles(dir, files, { onEnd })),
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

  /** A first visit: the folder written with text and reported; then the page is left. */
  async function firstVisit(vm, text) {
    const first = setup({ vm, text });
    await writeFolder(vm, first.sync, text);
    first.echo(text);
    first.sync.dispose();
    return first;
  }

  test('S1: the first visit after a boot: the folder write\'s report gives no notice and no second write', async () => {
    const vm = fakeVm();
    const visit = setup({ vm, text: 'int a;\n' });
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 0, 'not a revisit: nothing waits, nothing written');
    await writeFolder(vm, visit.sync, 'int a;\n');
    visit.echo('int a;\n'); // the report on WATCH
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1);
    visit.quietPage();
  });

  test('S1: typing while the folder is written: the edit is written once, after its delay, with no notice', async () => {
    const vm = fakeVm();
    vm.held = [];
    const visit = setup({ vm, text: 'int a;\n' });
    const folder = writeFolder(vm, visit.sync, 'int a;\n');
    await settle();
    visit.type('int b;\n');
    vm.finish(0);
    await folder;
    visit.echo('int a;\n');
    assert.equal(vm.puts.length, 1);
    mock.timers.tick(500);
    assert.deepEqual(written(vm), ['int a;\n', 'int b;\n']);
    vm.finish(0);
    visit.echo('int b;\n');
    visit.quietPage();
  });

  test('S2: a change made from another exercise\'s terminal reaches the editor, with the notice', async () => {
    const vm = fakeVm();
    await firstVisit(vm, 'int v1;\n');
    // In another exercise's terminal: vi ../copy-file/copy_file.c. That
    // exercise's file was watched, so the page heard nothing.
    const again = setup({ vm, text: 'int v1;\n', undoKey: '⌘Z' });
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1, 'nothing written on the revisit');
    again.guest('int v1; /* vi */\n'); // WATCH reports the file as it is: t
    assert.equal(again.editor.text, 'int v1; /* vi */\n');
    assert.deepEqual(again.notes, []);
    assert.deepEqual(again.quiet, [takenNotice('copy_file.c', '⌘Z')]);
    assert.deepEqual(again.announced, [takenNotice('copy_file.c', '⌘Z')]);
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1);
    // The next edit builds on the vi work.
    again.type('int v1; /* vi */ int v2;\n');
    mock.timers.tick(500);
    assert.equal(vm.puts.at(-1).files['copy_file.c'], 'int v1; /* vi */ int v2;\n');
  });

  test('S2 after a take: the next visit starts from the text taken', async () => {
    const vm = fakeVm();
    await firstVisit(vm, 'int v1;\n');
    const second = setup({ vm, text: 'int v1;\n' });
    second.guest('int v2;\n');
    second.sync.dispose();
    const third = setup({ vm, text: 'int v2;\n' });
    third.guest('int v3;\n');
    assert.equal(third.editor.text, 'int v3;\n');
    assert.deepEqual(third.notes, []);
    assert.equal(vm.puts.length, 1);
  });

  test('S3: newer editor text from another tab while the guest has this tab\'s write (p): written silently', async () => {
    const vm = fakeVm();
    await firstVisit(vm, 'int old;\n');
    // Another tab saved newer code; this tab's Linux still has the old.
    const again = setup({ vm, text: 'int newer;\n' });
    again.type('int newer2;\n'); // typing while the report is awaited writes nothing yet
    mock.timers.tick(1000);
    assert.equal(vm.puts.length, 1, 'nothing written before the report');
    again.echo('int old;\n'); // the report on WATCH
    assert.deepEqual(vm.puts.at(-1), { dir: 'copy-file', files: { 'copy_file.c': 'int newer2;\n' } });
    await settle();
    again.echo('int newer2;\n'); // the write's own report
    again.quietPage();
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 2);
  });

  test('S4: another tab\'s text and a vi edit from a sibling exercise (t): the editor wins, with the conflict notice', async () => {
    const vm = fakeVm();
    await firstVisit(vm, 'int t;\n');
    // In this tab, another exercise's terminal: vi ../copy-file/copy_file.c
    // makes it T'. Another tab saved E for this exercise.
    const again = setup({ vm, text: 'int e;\n' });
    again.type('int e2;\n');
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

  test('S5: vi made the file an earlier page write (t): the next visit takes it', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int t;\n' });
    await writeFolder(vm, first.sync, 'int t;\n');
    first.type('int e1;\n');
    mock.timers.tick(500);
    await settle();
    first.type('int e2;\n');
    mock.timers.tick(500);
    await settle();
    first.echo('int e2;\n');
    first.sync.dispose();
    // From another exercise's terminal, vi ../copy-file/copy_file.c makes
    // it e1 again; clmux's last write there was e2, so t.
    const again = setup({ vm, text: 'int e2;\n' });
    again.guest('int e1;\n');
    assert.equal(again.editor.text, 'int e1;\n');
    assert.deepEqual(again.announced, [takenNotice('copy_file.c')]);
    assert.deepEqual(again.notes, []);
    again.type('int e1; int e3;\n');
    mock.timers.tick(500);
    assert.deepEqual(vm.puts.at(-1).files, { 'copy_file.c': 'int e1; int e3;\n' });
    assert.deepEqual(again.notes, []);
  });

  test('S6: Linux restarts mid-visit: nothing from the old boot counts; the folder is written again', async () => {
    const vm = fakeVm();
    const page = setup({ vm, text: 'int t;\n' });
    await writeFolder(vm, page.sync, 'int t;\n');
    page.echo('int t;\n');
    vm.held = [];
    page.type('int e1;\n');
    mock.timers.tick(500); // its PUT waits; Linux restarts
    vm.generation += 1;
    vm.finish(-1);
    vm.held = null;
    const warn = mock.method(console, 'warn', () => {});
    await settle();
    warn.mock.restore();
    await writeFolder(vm, page.sync, 'int e1;\n'); // prepare() writes it again
    assert.deepEqual(written(vm), ['int t;\n', 'int e1;\n', 'int e1;\n']);
    page.echo('int e1;\n');
    page.quietPage();
    // The starting code made again in the terminal is a change.
    page.guest('int t;\n');
    assert.equal(page.editor.text, 'int t;\n');
    assert.deepEqual(page.notes, []);
    assert.deepEqual(page.announced, [takenNotice('copy_file.c')]);
  });

  test('S6: a visit after a restart is a first visit: no wait, and the folder is written from the editor', async () => {
    const vm = fakeVm();
    await firstVisit(vm, 'int a;\n');
    vm.generation += 1; // Linux restarted: the folder is gone
    const visit = setup({ vm, text: 'int b;\n' });
    visit.type('int c;\n');
    mock.timers.tick(500);
    assert.deepEqual(written(vm), ['int a;\n', 'int c;\n'], 'not waiting for a report');
    await settle();
    await writeFolder(vm, visit.sync, 'int c;\n');
    visit.echo('int c;\n');
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 3);
    visit.quietPage();
  });

  test('S7: a closed page\'s queued writes run while another exercise is watched; an older text put back is a change', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int t;\n' });
    await writeFolder(vm, first.sync, 'int t;\n');
    // A job holds the guest (another exercise's Run): two edits wait.
    vm.held = [];
    first.type('int e0;\n');
    mock.timers.tick(500);
    first.type('int e1;\n');
    first.sync.dispose(); // writes the edit; its PUT waits
    assert.equal(vm.held.length, 2);
    // The job ends; both PUTs run while the other exercise is watched, so
    // their reports go to that page.
    vm.finish(0);
    vm.finish(0);
    // From that exercise's terminal the starting code is put back.
    const again = setup({ vm, text: 'int e1;\n' });
    again.guest('int t;\n'); // the report on WATCH: t
    assert.equal(again.editor.text, 'int t;\n');
    assert.deepEqual(again.guestChanges, [1]);
    assert.deepEqual(again.announced, [takenNotice('copy_file.c')]);
    assert.deepEqual(again.notes, []);
  });

  test('S8: a job queued between two writes and a revisit during it: no change, no notice, nothing lost', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int t;\n' });
    await writeFolder(vm, first.sync, 'int t;\n');
    first.type('int e1;\n');
    mock.timers.tick(500);
    await settle();
    first.echo('int e1;\n');
    vm.held = []; // Run: a job now holds the guest
    first.type('int e2;\n');
    first.sync.dispose(); // e2's PUT waits behind the job
    const again = setup({ vm, text: 'int e2;\n' });
    mock.timers.tick(1000);
    assert.equal(vm.puts.length, 3, 'nothing written before the report');
    // The job ends: e2's PUT, then the revisit's WATCH.
    vm.finish(0);
    again.echo('int e2;\n');
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 3);
    again.quietPage();
  });

  test('S8: the same with a job longer than the wait: the WATCH runs after the job; the editor\'s text is written again, quietly', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int t;\n' });
    await writeFolder(vm, first.sync, 'int t;\n');
    first.echo('int t;\n');
    vm.runJob();
    first.type('int e2;\n');
    first.sync.dispose(); // e2's PUT waits behind the job
    const again = setup({ vm, text: 'int e2;\n' });
    again.watch();
    mock.timers.tick(5000); // clmux runs the WATCH after the job
    assert.deepEqual(written(vm), ['int t;\n', 'int e2;\n']);
    vm.finish(); // the job ends: the WATCH's report, then e2's PUT
    await settle();
    again.echo('int t;\n'); // what the guest has before e2's PUT
    assert.deepEqual(written(vm), ['int t;\n', 'int e2;\n', 'int e2;\n']);
    vm.finish(0);
    again.echo('int e2;\n');
    vm.finish(0);
    again.echo('int e2;\n');
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 3);
    again.quietPage();
  });

  test('S12: the last visit\'s write reported late on a quick revisit is not a change; a newer edit is written', async () => {
    const vm = fakeVm();
    await firstVisit(vm, 'int t;\n');
    vm.held = [];
    const first = setup({ vm, text: 'int t;\n' });
    first.watch();
    await settle();
    mock.timers.tick(2000);
    first.type('int e1;\n');
    first.sync.dispose(); // its PUT waits
    const again = setup({ vm, text: 'int e1;\n' });
    again.type('int e2;\n'); // held until the report
    vm.finish(0); // the old write runs
    again.echo('int e1;\n'); // and is reported: p
    assert.deepEqual(written(vm).at(-1), 'int e2;\n');
    vm.finish(0);
    again.echo('int e2;\n');
    again.quietPage();
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 3);
  });

  test('S12: the last visit\'s write reported before its CLPUT: no change', async () => {
    const vm = fakeVm();
    await firstVisit(vm, 'int t;\n');
    vm.held = [];
    const first = setup({ vm, text: 'int t;\n' });
    first.watch();
    await settle();
    mock.timers.tick(2000);
    first.type('int e1;\n');
    first.sync.dispose();
    const again = setup({ vm, text: 'int e1;\n' });
    again.echo('int e1;\n');
    vm.finish(0);
    again.quietPage();
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 2);
  });

  test('S9 across a visit: a write given up on (-1) that ran later, then the old text put back: the conflict notice', async () => {
    const vm = fakeVm();
    const warn = mock.method(console, 'warn', () => {});
    await firstVisit(vm, 'int k;\n');
    const second = setup({ vm, text: 'int k;\n' });
    second.echo('int k;\n');
    vm.held = [];
    second.type('int y;\n');
    mock.timers.tick(500);
    vm.finish(-1); // the page gave up; the stuck guest runs it later
    await settle();
    second.sync.dispose();
    vm.held = null;
    // From another exercise's terminal: cp orig ../copy-file/copy_file.c.
    const again = setup({ vm, text: 'int y;\n' });
    again.guest('int k;\n'); // the report on WATCH: t
    assert.equal(again.editor.text, 'int y;\n');
    assert.deepEqual(again.notes, [conflictNotice('copy_file.c')]);
    assert.equal(written(vm).at(-1), 'int y;\n');
    await settle();
    warn.mock.restore();
  });

  test('no report on a revisit (no file, or a slow guest): the editor text is written after 2 s', async () => {
    const vm = fakeVm();
    await firstVisit(vm, 'int old;\n');
    const again = setup({ vm, text: 'int newer;\n' });
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1, 'the wait starts at the WATCH');
    again.watch();
    await settle();
    mock.timers.tick(1999);
    assert.equal(vm.puts.length, 1);
    mock.timers.tick(1);
    assert.deepEqual(vm.puts.at(-1).files, { 'copy_file.c': 'int newer;\n' });
    await settle();
    again.echo('int newer;\n');
    again.quietPage();
  });

  /** A first visit whose folder write ends with status; then the page is left. */
  async function failedFirstVisit(vm, text, status) {
    const first = setup({ vm, text });
    vm.status = status;
    const warn = mock.method(console, 'warn', () => {});
    await assert.rejects(writeFolder(vm, first.sync, text), /could not write/);
    warn.mock.restore();
    vm.status = 0;
    first.sync.dispose();
    return first;
  }

  test('a folder write that failed after it may have written (2, -1): the next visit waits for the report and takes a change made meanwhile', async () => {
    for (const status of [2, -1]) {
      const vm = fakeVm();
      await failedFirstVisit(vm, 'int v1;\n', status);
      // From another exercise's terminal: sed -i ../copy-file/copy_file.c.
      const again = setup({ vm, text: 'int v1;\n' });
      mock.timers.tick(1000);
      assert.equal(vm.puts.length, 1, 'nothing written before the report');
      await writeFolder(vm, again.sync, 'int v1;\n');
      assert.equal(vm.puts.length, 2);
      assert.equal('copy_file.c' in vm.puts[1].files, false, 'the folder is written again without the solution');
      assert.equal(vm.puts[1].files.Makefile, 'test: ...');
      again.guest('int v1; /* sed */\n'); // the report on WATCH
      assert.equal(again.editor.text, 'int v1; /* sed */\n');
      assert.deepEqual(again.notes, []);
      assert.deepEqual(again.quiet, [takenNotice('copy_file.c')]);
      mock.timers.tick(5000);
      assert.equal(vm.puts.length, 2);
      again.sync.dispose();
      // The folder is written now: the next visit writes nothing at all.
      await writeFolder(vm, setup({ vm, text: 'int v1; /* sed */\n' }).sync, 'int v1; /* sed */\n');
      assert.equal(vm.puts.length, 2);
    }
  });

  test('a folder write that failed before the solution was there: the next visit writes it after the wait', async () => {
    const vm = fakeVm();
    await failedFirstVisit(vm, 'int v1;\n', 2);
    const again = setup({ vm, text: 'int v1;\n' });
    await writeFolder(vm, again.sync, 'int v1;\n');
    again.watch();
    await settle();
    mock.timers.tick(1999);
    assert.equal(vm.puts.length, 2);
    mock.timers.tick(1); // no report: no file
    assert.deepEqual(vm.puts.at(-1).files, { 'copy_file.c': 'int v1;\n' });
    await settle();
    again.echo('int v1;\n');
    again.quietPage();
  });

  test('a folder write that failed again keeps the next visit a revisit', async () => {
    const vm = fakeVm();
    await failedFirstVisit(vm, 'int v1;\n', 2);
    await failedFirstVisit(vm, 'int v1;\n', 254);
    const again = setup({ vm, text: 'int v1;\n' });
    await writeFolder(vm, again.sync, 'int v1;\n');
    assert.deepEqual(written(vm), ['int v1;\n', undefined, undefined]);
    again.guest('int v1; /* sed */\n');
    assert.equal(again.editor.text, 'int v1; /* sed */\n');
    assert.deepEqual(again.notes, []);
  });

  test('a folder write that wrote nothing (254): the next visit is a first visit', async () => {
    const vm = fakeVm();
    await failedFirstVisit(vm, 'int v1;\n', 254);
    const again = setup({ vm, text: 'int v2;\n' });
    await writeFolder(vm, again.sync, 'int v2;\n');
    assert.deepEqual(written(vm), ['int v1;\n', 'int v2;\n']);
    again.echo('int v2;\n');
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 2);
    again.quietPage();
  });

  test('a page closed while it waits for the report writes nothing', async () => {
    const vm = fakeVm();
    await firstVisit(vm, 'int old;\n');
    const again = setup({ vm, text: 'int newer;\n' });
    again.sync.dispose();
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1);
  });
});

describe('preparing the terminal for an exercise page', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] })); // a revisit's wait
  afterEach(() => mock.timers.reset());

  /** prepare() of a page whose sync is `sync`; dispose() closes the page. */
  function page(vm, sync, text = 'int x;\n') {
    let disposed = false;
    const notes = [];
    const prepare = folderPreparer({
      getVm: () => vm,
      ex,
      getText: () => text,
      track: (t, start) => sync.track(t, start),
      watching: (handled) => sync.watching(handled),
      isDisposed: () => disposed,
      printNote: (t) => notes.push(t),
      loadFiles,
    });
    return { prepare, notes, dispose: () => { disposed = true; } };
  }

  test('needs the sync\'s watching (a revisit would wait forever without it)', () => {
    assert.throws(() => folderPreparer({
      getVm: () => null, ex, getText: () => '', track: () => {},
      isDisposed: () => false, printNote: () => {}, loadFiles,
    }), TypeError);
  });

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

  test('the page whose folder write failed writes the solution again with the folder: its watch was on since', async () => {
    const { vm, sync } = setup();
    vm.status = 2;
    const warn = mock.method(console, 'warn', () => {});
    const p = page(vm, sync);
    await p.prepare();
    warn.mock.restore();
    vm.status = 0;
    await p.prepare();
    assert.deepEqual(written(vm), ['int x;\n', 'int x;\n']);
    assert.deepEqual(vm.watches, ['copy-file/copy_file.c', 'copy-file/copy_file.c']);
  });

  test('a new page after a failed folder write writes the folder without the solution', async () => {
    const vm = fakeVm();
    vm.status = 2;
    const warn = mock.method(console, 'warn', () => {});
    const a = page(vm, setup({ vm }).sync);
    await a.prepare();
    a.dispose();
    warn.mock.restore();
    vm.status = 0;
    const b = page(vm, setup({ vm }).sync);
    await b.prepare();
    assert.deepEqual(written(vm), ['int x;\n', undefined]);
    await b.prepare();
    assert.equal(vm.puts.length, 2);
  });

  test('R5: a revisit after a failed folder write waits for its WATCH, which follows the folder write behind a job: a change made meanwhile is taken', async () => {
    const vm = fakeVm();
    const warn = mock.method(console, 'warn', () => {});
    // The first visit's folder write ends 2 (tar failed after it may have written).
    const first = setup({ vm, text: 'int v1;\n' });
    vm.status = 2;
    await page(vm, first.sync, 'int v1;\n').prepare();
    vm.status = 0;
    vm.runJob(); // Run on that page; the learner leaves while it runs
    first.sync.dispose();
    // From another exercise's terminal: sed -i ../copy-file/copy_file.c.
    const again = setup({ vm, text: 'int v1;\n' });
    const prepared = page(vm, again.sync, 'int v1;\n').prepare();
    await settle();
    assert.equal(vm.puts.length, 2, 'the folder write waits behind the job');
    mock.timers.tick(5000); // a long job
    assert.equal(vm.puts.length, 2, 'nothing written before the WATCH has run');
    vm.finish(); // the job ends: the folder write runs
    vm.finish(0); // its CLPUT: then the WATCH goes out
    await prepared;
    assert.equal(vm.watches.length, 2);
    assert.equal('copy_file.c' in vm.puts[1].files, false);
    again.guest('int v1; /* sed */\n'); // the report on WATCH
    assert.equal(again.editor.text, 'int v1; /* sed */\n');
    assert.deepEqual(again.notes, []);
    assert.deepEqual(again.quiet, [takenNotice('copy_file.c')]);
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 2, 'the change taken is not written over');
    warn.mock.restore();
  });

  test('R5: a revisit whose WATCH waits behind a job, after a write that failed: a change made meanwhile is taken', async () => {
    const vm = fakeVm();
    const warn = mock.method(console, 'warn', () => {});
    const first = setup({ vm, text: 'int k;\n' });
    await page(vm, first.sync, 'int k;\n').prepare();
    first.echo('int k;\n');
    vm.held = [];
    first.type('int y;\n');
    mock.timers.tick(500);
    vm.finish(-1); // the page gave up on the write; the guest may run it later
    await settle();
    first.type('int k;\n'); // typed back: nothing to write
    vm.runJob(); // Run; the learner leaves while it runs
    first.sync.dispose();
    // From another exercise's terminal: sed -i ../copy-file/copy_file.c.
    const again = setup({ vm, text: 'int k;\n' });
    await page(vm, again.sync, 'int k;\n').prepare(); // the folder is there: WATCH at once
    assert.equal(vm.watches.length, 2);
    mock.timers.tick(5000); // a long job: clmux runs the WATCH after it
    assert.equal(vm.puts.length, 2, 'nothing written before the WATCH has run');
    vm.finish();
    await settle();
    again.guest('int k; /* sed */\n');
    assert.equal(again.editor.text, 'int k; /* sed */\n');
    assert.deepEqual(again.notes, []);
    assert.deepEqual(again.quiet, [takenNotice('copy_file.c')]);
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 2);
    warn.mock.restore();
  });

  test('R5: no report on a revisit whose WATCH waited behind a job: the editor text is written 2 s after the job ends', async () => {
    const vm = fakeVm();
    const first = setup({ vm, text: 'int old;\n' });
    await page(vm, first.sync, 'int old;\n').prepare();
    first.echo('int old;\n');
    vm.runJob();
    first.sync.dispose();
    const again = setup({ vm, text: 'int newer;\n' });
    await page(vm, again.sync, 'int newer;\n').prepare();
    mock.timers.tick(5000);
    assert.equal(vm.puts.length, 1);
    vm.finish();
    await settle();
    mock.timers.tick(1999);
    assert.equal(vm.puts.length, 1);
    mock.timers.tick(1);
    assert.deepEqual(vm.puts.at(-1).files, { 'copy_file.c': 'int newer;\n' });
  });

  test('a page closed while its folder is written sends no WATCH', async () => {
    const { vm, sync } = setup();
    vm.held = [];
    const finish = (s) => vm.finish(s);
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
    vm.held = [];
    const fail = () => vm.finish(-1);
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
