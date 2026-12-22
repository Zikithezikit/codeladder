// Tests for the exercise page's words and small rules: the lesson's name in
// the header, section ids and "On this page", the C assistant's status, the
// link after a pass, and when a run brings the results into view.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  assistStatus,
  headingId,
  lessonName,
  metaLine,
  nextLesson,
  resultsOffScreen,
  scrollToRead,
  tocEntries,
} from '../src/ui/exercise-text.js';

const LESSONS = [
  { slug: 'write-message', title: 'Write a Message' },
  { slug: 'read-file', title: 'Read a Whole File' },
  { slug: 'copy-file', title: 'Copy a File' },
];

describe('lesson name', () => {
  test('the number in the list of lessons, then the title', () => {
    assert.equal(lessonName(LESSONS, 'copy-file', 'Copy a File'), '3. Copy a File');
    assert.equal(lessonName(LESSONS, 'write-message', 'Write a Message'), '1. Write a Message');
  });

  test('a lesson missing from the list has no number', () => {
    assert.equal(lessonName(LESSONS, 'other', 'Other'), 'Other');
    assert.equal(lessonName([], 'copy-file', 'Copy a File'), 'Copy a File');
  });
});

describe('meta line', () => {
  test('difficulty and unit, in words', () => {
    assert.equal(metaLine(2, 'File I/O with file descriptors'), 'Medium · File I/O with file descriptors');
  });

  test('without a unit, the difficulty alone', () => {
    assert.equal(metaLine(3, ''), 'Hard');
    assert.equal(metaLine(undefined, undefined), 'Easy');
  });
});

describe('heading ids', () => {
  test('the step, then the words of the heading', () => {
    const taken = new Set();
    assert.equal(headingId('learn', 'Opening both files', taken), 'learn-opening-both-files');
    assert.equal(headingId('example', 'Demo: an uppercase filter', taken), 'example-demo-an-uppercase-filter');
  });

  test('code and punctuation become plain words', () => {
    const taken = new Set();
    assert.equal(headingId('learn', 'bind, listen and the backlog', taken), 'learn-bind-listen-and-the-backlog');
    assert.equal(headingId('learn', 'Why not find the end yourself?', taken), 'learn-why-not-find-the-end-yourself');
    assert.equal(headingId('learn', "O_APPEND's promise", taken), 'learn-o-append-s-promise');
  });

  test('the same heading twice gets a number', () => {
    const taken = new Set();
    assert.equal(headingId('learn', 'Zombies', taken), 'learn-zombies');
    assert.equal(headingId('learn', 'Zombies', taken), 'learn-zombies-2');
    assert.equal(headingId('learn', 'Zombies', taken), 'learn-zombies-3');
  });

  test('the same heading in two steps does not collide', () => {
    const taken = new Set();
    assert.notEqual(headingId('learn', 'Summary', taken), headingId('exercise', 'Summary', taken));
  });

  test('a heading with no letters still gets an id', () => {
    const taken = new Set();
    assert.equal(headingId('learn', '???', taken), 'learn-section');
    assert.equal(headingId('learn', '', taken), 'learn-section-2');
  });
});

describe('on this page', () => {
  test('lists the sections, without the lesson overview', () => {
    const headings = [
      { id: 'learn-in-this-lesson', text: 'In this lesson' },
      { id: 'learn-opening-both-files', text: 'Opening both files' },
      { id: 'learn-the-copy-loop', text: 'The copy loop' },
    ];
    assert.deepEqual(tocEntries(headings), [
      { href: '#learn-opening-both-files', text: 'Opening both files' },
      { href: '#learn-the-copy-loop', text: 'The copy loop' },
    ]);
  });

  test('ids are escaped for the address', () => {
    assert.deepEqual(tocEntries([{ id: 'a b', text: 'A b' }]), [{ href: '#a%20b', text: 'A b' }]);
  });

  test('nothing to list', () => {
    assert.deepEqual(tocEntries([{ id: 'learn-in-this-lesson', text: 'In this lesson' }]), []);
    assert.deepEqual(tocEntries([]), []);
  });
});

describe('C assistant status', () => {
  test('off: nothing', () => {
    assert.deepEqual(assistStatus(null), { short: '', full: '', spoken: '' });
  });

  test('downloading: a percentage, and the sizes in full', () => {
    const s = assistStatus({ state: 'loading', loaded: 3_000_000, total: 12_000_000 });
    assert.equal(s.short, 'Downloading 25%');
    assert.equal(s.full, 'C assistant: downloading clangd (3.0 of 12.0 MB, once)...');
    // Screen readers hear the step, not every tick of the download.
    assert.equal(s.spoken, 'C assistant: downloading clangd (once)...');
  });

  test('downloading without a known size', () => {
    const s = assistStatus({ state: 'loading', loaded: 0, total: 0 });
    assert.equal(s.short, 'Downloading');
    assert.equal(s.full, 'C assistant: downloading clangd (once)...');
  });

  test('the percentage stays between 0 and 99 until it is ready', () => {
    assert.equal(assistStatus({ state: 'loading', loaded: 12, total: 12 }).short, 'Downloading 99%');
    assert.equal(assistStatus({ state: 'loading', loaded: -5, total: 12 }).short, 'Downloading 0%');
  });

  test('starting and ready', () => {
    assert.deepEqual(assistStatus({ state: 'starting' }), {
      short: 'Starting', full: 'C assistant: starting...', spoken: 'C assistant: starting...',
    });
    assert.deepEqual(assistStatus({ state: 'ready' }), {
      short: 'Ready', full: 'C assistant: ready.', spoken: 'C assistant: ready.',
    });
  });

  test('stopped or not supported: why, in full', () => {
    assert.deepEqual(assistStatus({ state: 'error', message: 'out of memory' }), {
      short: 'Unavailable',
      full: 'C assistant unavailable: out of memory.',
      spoken: 'C assistant unavailable: out of memory.',
    });
    assert.equal(assistStatus({ state: 'error' }).full, 'C assistant unavailable: clangd stopped.');
    assert.equal(assistStatus({ state: 'unsupported', message: 'this page is not cross-origin isolated' }).full,
      'C assistant unavailable: this page is not cross-origin isolated.');
  });
});

describe('the link after a pass', () => {
  test('the next lesson, by name', () => {
    assert.deepEqual(nextLesson({ slug: 'count-lines', title: 'Count Lines' }, 30, false),
      { href: '#/ex/count-lines', text: 'Next lesson: Count Lines' });
  });

  test('after the last lesson: back to the list', () => {
    assert.deepEqual(nextLesson(null, 30, true), { href: '#/', text: 'You finished all 30 lessons. See them all' });
  });

  test('after the last lesson with others not done: no claim that all are', () => {
    assert.deepEqual(nextLesson(null, 30, false), { href: '#/', text: 'See all lessons' });
  });
});

describe('bringing the results into view after a run', () => {
  const vh = 800;
  test('results whose start is on screen stay put', () => {
    assert.equal(resultsOffScreen({ top: 120, bottom: 900 }, vh), false);
    assert.equal(resultsOffScreen({ top: 600, bottom: 1400 }, vh), false);
  });

  test('results below the window, or with only a sliver showing, are brought up', () => {
    assert.equal(resultsOffScreen({ top: 1200, bottom: 1900 }, vh), true);
    assert.equal(resultsOffScreen({ top: 760, bottom: 1500 }, vh), true);
  });

  test('results scrolled past, so their outcome is above the window, are brought back', () => {
    assert.equal(resultsOffScreen({ top: -300, bottom: 400 }, vh), true);
  });
});

describe('scrolling the results to the first failure', () => {
  const pane = { top: 400, bottom: 600 };
  test('a reason in view stays put', () => {
    assert.equal(scrollToRead({ top: 500, bottom: 580 }, pane), 0);
    assert.equal(scrollToRead({ top: 500, bottom: 596 }, pane), 0);
  });

  test('one below the fold comes up just enough to be read whole', () => {
    assert.equal(scrollToRead({ top: 560, bottom: 640 }, pane), 44);
  });

  test('one taller than the pane starts at the top', () => {
    assert.equal(scrollToRead({ top: 500, bottom: 900 }, pane), 96);
  });

  test('never scrolls back', () => {
    assert.equal(scrollToRead({ top: 380, bottom: 700 }, pane), 0);
  });
});
