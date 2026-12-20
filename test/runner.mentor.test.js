// src/runner/run.js together with the real mentor (src/mentor/hints.js):
// values the harness prints as a number are named and explained by the
// mentor. test/runner.run.test.js covers the parser with a stand-in mentor.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseJobOutput } from '../src/runner/run.js';

const US = '\x1f';
const rec = (...f) => `@@LADDER${US}${f.join(US)}\n`;
const ok = '@@COMPILE\n@@COMPILED 0\n';
const one = (record) => parseJobOutput(ok + rec('START', 'a', 'A') + record + rec('DONE', 0, 1), 1, {}).tests[0];

describe('runner with the real mentor', () => {
  test('"errno <n>" gets the mentor\'s name and hint', () => {
    const f = one(rec('FAIL', 'a', 9, 'syscall', 'bind(fd, ...)', 'success', '-1 errno 99')).failure;
    assert.deepEqual(f.errno, { expected: null, actual: 'EADDRNOTAVAIL' });
    assert.equal(f.hint.id, 'errno-EADDRNOTAVAIL');
    assert.match(f.hint.fix, /htonl\(INADDR_LOOPBACK\)/);
  });

  test('a number the mentor does not know either stays a number, with the generic hint', () => {
    const f = one(rec('FAIL', 'a', 9, 'syscall', 'f()', 'success', '-1 errno 4000')).failure;
    assert.deepEqual(f.errno, { expected: null, actual: '4000' });
    assert.equal(f.hint.id, 'errno-unknown');
  });

  test('named errnos are unchanged', () => {
    const f = one(rec('FAIL', 'a', 9, 'errno', 'f()', '-1 ENOENT', '-1 EADDRNOTAVAIL')).failure;
    assert.deepEqual(f.errno, { expected: 'ENOENT', actual: 'EADDRNOTAVAIL' });
    assert.equal(f.hint.id, 'errno-EADDRNOTAVAIL');
  });

  test('"SIG?" and "signal <n>" get the mentor\'s name and hint from the number', () => {
    for (const name of ['SIG?', 'signal 25']) {
      const t = one(rec('CRASH', 'a', 25, name));
      assert.deepEqual(t.signal, { number: 25, name: 'SIGXFSZ' }, name);
      assert.equal(t.hint.id, 'signal-SIGXFSZ', name);
    }
  });

  test('a real-time signal keeps the harness name and gets the generic hint', () => {
    const t = one(rec('CRASH', 'a', 36, 'SIGRTMIN+2'));
    assert.deepEqual(t.signal, { number: 36, name: 'SIGRTMIN+2' });
    assert.equal(t.hint.id, 'signal-unknown');
  });
});
