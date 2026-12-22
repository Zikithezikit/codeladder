// Tests for the router's hashchange decision (src/ui/router.js), with a
// small model of the browser's session history to check that cancelling
// leaves history exactly as it was.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseRoute } from '../src/ui/format.js';
import { hashChangeDecision, nextIndex } from '../src/ui/router.js';

/**
 * Session history plus the router of src/main.js: entries {hash, index},
 * Back/Forward and links fire the router's hashchange handling. `asks`
 * answers the leave question (true: leave).
 */
function browser(startHash, { busy = () => false, asks = () => true } = {}) {
  const h = {
    entries: [{ hash: startHash, index: 0 }],
    at: 0,
    shownHash: startHash,
    shownIndex: 0,
    page: null,
    questions: 0,
    rendered: [],
    steps: [],
  };
  const show = (hash) => {
    const r = parseRoute(hash);
    // The pages that have a terminal say which address they are.
    h.page = r.name === 'exercise' || r.name === 'home' ? { name: r.name, slug: r.slug } : null;
    h.rendered.push(hash);
  };
  show(startHash);
  const current = () => h.entries[h.at];
  const hashchange = () => {
    const { hash, index } = current();
    const d = hashChangeDecision({
      route: parseRoute(hash),
      hash,
      index,
      shownHash: h.shownHash,
      shownIndex: h.shownIndex,
      page: h.page,
      confirmLeave: () => {
        if (!busy()) return true;
        h.questions += 1;
        return asks();
      },
    });
    if (d.action === 'none') return;
    if (d.action === 'undo') {
      go(d.delta);
      return;
    }
    h.shownIndex = nextIndex(index, h.shownIndex);
    if (index === undefined) current().index = h.shownIndex;
    h.shownHash = hash;
    if (d.action === 'step') h.steps.push(hash);
    else show(hash);
  };
  const go = (delta) => {
    const to = h.at + delta;
    if (to < 0 || to >= h.entries.length || delta === 0) return;
    const before = current().hash;
    h.at = to;
    if (current().hash !== before) hashchange();
  };
  h.link = (hash) => {
    h.entries.splice(h.at + 1, Infinity, { hash, index: undefined });
    h.at += 1;
    hashchange();
  };
  h.back = () => go(-1);
  h.forward = () => go(1);
  h.snapshot = () => ({ at: h.at, entries: h.entries.map((e) => e.hash) });
  return h;
}

describe('router', () => {
  test('a step change keeps the page; another page is rendered', () => {
    const b = browser('#/');
    b.link('#/ex/copy-file/learn');
    b.link('#/ex/copy-file/example');
    assert.deepEqual(b.rendered, ['#/', '#/ex/copy-file/learn']);
    assert.deepEqual(b.steps, ['#/ex/copy-file/example']);
    b.back();
    assert.deepEqual(b.steps, ['#/ex/copy-file/example', '#/ex/copy-file/learn']);
    b.back();
    assert.deepEqual(b.rendered, ['#/', '#/ex/copy-file/learn', '#/']);
  });

  test('Back while vi runs, then Cancel: history is exactly as it was, and Back still works', () => {
    let vi = false;
    const b = browser('#/', { busy: () => vi, asks: () => false });
    b.link('#/ex/other/learn');
    b.link('#/ex/copy-file/learn');
    b.link('#/ex/copy-file/exercise');
    vi = true; // vi copy_file.c in the terminal
    b.back(); // a step of the same page: no question
    assert.equal(b.questions, 0);
    b.forward();
    const shown = b.snapshot();
    assert.deepEqual(shown, { at: 3, entries: ['#/', '#/ex/other/learn', '#/ex/copy-file/learn', '#/ex/copy-file/exercise'] });
    const rendered = b.rendered.length;
    b.back(); // to Learn: still the same page
    b.back(); // to other: leaving asks; Cancel
    assert.equal(b.questions, 1);
    assert.deepEqual(b.snapshot(), { ...shown, at: 2 }, 'back on the same entry, no entry added or changed');
    assert.equal(b.rendered.length, rendered, 'the page was not rendered again');
    // vi ends: one press of Back leaves, to the entry before.
    vi = false;
    b.back();
    assert.equal(b.snapshot().at, 1);
    assert.equal(b.rendered.at(-1), '#/ex/other/learn');
    assert.deepEqual(b.snapshot().entries, shown.entries);
  });

  test('Forward while vi runs, then Cancel, stays on the page', () => {
    let vi = false;
    const b = browser('#/', { busy: () => vi, asks: () => false });
    b.link('#/ex/copy-file/learn');
    b.link('#/about');
    b.back();
    vi = true;
    const shown = b.snapshot();
    b.forward();
    assert.equal(b.questions, 1);
    assert.deepEqual(b.snapshot(), shown);
    assert.deepEqual(b.rendered, ['#/', '#/ex/copy-file/learn', '#/about', '#/ex/copy-file/learn']);
  });

  test('a jump of several entries (the Back menu) is undone in one go', () => {
    const b = browser('#/', { busy: () => b.page?.slug === 'copy-file', asks: () => false });
    b.link('#/about');
    b.link('#/local');
    b.link('#/ex/copy-file/learn');
    const shown = b.snapshot();
    // Back three entries at once, as the browser's Back menu does.
    const before = b.at;
    b.at -= 3;
    const { hash } = b.entries[b.at];
    assert.equal(hash, '#/');
    const d = hashChangeDecision({
      route: parseRoute(hash), hash, index: b.entries[b.at].index,
      shownHash: b.shownHash, shownIndex: b.shownIndex, page: b.page, confirmLeave: () => false,
    });
    assert.deepEqual(d, { action: 'undo', delta: 3 });
    b.at = before;
    assert.deepEqual(b.snapshot(), shown);
  });

  test('a new entry (a typed address) cancelled goes back to the page', () => {
    const b = browser('#/ex/copy-file/learn', { busy: () => true, asks: () => false });
    b.link('#/about');
    assert.equal(b.questions, 1);
    assert.equal(b.snapshot().at, 0);
    assert.equal(b.entries[0].hash, '#/ex/copy-file/learn');
    assert.deepEqual(b.rendered, ['#/ex/copy-file/learn']);
  });

  test('home again, by its other address, keeps the page: its terminal runs on', () => {
    const b = browser('', { busy: () => true, asks: () => false });
    b.link('#/');
    assert.equal(b.questions, 0);
    assert.deepEqual(b.rendered, ['']);
    assert.deepEqual(b.steps, ['#/']);
  });

  test('leaving home while a program runs in its terminal asks', () => {
    const b = browser('#/', { busy: () => true, asks: () => false });
    b.link('#/ex/copy-file');
    assert.equal(b.questions, 1);
    assert.deepEqual(b.rendered, ['#/']);
  });

  test('leaving is asked only from a page with a terminal, and only when it says so', () => {
    const base = { hash: '#/about', index: 3, shownHash: '#/', shownIndex: 2, route: parseRoute('#/about') };
    let asked = 0;
    const confirmLeave = () => { asked += 1; return false; };
    assert.deepEqual(hashChangeDecision({ ...base, page: null, confirmLeave }), { action: 'route' });
    assert.equal(asked, 0);
    assert.deepEqual(hashChangeDecision({ ...base, page: { name: 'exercise', slug: 'a' }, confirmLeave }), { action: 'undo', delta: -1 });
    assert.deepEqual(hashChangeDecision({ ...base, page: { name: 'exercise', slug: 'a' }, confirmLeave: () => true }), { action: 'route' });
  });

  test('the return to the shown entry after an undo does nothing', () => {
    const d = hashChangeDecision({
      route: parseRoute('#/ex/a/learn'), hash: '#/ex/a/learn', index: 4,
      shownHash: '#/ex/a/learn', shownIndex: 4, page: { name: 'exercise', slug: 'a' }, confirmLeave: () => assert.fail('asked'),
    });
    assert.deepEqual(d, { action: 'none' });
  });

  test('a new entry gets the index after the shown one', () => {
    assert.equal(nextIndex(undefined, 4), 5);
    assert.equal(nextIndex(2, 4), 2);
  });
});
