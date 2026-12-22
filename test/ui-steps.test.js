// Tests for a lesson's three steps.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { STEPS, isStep } from '../src/ui/steps.js';

describe('exercise steps', () => {
  test('three steps in the course order', () => {
    assert.deepEqual(STEPS, ['learn', 'example', 'exercise']);
  });

  test('only those three are steps', () => {
    for (const step of STEPS) assert.equal(isStep(step), true, step);
    for (const step of ['head', 'Learn', '', 'toString', 'length', null, undefined, 0]) {
      assert.equal(isStep(step), false, String(step));
    }
  });
});
