// Tests for the workbench's boundary as a splitter (src/ui/boundary.js):
// Linux's share of the height under the file tabs.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  BOUNDARY_KEY, DEFAULT_SHARE, atMost, clampShare, percent, readShare, saveShare, shareForKey, shareFromPointer,
  shareLimits, toggleLabel, toggleShare,
} from '../src/ui/boundary.js';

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

const broken = {
  getItem() {
    throw new Error('SecurityError');
  },
  setItem() {
    throw new Error('SecurityError');
  },
  removeItem() {
    throw new Error('SecurityError');
  },
};

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

// 800 px under the tabs: Linux keeps 128 px (8rem), the editor 200 px.
const LIMITS = shareLimits(800, 128, 200);

describe('the boundary\'s limits', () => {
  test('Linux keeps its minimum, and the editor its own', () => {
    near(LIMITS.min, 128 / 800);
    near(LIMITS.max, 600 / 800);
  });

  test('when both minimums do not fit, the space is shared in their proportion', () => {
    const tight = shareLimits(300, 128, 200);
    near(tight.min, 128 / 328);
    near(tight.max, 128 / 328);
  });

  test('without a size (hidden, not laid out) any share is allowed', () => {
    assert.deepEqual(shareLimits(0, 128, 200), { min: 0, max: 1 });
  });

  test('a share is kept within the limits; one that is not a number becomes the default', () => {
    near(clampShare(0.05, LIMITS), LIMITS.min);
    near(clampShare(0.9, LIMITS), LIMITS.max);
    near(clampShare(0.5, LIMITS), 0.5);
    near(clampShare(Number.NaN, LIMITS), DEFAULT_SHARE);
    near(clampShare(undefined, LIMITS), DEFAULT_SHARE);
  });

  test('the value says Linux\'s share in whole percent', () => {
    assert.equal(percent(0.404), 40);
    assert.equal(percent(0.405), 41);
  });
});

describe('the boundary\'s keys', () => {
  test('Up and Down move it by 2%: up gives Linux more', () => {
    near(shareForKey('ArrowUp', 0.4, LIMITS), 0.42);
    near(shareForKey('ArrowDown', 0.4, LIMITS), 0.38);
  });

  test('Page Up and Page Down move it by 10%', () => {
    near(shareForKey('PageUp', 0.4, LIMITS), 0.5);
    near(shareForKey('PageDown', 0.4, LIMITS), 0.3);
  });

  test('Home gives Linux its least, End its most', () => {
    near(shareForKey('Home', 0.4, LIMITS), LIMITS.min);
    near(shareForKey('End', 0.4, LIMITS), LIMITS.max);
  });

  test('it stops at the limits', () => {
    near(shareForKey('ArrowUp', LIMITS.max, LIMITS), LIMITS.max);
    near(shareForKey('PageDown', LIMITS.min + 0.01, LIMITS), LIMITS.min);
  });

  test('other keys are not the boundary\'s', () => {
    assert.equal(shareForKey('Enter', 0.4, LIMITS), null);
    assert.equal(shareForKey('ArrowLeft', 0.4, LIMITS), null);
    assert.equal(shareForKey('a', 0.4, LIMITS), null);
  });
});

describe('Enter and the button toggle Linux\'s side', () => {
  test('from any size to the most Linux can have, remembering the size it left', () => {
    const out = toggleShare(0.4, LIMITS, null);
    near(out.share, LIMITS.max);
    near(out.before, 0.4);
  });

  test('and back to that size', () => {
    const out = toggleShare(LIMITS.max, LIMITS, 0.3);
    near(out.share, 0.3);
    assert.equal(out.before, null);
  });

  test('back to the default when it was not left from another size (dragged there, or a new visit)', () => {
    near(toggleShare(LIMITS.max, LIMITS, null).share, DEFAULT_SHARE);
  });

  test('a size it left that no longer fits is kept within the limits', () => {
    const small = shareLimits(500, 128, 200); // max 0.6
    near(toggleShare(small.max, small, 0.65).share, DEFAULT_SHARE);
  });

  test('when the default is the most there is, back to the least', () => {
    const tight = shareLimits(330, 128, 200); // max is about 0.39
    near(toggleShare(tight.max, tight, null).share, tight.min);
  });

  test('Linux\'s side counts as at its most within half a percent', () => {
    assert.equal(atMost(LIMITS.max, LIMITS), true);
    assert.equal(atMost(LIMITS.max - 0.004, LIMITS), true);
    assert.equal(atMost(LIMITS.max - 0.02, LIMITS), false);
  });

  test('the button is named by what it does', () => {
    assert.equal(toggleLabel(0.4, LIMITS), 'Show more of the results and terminal');
    assert.equal(toggleLabel(LIMITS.max, LIMITS), 'Show more of the editor');
  });
});

describe('dragging the boundary', () => {
  test('the share under the pointer: what lies below it, of the space from the editor\'s top to the bottom', () => {
    near(shareFromPointer(600, 200, 1000), 0.5);
    near(shareFromPointer(900, 200, 1000), 0.125);
  });

  test('without a size, nothing to say', () => {
    assert.ok(Number.isNaN(shareFromPointer(10, 200, 200)));
  });
});

describe('the boundary is remembered in this browser', () => {
  test('as a fraction under its own key', () => {
    const store = new MemoryStorage();
    saveShare(0.35, store);
    assert.equal(store.getItem(BOUNDARY_KEY), '0.35');
    assert.equal(readShare(store), 0.35);
  });

  test('null forgets it', () => {
    const store = new MemoryStorage({ [BOUNDARY_KEY]: '0.3' });
    saveShare(null, store);
    assert.equal(store.getItem(BOUNDARY_KEY), null);
    assert.equal(readShare(store), null);
  });

  test('a value that is not a share is ignored', () => {
    for (const value of ['', 'abc', '0', '1', '-0.2', '1.5', 'NaN', 'Infinity', '{"a":1}', '0.4abc']) {
      assert.equal(readShare(new MemoryStorage({ [BOUNDARY_KEY]: value })), null, value);
    }
  });

  test('blocked or missing storage: nothing is remembered and nothing throws', () => {
    assert.equal(readShare(broken), null);
    assert.doesNotThrow(() => saveShare(0.4, broken));
    assert.equal(readShare(null), null);
    assert.doesNotThrow(() => saveShare(0.4, null));
  });
});
