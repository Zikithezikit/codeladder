// Tests for the UI's pure text helpers (src/ui/format.js) and the console
// sanitizer of the terminal view.
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
  passedCleanly,
  showsValues,
  spokenOutcome,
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
    assert.equal(vmStatusText('ready', { loadingFiles: true }), 'Linux: loading files...');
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
      /^All 2 tests passed, but one of them left something behind/);
    assert.deepEqual(summaryText({ status: 'failed', summary: { passed: 3, total: 9 } }), { kind: 'fail', text: '3 of 9 tests pass so far.' });
    assert.match(summaryText({ status: 'compile-error', summary: {} }).text, /didn't compile/);
    assert.equal(summaryText({ status: 'timeout', summary: { passed: 1, total: 9 } }, { timeoutSeconds: 10 }).text,
      'Time ran out after 10 seconds, so the tests were stopped. 1 of the 9 tests had passed by then.');
    assert.equal(summaryText({ status: 'crashed', error: 'Linux stopped or was restarted before the tests ended.', summary: {} }).kind, 'error');
    assert.equal(summaryText({ status: 'internal-error' }).kind, 'error');
  });

  test('tests whose results were cut off with the output are not said to have stopped', () => {
    const crashed = { status: 'crashed', summary: { passed: 2, total: 12 } };
    assert.match(summaryText(crashed).text, /stopped before it got through all the tests \(2 of 12 passed\)/);
    assert.match(summaryText({ ...crashed, truncated: true }).text, /printed so much that the rest of the run was cut off/);
  });

  test('a run that fails is compared with the one before', () => {
    const text = (passed, before) => summaryText({ status: 'failed', summary: { passed, total: 9 } }, { before }).text;
    assert.equal(text(0), 'None of the 9 tests pass yet.');
    assert.equal(text(0, 0), 'None of the 9 tests pass yet.');
    assert.equal(text(1), '1 of 9 tests passes so far.');
    assert.equal(text(6, 0), '6 of 9 tests pass so far.');
    assert.equal(text(6, 4), '6 of 9 tests pass, 2 more than last time.');
    assert.equal(text(4, 9), '4 of 9 tests pass, 5 fewer than last time.');
    assert.equal(text(4, 4), '4 of 9 tests pass so far.');
    assert.equal(text(0, 4), 'None of the 9 tests pass now. Last time 4 did.');
    assert.equal(summaryText({ status: 'failed', summary: { passed: 0, total: 1 } }).text, "The test doesn't pass yet.");
  });

  test('after a clean pass the lesson says what was built, in place of "Well done!"', () => {
    const built = 'That is `cp`.';
    const clean = { status: 'passed', summary: { passed: 9, total: 9 }, tests: [{ warnings: [] }] };
    const leaky = { ...clean, tests: [{ warnings: [{ kind: 'fd-leak' }] }] };
    assert.equal(passedCleanly(clean), true);
    assert.equal(passedCleanly(leaky), false);
    assert.equal(passedCleanly({ status: 'failed' }), false);
    assert.equal(passedCleanly(null), false);
    assert.equal(summaryText(clean, { built }).text, 'All 9 tests passed.');
    assert.equal(spokenOutcome(clean, { built }), 'All 9 tests passed. That is cp.');
    assert.equal(spokenOutcome(clean), 'All 9 tests passed. Well done!');
    assert.doesNotMatch(spokenOutcome(leaky, { built }), /cp/, 'not while something is left to fix');
    assert.equal(spokenOutcome({ status: 'failed', summary: { passed: 3, total: 9 } }, { built }), '3 of 9 tests pass so far.');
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
      ['the emulator stopped: Failed to fetch', /couldn't be downloaded.*connection/],
      ['the emulator stopped: NetworkError when attempting to fetch resource.', /couldn't be downloaded/],
      ['the emulator stopped: tinyemu.wasm: HTTP 404', /couldn't be downloaded/],
      ['the emulator stopped: WebAssembly is not defined', /doesn't allow WebAssembly/],
      ['the emulator stopped: CompileError: WebAssembly.instantiate(): out of memory', /WebAssembly/],
      ['Linux did not finish booting in time', /^Linux took too long to boot\. Run the tests again/],
      ['cannot start the VM worker: SecurityError', /background worker/],
      ['the VM worker failed: oops', /^The Linux emulator stopped unexpectedly \(oops\)\. It isn't your code/],
      ['the VM worker failed: load failed', /couldn't be downloaded/],
      ["part of Linux didn't download: check your connection", /^Part of Linux didn't download: check your connection\. Run the tests again\.$/],
      ['the emulator stopped: abort(42)', /^The Linux emulator stopped unexpectedly \(abort\(42\)\)/],
      ['Linux stopped or was restarted before the tests ended.', /^Linux stopped or was restarted before the tests ended\. Run the tests again\.$/],
      ['the guest went away', /^The guest went away\. Run the tests again\.$/],
      ['', /isn't your code/],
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
    assert.match(r.text, /^Linux couldn't start because its files couldn't be downloaded\./);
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
    assert.match(flat(failureText({ kind: 'file', expr: 'contents of "out.txt"', expected: '"a"', actual: '"b"' })), /`"out.txt"` doesn't hold/);
    assert.equal(flat(failureText({ kind: 'bool', expr: 'x > 0', expected: 'true', actual: 'false' })), 'Expected `x > 0` to be true, but it was false.');
    assert.match(flat(failureText({ kind: 'notnull', expr: 'p', expected: 'not NULL', actual: 'NULL' })), /valid pointer/);
  });
  test('a descriptor left open is said in words, without Expected and Actual', () => {
    const failure = { kind: 'int', expr: 'lowest_free_fd()', expected: '3', actual: '6', errno: {} };
    assert.equal(flat(failureText(failure)), "Something your code opened is still open: the lowest free descriptor was `3` before, and it's `6` now.");
    assert.equal(showsValues(failure), false);
    assert.match(flat(failureText({ ...failure, expr: 'count_open_fds()' })), /`3` descriptors were open before, and `6` are now/);
    assert.equal(showsValues({ ...failure, actual: '2' }), true, 'one closed too many is another mistake');
  });
  test("every lesson's tests compare descriptors under names the page can say in words", () => {
    const exercises = new URL('../exercises/', import.meta.url);
    const tests = fs.readdirSync(exercises, { recursive: true }).filter((file) => /test_\w+\.c$/.test(file));
    const compared = tests.flatMap((file) => [...fs.readFileSync(new URL(file, exercises), 'utf8')
      .matchAll(/ASSERT_EQ_INT\(\w*before, (.+?)\);/g)].map(([, expr]) => ({ file, expr })));
    assert.ok(compared.length > 20);
    for (const { file, expr } of compared) {
      assert.equal(showsValues({ kind: 'int', expr, expected: '3', actual: '4' }), false, `${file}: ${expr}`);
    }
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
