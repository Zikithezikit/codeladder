// Tests for the make test transcript (src/ui/transcript.js) and the rule for
// the click-to-run buttons (src/ui/shell-text.js).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { heldFor, runButtonState, takesKeys } from '../src/ui/shell-text.js';
import { transcriptFor } from '../src/ui/transcript.js';

const exercise = { timeout_seconds: 10 };
const compiled = { ok: true, output: '', diagnostics: [] };
const t = (id, description, status, extra = {}) => ({
  id, description, status, output: '', failure: null, signal: null, warnings: [], hint: null, seconds: null, ...extra,
});
const result = (status, tests, extra = {}) => ({
  status,
  compile: compiled,
  tests,
  summary: {
    passed: tests.filter((x) => x.status === 'pass').length,
    failed: tests.filter((x) => ['fail', 'crash', 'timeout'].includes(x.status)).length,
    total: tests.length,
  },
  ...extra,
});

describe('transcriptFor', () => {
  test('a passing run', () => {
    const text = transcriptFor(result('passed', [
      t('a', 'copies a small file', 'pass'),
      t('b', 'copies an empty file', 'pass'),
    ]), exercise);
    assert.equal(text, [
      '$ make test',
      '[ RUN      ] copies a small file',
      '[ OK       ] copies a small file',
      '[ RUN      ] copies an empty file',
      '[ OK       ] copies an empty file',
      '',
      '2 passed, 0 failed',
      'All tests passed. Well done!',
    ].join('\n'));
  });

  test('a failing test shows its message indented', () => {
    const failure = { line: 42, kind: 'int', expr: 'copy_file(src, dst)', expected: '0', actual: '-1', errno: null, hint: null };
    const text = transcriptFor(result('failed', [
      t('a', 'copies a small file', 'pass'),
      t('b', 'copies an empty file', 'fail', { failure }),
    ]), exercise);
    assert.equal(text, [
      '$ make test',
      '[ RUN      ] copies a small file',
      '[ OK       ] copies a small file',
      '[ RUN      ] copies an empty file',
      '    line 42: copy_file(src, dst)',
      '      expected: 0',
      '      actual:   -1',
      '[ FAILED   ] copies an empty file',
      '',
      '1 passed, 1 failed',
    ].join('\n'));
  });

  test('failures of other kinds read like the harness prints them', () => {
    const fail = (kind, expr, expected, actual, errno = null) => transcriptFor(result('failed', [
      t('a', 'd', 'fail', { failure: { line: 7, kind, expr, expected, actual, errno, hint: null } }),
    ]), exercise).split('\n').slice(2, -2).join('\n');
    assert.equal(fail('bool', 'ok', 'true', 'false'), '    line 7: ok\n      expected it to be true\n[ FAILED   ] d');
    assert.equal(fail('notnull', 'p', 'not NULL', 'NULL'),
      '    line 7: p\n      expected a non-NULL pointer\n[ FAILED   ] d');
    assert.equal(fail('syscall', 'f()', 'success', '-1 ENOENT', { expected: 'success', actual: 'ENOENT' }),
      '    line 7: f()\n      returned -1, errno = ENOENT\n[ FAILED   ] d');
    assert.equal(fail('errno', 'f()', '-1 ENOENT', '-1 EACCES', { expected: 'ENOENT', actual: 'EACCES' }),
      '    line 7: f()\n      expected: -1 with errno = ENOENT\n      actual:   -1 with errno = EACCES\n[ FAILED   ] d');
    assert.equal(fail('exit', 'exit()', 'return', 'exit(3)'), [
      '    the test process ended with status 3 before the test finished',
      '    (did the code under test call exit() or _exit()? with make sanitize,',
      '    look for a sanitizer report above)',
      '[ FAILED   ] d',
    ].join('\n'));
  });

  test('warnings come after what the test printed, in the harness\'s words', () => {
    const warnings = [
      { kind: 'child-running', detail: '42' },
      { kind: 'fd-leak', detail: '3 -> /tmp/ladder-x/out.txt' },
      { kind: 'zombie', detail: '43' },
      { kind: 'memory-leak', detail: '64' },
    ];
    const text = transcriptFor(result('passed', [t('a', 'copies', 'pass', { output: 'hi\n', warnings })]), exercise);
    assert.equal(text.split('\n').slice(1, 8).join('\n'), [
      '[ RUN      ] copies',
      'hi',
      '    warning: child process 42 was still running when the test ended',
      '    warning: file descriptor 3 -> /tmp/ladder-x/out.txt was left open',
      '    warning: child process 43 exited but was never waited for (zombie)',
      "    warning: heap memory was never freed (see LeakSanitizer's report above)",
      '[ OK       ] copies',
    ].join('\n'));
  });

  test('a crash and a timeout are tagged CRASHED and TIMEOUT', () => {
    const text = transcriptFor(result('failed', [
      t('a', 'reads the file', 'crash', { signal: { number: 11, name: 'SIGSEGV' } }),
      t('b', 'waits for the child', 'timeout', { seconds: 5 }),
    ]), exercise);
    assert.match(text, /^\[ RUN      \] reads the file\n    the test process was killed by SIGSEGV\n\[ CRASHED  \] reads the file$/m);
    assert.match(text, /^    still running after 5 seconds \(an infinite loop\? blocked in read\(\) or wait\(\)\?$/m);
    assert.match(text, /^\[ TIMEOUT  \] waits for the child$/m);
    assert.match(text, /\n\n0 passed, 2 failed$/);
  });

  test('a timeout is tagged TIMEOUT', () => {
    const text = transcriptFor(result('failed', [t('a', 'loops', 'timeout', { seconds: 5 })]), exercise);
    assert.ok(text.includes('[ TIMEOUT  ] loops'));
  });

  test('a compile error shows the compiler output and no summary', () => {
    const output = 'copy_file.c:3: error: \';\' expected (got "}")';
    const text = transcriptFor(result('compile-error', [], { compile: { ok: false, output, diagnostics: [] } }), exercise);
    assert.equal(text, `$ make test\n${output}`);
  });

  test('what a test printed comes before its tag, without control characters', () => {
    const text = transcriptFor(result('passed', [t('a', 'prints', 'pass', { output: 'hello\x1b[31m red\x07\n' })]), exercise);
    assert.ok(text.includes('\n[ RUN      ] prints\nhello[31m red\n[ OK       ] prints'));
  });

  test('a run that did not finish says why instead of a summary', () => {
    const timeout = transcriptFor(result('timeout', [t('a', 'loops', 'timeout')], { timeLimitSeconds: 25 }), exercise);
    assert.match(timeout, /\n\nstopped after 25 seconds$/);
    const crashed = transcriptFor({ ...result('crashed', []), error: 'failed to fetch the files of Linux' }, exercise);
    assert.equal(crashed, "$ make test\nLinux couldn't start because its files couldn't be downloaded. " +
      'Check your internet connection and run the tests again.');
  });
});

test('takesKeys: vi would take a clicked command as its own input, an open manual page is closed for it', () => {
  assert.equal(takesKeys({ busy: true, name: 'vi' }), true);
  assert.equal(takesKeys({ busy: true, name: '' }), true);
  for (const name of ['man', 'less', 'more']) assert.equal(takesKeys({ busy: true, name }), false, name);
  assert.equal(takesKeys({ busy: false, name: '' }), false);
  assert.equal(takesKeys(null), false);
});

describe('heldFor', () => {
  const setup = () => {
    let now = 0;
    let due = null;
    const said = [];
    const timers = { setTimeout: (fn, ms) => { due = { fn, at: now + ms }; return due; }, clearTimeout: (t) => { if (due === t) due = null; } };
    const say = heldFor(1000, (held) => said.push(held), timers);
    const wait = (ms) => {
      now += ms;
      if (due && due.at <= now) {
        const { fn } = due;
        due = null;
        fn();
      }
    };
    return { say, wait, said };
  };
  test('a program that ends within the second is not heard of', () => {
    const { say, wait, said } = setup();
    say(true);
    wait(900);
    say(false);
    wait(5000);
    assert.deepEqual(said, []);
  });
  test('one that stays is, once, until it ends', () => {
    const { say, wait, said } = setup();
    say(true);
    wait(600);
    say(true); // another program in its place (vi, from a script)
    wait(400);
    assert.deepEqual(said, [true]);
    say(true);
    wait(5000);
    say(false);
    say(false);
    assert.deepEqual(said, [true, false]);
    say(true);
    wait(1000);
    assert.deepEqual(said, [true, false, true]);
  });
});

describe('runButtonState', () => {
  test('enabled when Linux runs and no program holds the terminal', () => {
    assert.deepEqual(runButtonState({ vmStatus: 'ready', busy: false, name: '' }), { disabled: false, title: '' });
  });

  test('disabled with a reason while a foreground program runs', () => {
    const state = runButtonState({ vmStatus: 'ready', busy: true, name: 'vi' });
    assert.equal(state.disabled, true);
    assert.match(state.title, /vi is running in the terminal/);
    assert.match(runButtonState({ vmStatus: 'ready', busy: true, name: '' }).title, /A program is running/);
  });

  test('disabled when Linux is not available', () => {
    assert.deepEqual(runButtonState({ vmStatus: 'unavailable', busy: false, name: '' }), {
      disabled: true, title: "Linux can't run in this browser",
    });
  });
});
