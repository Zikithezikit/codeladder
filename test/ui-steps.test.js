// Tests for the exercise page's steps and the step each exercise reopens at.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { STEPS, rememberStep, stepToOpen } from '../src/ui/steps.js';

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
}

const broken = {
  getItem() {
    throw new Error('SecurityError');
  },
  setItem() {
    throw new Error('SecurityError');
  },
};

describe('exercise steps', () => {
  test('three steps in the course order', () => {
    assert.deepEqual(STEPS, ['learn', 'example', 'exercise']);
  });

  test('a first visit opens Learn', () => {
    assert.equal(stepToOpen('copy-file', new MemoryStorage()), 'learn');
  });

  test('a later visit opens the step last visited, per exercise', () => {
    const store = new MemoryStorage();
    rememberStep('copy-file', 'exercise', store);
    rememberStep('read-file', 'example', store);
    assert.equal(stepToOpen('copy-file', store), 'exercise');
    assert.equal(stepToOpen('read-file', store), 'example');
    assert.equal(stepToOpen('write-message', store), 'learn');
    rememberStep('copy-file', 'learn', store);
    assert.equal(stepToOpen('copy-file', store), 'learn');
  });

  test('invalid stored values fall back to Learn', () => {
    for (const value of ['not json', '[]', 'null', '"exercise"', '{"copy-file":"head"}', '{"copy-file":7}',
      '{"copy-file":"toString"}']) {
      const store = new MemoryStorage({ 'codeladder:steps': value });
      assert.equal(stepToOpen('copy-file', store), 'learn', value);
      assert.equal(stepToOpen('constructor', store), 'learn', value);
    }
  });

  test('an invalid step is not remembered', () => {
    const store = new MemoryStorage();
    rememberStep('copy-file', 'example', store);
    rememberStep('copy-file', 'head', store);
    assert.equal(stepToOpen('copy-file', store), 'example');
  });

  test('remembering keeps working after a bad stored value', () => {
    const store = new MemoryStorage({ 'codeladder:steps': '[1,2]' });
    rememberStep('copy-file', 'example', store);
    assert.equal(stepToOpen('copy-file', store), 'example');
  });

  test('without storage every visit opens Learn and nothing throws', () => {
    rememberStep('copy-file', 'exercise', broken);
    assert.equal(stepToOpen('copy-file', broken), 'learn');
    rememberStep('copy-file', 'exercise', null);
    assert.equal(stepToOpen('copy-file', null), 'learn');
  });
});
