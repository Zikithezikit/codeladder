import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { STORAGE_KEY, createProgress, mergeEntry, syncEntry, validateData } from '../src/progress.js';

class MemoryStorage {
  constructor(initial = {}) {
    this.map = new Map(Object.entries(initial));
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

class BrokenStorage {
  getItem() {
    throw new Error('SecurityError');
  }
  setItem() {
    throw new Error('SecurityError');
  }
  removeItem() {
    throw new Error('SecurityError');
  }
}

let clock = Date.parse('2026-01-01T10:00:00Z');
const now = () => new Date(clock);
const make = (storage = new MemoryStorage(), opts = {}) => createProgress({ storage, debounceMs: 10, now, ...opts });
const stored = (storage) => JSON.parse(storage.getItem(STORAGE_KEY));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe('progress store', () => {
  test('starts empty', () => {
    const p = make();
    assert.equal(p.persistent, true);
    assert.equal(p.status('leap'), 'not-started');
    assert.equal(p.get('leap'), null);
    assert.equal(p.getCode('leap'), undefined);
  });

  test('saveCode is debounced, then persisted under codeladder:v1', async () => {
    const storage = new MemoryStorage();
    const p = make(storage);
    p.saveCode('leap', 'a');
    p.saveCode('leap', 'ab');
    assert.equal(storage.getItem(STORAGE_KEY), null, 'not written yet');
    assert.equal(p.getCode('leap'), 'ab', 'pending code is visible');
    assert.equal(p.status('leap'), 'started');
    await wait(30);
    const data = stored(storage);
    assert.equal(data.version, 1);
    assert.equal(data.exercises.leap.code, 'ab');
    assert.equal(data.exercises.leap.status, 'started');
    assert.equal(data.exercises.leap.runs, 0);
  });

  test('flush writes immediately', () => {
    const storage = new MemoryStorage();
    const p = make(storage);
    p.saveCode('leap', 'x');
    p.flush();
    assert.equal(stored(storage).exercises.leap.code, 'x');
  });

  test('recordRun counts runs and keeps passed once passed', () => {
    const storage = new MemoryStorage();
    const p = make(storage);
    p.recordRun('leap', false);
    assert.equal(p.status('leap'), 'started');
    const e = p.recordRun('leap', true);
    assert.equal(e.status, 'passed');
    assert.equal(e.passedAt, '2026-01-01T10:00:00.000Z');
    p.recordRun('leap', false);
    const data = stored(storage).exercises.leap;
    assert.equal(data.status, 'passed');
    assert.equal(data.runs, 3);
  });

  test('reloads what was saved', () => {
    const storage = new MemoryStorage();
    const a = make(storage);
    a.saveCode('darts', 'int x;');
    a.recordRun('darts', true);
    const b = make(storage);
    assert.equal(b.status('darts'), 'passed');
    assert.equal(b.getCode('darts'), 'int x;');
  });

  test('clearCode forgets code but keeps status', () => {
    const storage = new MemoryStorage();
    const p = make(storage);
    p.saveCode('leap', 'x');
    p.recordRun('leap', true);
    p.clearCode('leap');
    assert.equal(p.getCode('leap'), undefined);
    assert.equal(p.status('leap'), 'passed');
  });

  test('summary counts passed and started', () => {
    const p = make();
    p.recordRun('a', true);
    p.recordRun('b', false);
    assert.deepEqual(p.summary(['a', 'b', 'c']), { passed: 1, started: 1, total: 3 });
  });

  test('ignores corrupt stored data', () => {
    const p = make(new MemoryStorage({ [STORAGE_KEY]: '{not json' }));
    assert.deepEqual(p.all(), {});
    const q = make(new MemoryStorage({ [STORAGE_KEY]: JSON.stringify({ version: 99, exercises: {} }) }));
    assert.deepEqual(q.all(), {});
  });

  test('works in memory when localStorage throws', () => {
    const p = make(new BrokenStorage());
    assert.equal(p.persistent, false);
    p.saveCode('leap', 'x');
    p.recordRun('leap', true);
    assert.equal(p.status('leap'), 'passed');
    assert.equal(p.getCode('leap'), 'x');
  });

  test('works with no storage at all', () => {
    const p = createProgress({ storage: null });
    assert.equal(p.persistent, false);
    p.recordRun('leap', false);
    assert.equal(p.status('leap'), 'started');
  });

  test('subscribers hear about changes', () => {
    const p = make();
    const seen = [];
    const off = p.subscribe((slug) => seen.push(slug));
    p.recordRun('leap', false);
    off();
    p.recordRun('leap', false);
    assert.deepEqual(seen, ['leap']);
  });
});

describe('export and import', () => {
  test('export round-trips through import into an empty store', () => {
    const a = make();
    a.saveCode('leap', 'bool leap_year(int y) { return y % 4 == 0; }');
    a.recordRun('leap', true);
    a.recordRun('darts', false);
    const text = a.exportJSON();
    const parsed = JSON.parse(text);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.app, 'codeladder');

    const b = make();
    const res = b.importJSON(text);
    assert.deepEqual(res, { added: 2, updated: 0, skipped: 0, saved: true });
    assert.equal(b.status('leap'), 'passed');
    assert.equal(b.getCode('leap'), 'bool leap_year(int y) { return y % 4 == 0; }');
    assert.equal(b.status('darts'), 'started');
  });

  test('rejects files that are not progress files', () => {
    const p = make();
    assert.throws(() => p.importJSON('nope'), /JSON/);
    assert.throws(() => p.importJSON('[]'), /CodeLadder/);
    assert.throws(() => p.importJSON(JSON.stringify({ version: 2, exercises: {} })), /newer version/);
    for (const version of ['0.2.0', undefined, 0]) {
      assert.throws(() => p.importJSON(JSON.stringify({ name: 'some-other-file', version })), /isn't a CodeLadder progress file/);
    }
    assert.throws(() => p.importJSON(JSON.stringify({ version: 1 })), /list of exercises/);
  });

  test('skips invalid entries and keeps the rest', () => {
    const p = make();
    const text = JSON.stringify({
      version: 1,
      exercises: {
        leap: { status: 'passed', passedAt: '2025-05-01T00:00:00Z', runs: 2, code: 'ok' },
        'Bad Slug!': { status: 'passed' },
        darts: { status: 'finished' },
        grains: { status: 'started', code: 42 },
      },
    }).replace('"exercises":{', '"exercises":{"__proto__":{"status":"passed"},');
    const res = p.importJSON(text);
    assert.equal(res.added, 1);
    assert.equal(res.skipped, 4);
    assert.equal(p.status('leap'), 'passed');
    assert.equal(p.status('darts'), 'not-started');
    assert.equal(Object.prototype.status, undefined);
  });

  test('merge keeps the better status, the earliest pass, the most runs and the newer code', () => {
    const storage = new MemoryStorage();
    const p = make(storage);
    clock = Date.parse('2026-02-01T00:00:00Z');
    p.saveCode('leap', 'local code');
    p.flush();
    p.recordRun('leap', false);
    const res = p.importJSON(JSON.stringify({
      version: 1,
      exercises: {
        leap: { status: 'passed', passedAt: '2026-01-15T00:00:00Z', runs: 7, code: 'newer code', updatedAt: '2026-03-01T00:00:00Z' },
      },
    }));
    assert.equal(res.updated, 1);
    const e = p.get('leap');
    assert.equal(e.status, 'passed');
    assert.equal(e.passedAt, '2026-01-15T00:00:00Z');
    assert.equal(e.runs, 7);
    assert.equal(e.code, 'newer code');
  });

  test('merge keeps local code when the import is older', () => {
    const merged = mergeEntry(
      { status: 'passed', passedAt: '2026-01-01T00:00:00Z', runs: 3, code: 'mine', updatedAt: '2026-02-01T00:00:00Z' },
      { status: 'started', passedAt: null, runs: 1, code: 'old', updatedAt: '2026-01-01T00:00:00Z' },
    );
    assert.deepEqual(merged, { status: 'passed', passedAt: '2026-01-01T00:00:00Z', runs: 3, code: 'mine', updatedAt: '2026-02-01T00:00:00Z' });
  });

  test('validateData limits code size', () => {
    const big = 'x'.repeat(300_000);
    const { data, skipped } = validateData({ version: 1, exercises: { leap: { status: 'started', code: big } } });
    assert.equal(skipped, 1);
    assert.deepEqual(data.exercises, {});
  });
});

describe('progress shared between tabs', () => {
  test('a stale tab does not overwrite what another tab saved', () => {
    const storage = new MemoryStorage();
    const tabB = make(storage); // opened first, never reloaded
    const tabA = make(storage);
    tabA.saveCode('copy-file', 'int main(void) { return 0; }');
    tabA.recordRun('copy-file', true);
    clock += 1000;
    tabB.saveCode('append-log', 'x');
    tabB.flush();
    assert.deepEqual(Object.keys(stored(storage).exercises).sort(), ['append-log', 'copy-file']);
    const fresh = make(storage);
    assert.equal(fresh.status('copy-file'), 'passed');
    assert.equal(fresh.getCode('copy-file'), 'int main(void) { return 0; }');
    assert.equal(fresh.getCode('append-log'), 'x');
    // The stale tab now knows about the other tab's work too.
    assert.equal(tabB.status('copy-file'), 'passed');
  });

  test('the most recently changed code wins, and a reset is not undone', () => {
    const storage = new MemoryStorage();
    const tabA = make(storage);
    const tabB = make(storage);
    tabA.saveCode('leap', 'old');
    tabA.flush();
    clock += 1000;
    tabB.sync();
    tabB.clearCode('leap');
    assert.equal(stored(storage).exercises.leap.code, undefined);
    clock += 1000;
    tabA.recordRun('darts', false); // tabA still has the old code in memory
    assert.equal(stored(storage).exercises.leap.code, undefined);
    assert.equal(tabA.getCode('leap'), undefined);
    clock += 1000;
    tabA.saveCode('leap', 'newest');
    tabA.flush();
    tabB.sync();
    assert.equal(tabB.getCode('leap'), 'newest');
  });

  test('sync() pulls in other tabs\' changes and notifies subscribers', () => {
    const storage = new MemoryStorage();
    const tabA = make(storage);
    const tabB = make(storage);
    const seen = [];
    tabB.subscribe((slug) => seen.push(slug));
    assert.equal(tabB.sync(), false);
    tabA.recordRun('leap', true);
    assert.equal(tabB.status('leap'), 'not-started');
    assert.equal(tabB.sync(), true);
    assert.equal(tabB.status('leap'), 'passed');
    assert.deepEqual(seen, [null]);
  });

  test('syncEntry keeps the better status and the newer code', () => {
    const mine = { code: 'a', status: 'started', passedAt: null, runs: 3, updatedAt: '2026-01-02T00:00:00Z' };
    const theirs = { status: 'passed', passedAt: '2026-01-01T00:00:00Z', runs: 1, updatedAt: '2026-01-03T00:00:00Z' };
    const merged = syncEntry(mine, theirs);
    assert.equal(merged.status, 'passed');
    assert.equal(merged.runs, 3);
    assert.equal('code' in merged, false);
    assert.equal(syncEntry(theirs, mine).code, undefined);
    assert.equal(syncEntry({ ...mine, updatedAt: '2026-01-04T00:00:00Z' }, theirs).code, 'a');
  });
});

describe('stored progress this build cannot use', () => {
  test('a document from a newer version is never overwritten', () => {
    const raw = JSON.stringify({ version: 2, exercises: { 'copy-file': { code: 'mine', status: 'passed' } } });
    const storage = new MemoryStorage({ [STORAGE_KEY]: raw });
    const p = make(storage);
    assert.deepEqual(p.problem(), { kind: 'newer' });
    p.saveCode('append-log', 'x');
    assert.equal(p.flush(), false);
    p.recordRun('append-log', true);
    assert.equal(storage.getItem(STORAGE_KEY), raw);
    // This session still works in memory.
    assert.equal(p.status('append-log'), 'passed');
  });

  test('a newer version written by another tab stops this tab from writing', () => {
    const storage = new MemoryStorage();
    const p = make(storage);
    p.recordRun('leap', false);
    const raw = JSON.stringify({ version: 3, exercises: {} });
    storage.setItem(STORAGE_KEY, raw);
    const seen = [];
    p.subscribe((slug) => seen.push(slug));
    p.sync();
    assert.deepEqual(p.problem(), { kind: 'newer' });
    assert.deepEqual(seen, [null]);
    p.recordRun('leap', true);
    assert.equal(storage.getItem(STORAGE_KEY), raw);
  });

  test('an unreadable document is backed up before anything is written', () => {
    const storage = new MemoryStorage({ [STORAGE_KEY]: '{not json' });
    const p = make(storage);
    const problem = p.problem();
    assert.equal(problem.kind, 'corrupt');
    assert.match(problem.backupKey, /^codeladder:v1:unreadable:/);
    assert.equal(storage.getItem(problem.backupKey), '{not json');
    p.recordRun('leap', true);
    assert.equal(stored(storage).exercises.leap.status, 'passed');
    assert.equal(storage.getItem(problem.backupKey), '{not json');
    assert.equal([...storage.map.keys()].filter((k) => k.includes('unreadable')).length, 1);
  });
});

describe('failed writes', () => {
  class FullStorage extends MemoryStorage {
    constructor(limit) {
      super();
      this.limit = limit;
    }
    setItem(k, v) {
      const size = [...this.map].reduce((n, [key, val]) => n + (key === k ? 0 : val.length), 0);
      if (size + String(v).length > this.limit) throw new Error('QuotaExceededError');
      super.setItem(k, v);
    }
  }

  test('a write that does not fit is reported, and clears once a write succeeds', () => {
    const storage = new FullStorage(2000);
    const p = make(storage);
    assert.equal(p.persistent, true);
    const seen = [];
    p.subscribe((slug) => seen.push(slug));
    const big = JSON.stringify({ version: 1, exercises: { big: { code: 'x'.repeat(3000), status: 'started' } } });
    const res = p.importJSON(big);
    assert.equal(res.added, 1);
    assert.equal(res.saved, false);
    assert.deepEqual(p.problem(), { kind: 'unsaved' });
    assert.ok(seen.includes(null));
    p.recordRun('leap', true);
    assert.equal(storage.getItem(STORAGE_KEY), null);
    p.clearCode('big');
    assert.equal(p.problem(), null);
    assert.equal(stored(storage).exercises.leap.status, 'passed');
  });
});

describe('slugs that are names of Object.prototype properties', () => {
  test('constructor is an ordinary, unknown exercise', () => {
    const p = make();
    assert.equal(p.status('constructor'), 'not-started');
    assert.equal(p.get('constructor'), null);
    const res = p.importJSON(JSON.stringify({ version: 1, exercises: { constructor: { status: 'started' } } }));
    assert.equal(res.added, 1);
    assert.equal(res.updated, 0);
    assert.equal(p.status('constructor'), 'started');
    p.recordRun('constructor', true);
    assert.equal(p.status('constructor'), 'passed');
    assert.equal(typeof Object.prototype.constructor, 'function');
  });
});
