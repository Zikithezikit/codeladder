// The lesson list's logic, apart from the DOM: which lesson is current, what
// the main button says, each row's state in words, and how many of a
// lesson's calls fit beside it.

const DIFFICULTY = ['Easy', 'Medium', 'Hard'];

export function difficultyLabel(level) {
  const n = Math.min(3, Math.max(1, Math.trunc(Number(level)) || 1));
  return DIFFICULTY[n - 1];
}

/** A row's state in words: Done, In progress, or else the difficulty. */
export function lessonState(status, difficulty) {
  if (status === 'passed') return 'Done';
  if (status === 'started') return 'In progress';
  return difficultyLabel(difficulty);
}

export function doneText(passed, total) {
  return `${passed} of ${total} done`;
}

/**
 * The main button: the current lesson is the first one not done.
 * Returns {kind: 'start' | 'continue' | 'done' | 'empty', slug, number, text}.
 */
export function mainAction(lessons, statusOf) {
  if (lessons.length === 0) return { kind: 'empty', slug: null, number: null, text: 'No lessons yet.' };
  const i = lessons.findIndex((l) => statusOf(l.slug) !== 'passed');
  if (i < 0) {
    return { kind: 'done', slug: null, number: null, text: `You finished all ${lessons.length} lessons.` };
  }
  const { slug, title } = lessons[i];
  const number = i + 1;
  if (statusOf(slug) === 'started') return { kind: 'continue', slug, number, text: `Continue lesson ${number}: ${title}` };
  const begun = lessons.some((l) => statusOf(l.slug) !== 'not-started');
  return { kind: 'start', slug, number, text: begun ? `Start lesson ${number}: ${title}` : `Start with lesson ${number}: ${title}` };
}

/** Whether items of these widths, in order, fit in `lines` lines (as flex-wrap lays them out). */
function fits(widths, { width, gap, lines }) {
  const room = width + 0.01; // layout widths are fractional
  let line = 1;
  let used = 0;
  for (const w of widths) {
    if (w > room) return false;
    if (used === 0) used = w;
    else if (used + gap + w <= room) used += gap + w;
    else {
      line += 1;
      used = w;
    }
    if (line > lines) return false;
  }
  return true;
}

/**
 * How many of a lesson's calls to show: as many as fit whole in `lines`
 * lines of `width`, at most `maxCalls`; when some are left out, "and more"
 * (`more` wide) must fit after them. Widths are in any one unit.
 * Returns {count, more}.
 */
export function fitCalls(widths, { width, gap, more, lines = 1, maxCalls = Infinity }) {
  const layout = { width, gap, lines };
  if (widths.length <= maxCalls && fits(widths, layout)) return { count: widths.length, more: false };
  for (let k = Math.min(widths.length - 1, maxCalls); k >= 0; k--) {
    if (fits([...widths.slice(0, k), more], layout)) return { count: k, more: true };
  }
  return { count: 0, more: false };
}

/**
 * The sample session on the home page, from copy-file's demo (its
 * README's console block): what Linux answers there is real.
 * test/ui-lessons.test.js checks that the README still has these lines.
 */
export const SAMPLE_LESSON = 'copy-file';
export const SAMPLE_SESSION = [
  { command: 'gcc -Wall -Wextra -o upper upper.c' },
  { command: "echo 'hello, kernel' | ./upper" },
  { output: 'HELLO, KERNEL' },
  { command: './upper < /etc' },
  { output: 'upper: read: Is a directory' },
];
