// Tests for the UI's pure text helpers (src/ui/format.js) and the console
// sanitizer of the terminal view.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  VM_UNAVAILABLE_TEXT,
  downloadUrl,
  failureLeads,
  failureText,
  formatBytes,
  inPageAnchor,
  localCommand,
  parseRoute,
  siteBase,
  storageProblemText,
  summaryText,
  tidyPath,
  vmErrorText,
  vmStatusText,
  warningText,
} from '../src/ui/format.js';

/** Segments -> plain text, with code in backticks. */
const flat = (segments) => segments.map((s) => (typeof s === 'string' ? s : `\`${s.code}\``)).join('');

describe('routes', () => {
  test('known routes', () => {
    assert.deepEqual(parseRoute(''), { name: 'home' });
    assert.deepEqual(parseRoute('#/'), { name: 'home' });
    assert.deepEqual(parseRoute('#/about'), { name: 'about' });
    assert.deepEqual(parseRoute('#/local'), { name: 'local' });
  });
  test('a lesson opens on Learn, whatever was read or passed before', () => {
    assert.deepEqual(parseRoute('#/ex/copy-file'), { name: 'exercise', slug: 'copy-file', step: 'learn' });
    assert.deepEqual(parseRoute('#/ex/copy-file/'), { name: 'exercise', slug: 'copy-file', step: 'learn' });
  });
  test('an exercise step', () => {
    assert.deepEqual(parseRoute('#/ex/copy-file/learn'), { name: 'exercise', slug: 'copy-file', step: 'learn' });
    assert.deepEqual(parseRoute('#/ex/copy-file/example'), { name: 'exercise', slug: 'copy-file', step: 'example' });
    assert.deepEqual(parseRoute('#/ex/copy-file/exercise/'), { name: 'exercise', slug: 'copy-file', step: 'exercise' });
  });
  test('anything else is not found', () => {
    for (const hash of ['#/ex/', '#/ex/Copy_File', '#/ex/a/b', '#/ex/copy-file/Example', '#/ex/copy-file/head',
      '#/ex/copy-file/example/x', '#/ex/copy-file/constructor', '#/ex/%E0%A4%A', '#/nope', '#/about/x']) {
      assert.equal(parseRoute(hash).name, 'not-found', hash);
    }
  });
});

describe('in-page links', () => {
  test('the skip link and other in-page anchors are not navigation', () => {
    assert.equal(inPageAnchor('#main'), 'main');
    assert.equal(inPageAnchor('#errors-and-errno'), 'errors-and-errno');
    assert.equal(inPageAnchor('#caf%C3%A9'), 'café');
  });
  test('app routes are not anchors', () => {
    for (const hash of ['', '#', '#/', '#/ex/copy-file', '#/about', 'main', null, undefined, '#%E0%A4%A']) {
      assert.equal(inPageAnchor(hash), null, String(hash));
    }
  });
});

describe('work locally', () => {
  test('the command uses the page origin, or the production site', () => {
    assert.equal(localCommand('copy-file', 'https://codeladder.pages.dev'),
      'curl -fsSL https://codeladder.pages.dev/dl/copy-file.tar.gz | tar xz && cd copy-file && make test');
    assert.equal(siteBase('http://localhost:8788/#/ex/copy-file'), 'http://localhost:8788');
    assert.equal(siteBase('https://preview.codeladder.pages.dev/'), 'https://preview.codeladder.pages.dev');
    assert.equal(siteBase('https://example.org/sub/index.html'), 'https://example.org/sub');
    assert.equal(siteBase('file:///home/x/index.html'), 'https://codeladder.pages.dev');
    assert.equal(downloadUrl('read-file', 'http://localhost:8788'), 'http://localhost:8788/dl/read-file.tar.gz');
  });
});

describe('VM chip', () => {
  test('texts', () => {
    assert.equal(vmStatusText('idle'), 'Linux: not started');
    assert.equal(vmStatusText('loading', { seconds: 1.04 }), 'Linux: starting... 1.0 s');
    assert.equal(vmStatusText('loading', { loadedBytes: 3 * 1024 * 1024, seconds: 2 }), 'Linux: downloading 3.0 MB... 2.0 s');
    assert.equal(vmStatusText('booting', { seconds: 2.1 }), 'Linux: booting... 2.1 s');
    assert.equal(vmStatusText('ready'), 'Linux: ready');
    assert.equal(vmStatusText('busy'), 'Linux: running tests...');
    assert.match(vmStatusText('crashed'), /restarts/);
    assert.equal(formatBytes(500), '500 B');
    assert.equal(formatBytes(2048), '2 KB');
  });
});

describe('summaries', () => {
  test('per status', () => {
    assert.equal(summaryText({ status: 'passed', summary: { passed: 9, total: 9 } }).text, 'All 9 tests passed. Well done!');
    assert.match(summaryText({ status: 'passed', summary: { passed: 2, total: 2 }, tests: [{ warnings: [{}] }, { warnings: [] }] }).text,
      /^All 2 tests passed, but one test left resources behind/);
    assert.deepEqual(summaryText({ status: 'failed', summary: { passed: 3, total: 9 } }), { kind: 'fail', text: '3 of 9 tests passed.' });
    assert.match(summaryText({ status: 'compile-error', summary: {} }).text, /did not compile/);
    assert.match(summaryText({ status: 'timeout', summary: { passed: 1, total: 9 } }, { timeoutSeconds: 10 }).text, /after 10 seconds/);
    assert.equal(summaryText({ status: 'crashed', error: 'Linux stopped responding and was restarted.', summary: {} }).kind, 'error');
    assert.equal(summaryText({ status: 'internal-error' }).kind, 'error');
  });
});

describe('Linux errors', () => {
  const complete = (text) => {
    assert.match(text, /^[A-Z]/, text);
    assert.match(text, /[.!?]$/, text);
    assert.doesNotMatch(text, /[a-z0-9] [A-Z][a-z]+ the tests again/, text); // no missing period before the advice
  };
  test('client errors become complete sentences with advice', () => {
    const cases = [
      ['the emulator stopped: Failed to fetch', /could not be downloaded.*connection/],
      ['the emulator stopped: NetworkError when attempting to fetch resource.', /could not be downloaded/],
      ['the emulator stopped: tinyemu.wasm: HTTP 404', /could not be downloaded/],
      ['the emulator stopped: WebAssembly is not defined', /does not allow WebAssembly/],
      ['the emulator stopped: CompileError: WebAssembly.instantiate(): out of memory', /WebAssembly/],
      ['Linux did not finish booting in time', /^Linux did not finish booting in time\. Run the tests again/],
      ['cannot start the VM worker: SecurityError', /background worker/],
      ['the VM worker failed: oops', /^The Linux emulator stopped unexpectedly \(oops\)\. It is not your code/],
      ['the emulator stopped: abort(42)', /^The Linux emulator stopped unexpectedly \(abort\(42\)\)/],
      ['Linux stopped responding and was restarted.', /^Linux stopped responding and was restarted\. Run the tests again\.$/],
      ['the guest went away', /^The guest went away\. Run the tests again\.$/],
      ['', /not your code/],
    ];
    for (const [error, re] of cases) {
      const text = vmErrorText(error);
      assert.match(text, re, error);
      complete(text);
    }
  });
  test('the crashed summary uses them', () => {
    const r = summaryText({ status: 'crashed', error: 'the emulator stopped: Failed to fetch', summary: { passed: 0, total: 9 } });
    assert.equal(r.kind, 'error');
    assert.match(r.text, /^Linux could not start because its files could not be downloaded\./);
    assert.equal(summaryText({ status: 'crashed', error: VM_UNAVAILABLE_TEXT, summary: {} }).text, VM_UNAVAILABLE_TEXT);
    complete(VM_UNAVAILABLE_TEXT);
  });
  test('the chip names the unavailable state', () => {
    assert.match(vmStatusText('unavailable'), /not available in this browser/);
  });
});

describe('storage problems', () => {
  test('each kind has a message, and none means no message', () => {
    assert.equal(storageProblemText(null), null);
    assert.equal(storageProblemText({ kind: 'other' }), null);
    assert.match(storageProblemText({ kind: 'newer' }), /newer version.*Reload/);
    assert.match(storageProblemText({ kind: 'unsaved' }), /Export your progress/);
    assert.match(storageProblemText({ kind: 'corrupt', backupKey: 'codeladder:v1:unreadable:x' }), /codeladder:v1:unreadable:x/);
    assert.doesNotMatch(storageProblemText({ kind: 'corrupt', backupKey: null }), /copy/);
  });
});

describe('failure explanations', () => {
  test('stub: -1 without errno', () => {
    const text = flat(failureText({ kind: 'syscall', expr: 'copy_file("a", "b")', expected: 'success', actual: '-1 0', errno: { expected: null, actual: '0' } }));
    assert.match(text, /^`copy_file\("a", "b"\)` should have succeeded, but it returned `-1` without an error/);
  });
  test('a forked child that returned into the test is explained', () => {
    const text = flat(failureText({ kind: 'escaped', expr: 'fork()', expected: '_exit()', actual: 'return', errno: {} }));
    assert.match(text, /returned from your function into the test/);
    assert.match(text, /_exit\(\)/);
  });

  test('syscall with errno', () => {
    const text = flat(failureText({ kind: 'syscall', expr: 'f()', expected: 'success', actual: '-1 EACCES', errno: { expected: null, actual: 'EACCES' } }));
    assert.equal(text, '`f()` should have succeeded, but it returned `-1` with errno `EACCES`.');
  });
  test('errno: wrong errno, no error', () => {
    assert.equal(
      flat(failureText({ kind: 'errno', expr: 'f()', expected: '-1 ENOENT', actual: '-1 EACCES', errno: { expected: 'ENOENT', actual: 'EACCES' } })),
      '`f()` should have failed with `-1` and errno `ENOENT`, but it returned `-1` with errno `EACCES`.');
    assert.equal(
      flat(failureText({ kind: 'errno', expr: 'f()', expected: '-1 ENOENT', actual: '3', errno: { expected: 'ENOENT', actual: null } })),
      '`f()` should have failed with `-1` and errno `ENOENT`, but it returned `3` (no error).');
  });
  test('exit, file, bool, null', () => {
    assert.match(flat(failureText({ kind: 'exit', expr: 'exit()', expected: 'return', actual: 'exit(2)' })), /called `exit\(2\)`/);
    assert.match(flat(failureText({ kind: 'exit', expr: 'exit()', expected: 'return', actual: 'the test process exited' })), /ended before the test finished/);
    assert.match(flat(failureText({ kind: 'file', expr: 'contents of "out.txt"', expected: '"a"', actual: 'NULL' })), /no such file/);
    assert.match(flat(failureText({ kind: 'file', expr: 'contents of "out.txt"', expected: '"a"', actual: '"b"' })), /`"out.txt"` does not hold/);
    assert.equal(flat(failureText({ kind: 'bool', expr: 'x > 0', expected: 'true', actual: 'false' })), 'Expected `x > 0` to be true, but it was false.');
    assert.match(flat(failureText({ kind: 'notnull', expr: 'p', expected: 'not NULL', actual: 'NULL' })), /valid pointer/);
  });
  test('warnings: paths are shown relative to the test directory', () => {
    assert.equal(tidyPath('3 -> /work/job/tmp/ladder-MkgoNJ/in.txt'), '3 -> in.txt');
    assert.equal(flat(warningText({ kind: 'fd-leak', detail: '3 -> /work/job/tmp/ladder-MkgoNJ/in.txt' })),
      'File descriptor `3` was left open (`in.txt`).');
    assert.equal(flat(warningText({ kind: 'zombie', detail: '248' })), 'Child process `248` exited but was never waited for (a zombie).');
  });
});

describe('a failing test right after the outcome', () => {
  test('when any test failed, crashed or timed out', () => {
    for (const status of ['fail', 'crash', 'timeout']) {
      assert.equal(failureLeads({ tests: [{ status: 'pass' }, { status }] }), true);
    }
    assert.equal(failureLeads({ tests: [{ status: 'pass' }, { status: 'not-run' }] }), false);
  });

  test('not when compiler warnings come before the tests, or before a run', () => {
    assert.equal(failureLeads({ compile: { diagnostics: [{ severity: 'warning' }] }, tests: [{ status: 'fail' }] }), false);
    assert.equal(failureLeads(null), false);
  });
});
