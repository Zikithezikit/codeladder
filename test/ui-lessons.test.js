// Tests for the lesson list's logic: the current lesson, the main button,
// each row's state in words, and which calls fit beside a lesson.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { SAMPLE_LESSON, SAMPLE_SESSION, difficultyLabel, doneText, fitCalls, lessonState, mainAction } from '../src/ui/lessons.js';

const LESSONS = [
  { slug: 'write-message', title: 'Write a Message' },
  { slug: 'read-file', title: 'Read a Whole File' },
  { slug: 'copy-file', title: 'Copy a File' },
];

const statusOf = (map) => (slug) => map[slug] ?? 'not-started';

describe('main action', () => {
  test('nothing started: start with lesson 1', () => {
    assert.deepEqual(mainAction(LESSONS, statusOf({})), {
      kind: 'start',
      slug: 'write-message',
      number: 1,
      text: 'Start with lesson\u00a01: Write a Message',
    });
  });

  test('a lesson in progress: continue it', () => {
    const action = mainAction(LESSONS, statusOf({ 'write-message': 'passed', 'read-file': 'passed', 'copy-file': 'started' }));
    assert.equal(action.kind, 'continue');
    assert.equal(action.slug, 'copy-file');
    assert.equal(action.number, 3);
    assert.equal(action.text, 'Continue lesson\u00a03: Copy a File');
  });

  test('the next lesson not started yet, after some progress: start it', () => {
    const action = mainAction(LESSONS, statusOf({ 'write-message': 'passed' }));
    assert.equal(action.kind, 'start');
    assert.equal(action.text, 'Start lesson\u00a02: Read a Whole File');
  });

  test('gaps: the first lesson not done is current, even if a later one is', () => {
    const action = mainAction(LESSONS, statusOf({ 'write-message': 'started', 'copy-file': 'passed' }));
    assert.equal(action.slug, 'write-message');
    assert.equal(action.text, 'Continue lesson\u00a01: Write a Message');
    const gap = mainAction(LESSONS, statusOf({ 'read-file': 'passed', 'copy-file': 'started' }));
    assert.equal(gap.slug, 'write-message');
    assert.equal(gap.text, 'Start lesson\u00a01: Write a Message');
  });

  test('all done', () => {
    const all = statusOf({ 'write-message': 'passed', 'read-file': 'passed', 'copy-file': 'passed' });
    assert.deepEqual(mainAction(LESSONS, all), { kind: 'done', slug: null, number: null, text: 'You finished all 3 lessons.' });
  });

  test('no lessons', () => {
    assert.deepEqual(mainAction([], statusOf({})), { kind: 'empty', slug: null, number: null, text: 'No lessons yet.' });
  });
});

describe('state in words', () => {
  test('done and in progress win over the difficulty', () => {
    assert.equal(lessonState('passed', 3), 'Done');
    assert.equal(lessonState('started', 1), 'In progress');
  });

  test('otherwise the difficulty', () => {
    assert.equal(lessonState('not-started', 1), 'Easy');
    assert.equal(lessonState('not-started', 2), 'Medium');
    assert.equal(lessonState('not-started', 3), 'Hard');
  });

  test('a difficulty out of range is clamped', () => {
    assert.equal(difficultyLabel(0), 'Easy');
    assert.equal(difficultyLabel(undefined), 'Easy');
    assert.equal(difficultyLabel(9), 'Hard');
    assert.equal(difficultyLabel('2'), 'Medium');
  });

  test('progress counts', () => {
    assert.equal(doneText(2, 30), '2 of 30 done');
    assert.equal(doneText(0, 6), '0 of 6 done');
  });
});

describe('calls that fit', () => {
  // Widths in characters of a monospace face; the gap is two characters.
  const widths = (calls) => calls.map((c) => c.length);
  const fit = (calls, opts) => fitCalls(widths(calls), { gap: 2, more: 8, lines: 1, ...opts });

  test('all calls on one line when they fit', () => {
    // open(4) read(4) write(5) close(5) and three gaps of 2 = 24
    assert.deepEqual(fit(['open', 'read', 'write', 'close'], { width: 24 }), { count: 4, more: false });
  });

  test('the rest becomes "and more", which must fit too', () => {
    // open(4) read(4) write(5) close(5) with gaps = 24 > 23
    assert.deepEqual(fit(['open', 'read', 'write', 'close', 'lseek'], { width: 23 }), { count: 2, more: true });
    // 'open  read  and more' is 20; 'open  read  write  and more' is 27
    assert.deepEqual(fit(['open', 'read', 'write', 'close', 'lseek'], { width: 26 }), { count: 2, more: true });
    assert.deepEqual(fit(['open', 'read', 'write', 'close', 'lseek'], { width: 27 }), { count: 3, more: true });
  });

  test('a call is never cut: one too long for the line is left out', () => {
    // pthread_mutex_unlock (20) is too long for 18; the next best is one call and "and more"
    assert.deepEqual(fit(['pthread_mutex_init', 'pthread_mutex_lock', 'pthread_mutex_unlock'], { width: 18, lines: 2 }), { count: 1, more: true });
    assert.deepEqual(fit(['pthread_mutex_init', 'x'], { width: 17, lines: 2 }), { count: 0, more: true });
  });

  test('nothing fits, not even "and more"', () => {
    assert.deepEqual(fit(['pthread_mutex_init'], { width: 5 }), { count: 0, more: false });
  });

  test('several lines: calls wrap whole, as flex-wrap does', () => {
    // line 1: 'opendir  readdir' (16), line 2: 'closedir' (8)
    assert.deepEqual(fit(['opendir', 'readdir', 'closedir'], { width: 17, lines: 2 }), { count: 3, more: false });
    // a third line would be needed
    assert.deepEqual(fit(['lstat', 'opendir', 'readdir', 'closedir'], { width: 12, lines: 2 }), { count: 1, more: true });
  });

  test('all the calls when they fit, however many', () => {
    assert.deepEqual(fit(['open', 'read', 'close'], { width: 40, lines: 2, maxCalls: 2 }), { count: 3, more: false });
    // line 1: 'fork  waitpid' (13), line 2: 'execvp' (6)
    assert.deepEqual(fit(['fork', 'waitpid', 'execvp'], { width: 14, lines: 2, maxCalls: 2 }), { count: 3, more: false });
    assert.deepEqual(fit(['open', 'read'], { width: 40, lines: 2, maxCalls: 2 }), { count: 2, more: false });
  });

  test('when they do not fit, at most maxCalls calls, then "and more"', () => {
    // all five need three lines of 15; three and "and more" would fit in two
    assert.deepEqual(fit(['open', 'read', 'write', 'close', 'lseek'], { width: 15, lines: 2, maxCalls: 2 }), { count: 2, more: true });
    assert.deepEqual(fit(['open', 'read', 'write', 'close', 'lseek'], { width: 15, lines: 2 }), { count: 3, more: true });
  });

  test('no calls', () => {
    assert.deepEqual(fit([], { width: 40 }), { count: 0, more: false });
  });

  test('a width just under a whole number still fits (subpixel layout)', () => {
    assert.deepEqual(fit(['open', 'read'], { width: 9.995 }), { count: 2, more: false });
  });
});

describe('the sample session', () => {
  // [[command, ...its output lines], ...]
  const runs = (lines) => {
    const out = [];
    for (const line of lines) {
      if (line.startsWith('$ ')) out.push([line]);
      else if (out.length) out.at(-1).push(line);
    }
    return out.map((run) => run.join('\n'));
  };

  test("each command and its whole output are copied from the lesson's README, in order", async () => {
    const { readFile } = await import('node:fs/promises');
    const readme = await readFile(new URL(`../exercises/${SAMPLE_LESSON}/README.md`, import.meta.url), 'utf8');
    const blocks = [...readme.matchAll(/```console\n([\s\S]*?)```/g)].map((m) => runs(m[1].trimEnd().split('\n')));
    const wanted = runs(SAMPLE_SESSION.map((l) => ('command' in l ? `$ ${l.command}` : l.output)));
    const found = blocks.some((block) => {
      let at = 0;
      for (const run of block) if (run === wanted[at]) at += 1;
      return at === wanted.length;
    });
    assert.ok(found, `no console block in ${SAMPLE_LESSON}/README.md has these runs in order`);
  });
});
