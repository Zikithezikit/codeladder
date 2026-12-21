// Tests for the file sync between the editor and the exercise folder in the
// guest (src/ui/sync.js), with a fake VM.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

import { RESTARTED_NOTE } from '../src/ui/shell-text.js';
import { conflictNotice, createFileSync, ensureFolder, notTextNotice } from '../src/ui/sync.js';

const encode = (text) => new TextEncoder().encode(text);
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fakeVm({ status = 0 } = {}) {
  const listeners = new Map();
  const vm = {
    generation: 1,
    status,
    puts: [],
    putFiles(dir, files) {
      vm.puts.push({ dir, files });
      return Promise.resolve(vm.status);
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
function setup({ text = 'int x;\n', delayMs } = {}) {
  const vm = fakeVm();
  const editor = { text, sets: [] };
  const notes = [];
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
    onGuestChange: () => guestChanges.push(1),
    ...(delayMs === undefined ? {} : { delayMs }),
  });
  const type = (t) => {
    editor.text = t;
    sync.edited();
  };
  const guest = (data) => vm.fileChanged({ dir: 'copy-file', name: 'copy_file.c', data: typeof data === 'string' ? encode(data) : data });
  return { vm, editor, notes, guestChanges, sync, type, guest };
}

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

  test('other files and folders are not the solution', () => {
    const { vm, editor } = setup();
    vm.fileChanged({ dir: 'copy-file', name: 'copy_file.h', data: encode('x') });
    vm.fileChanged({ dir: 'other', name: 'copy_file.c', data: encode('x') });
    assert.deepEqual(editor.sets, []);
  });
});

describe('exercise folder', () => {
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
