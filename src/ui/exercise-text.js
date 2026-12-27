// The exercise page's words and small rules, apart from the DOM: the
// lesson's name in the header, section ids and "On this page", the C
// assistant's status, the link after a pass, and when and how far a run
// scrolls to its results (src/ui/exercise.js).
import { difficultyLabel } from './lessons.js';

/** "3. Copy a File": the lesson's place in the list, then its title. */
export function lessonName(lessons, slug, title) {
  const i = lessons.findIndex((l) => l.slug === slug);
  return i < 0 ? title : `${i + 1}. ${title}`;
}

/** The quiet line under the title: "Medium · File I/O with file descriptors". */
export function metaLine(difficulty, unitTitle) {
  const level = difficultyLabel(difficulty);
  return unitTitle ? `${level} · ${unitTitle}` : level;
}

/**
 * An id for a section heading, unique on the page: the step first, so the
 * same heading in two steps (each step is shown alone) never collides.
 */
export function headingId(step, text, taken) {
  const words = String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const base = `${step}-${words || 'section'}`;
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

// Every lesson opens with this overview (docs/EXERCISES.md); it is the top
// of the page, so "On this page" leaves it out.
const OVERVIEW = 'In this lesson';

/** "On this page": [{id, text}] of Learn's headings -> [{href, text}]. */
export function tocEntries(headings) {
  return headings
    .filter((heading) => heading.text.trim() !== OVERVIEW)
    .map(({ id, text }) => ({ href: `#${encodeURIComponent(id)}`, text }));
}

/**
 * The C assistant's status (src/lsp/client.js), or null when it is off:
 *   short:  beside its checkbox, a few words that keep their width
 *   full:   with the sizes and the reason, for the tooltip
 *   spoken: for the live region; a download is said once, not per tick
 */
export function assistStatus(status) {
  if (!status) return { short: '', full: '', spoken: '' };
  const same = (short, text) => ({ short, full: text, spoken: text });
  switch (status.state) {
    case 'loading': {
      const spoken = 'C assistant: downloading clangd (once)...';
      if (!(status.total > 0)) return { short: 'Downloading', full: spoken, spoken };
      const mb = (n) => (n / 1e6).toFixed(1);
      const percent = Math.min(99, Math.max(0, Math.floor((status.loaded / status.total) * 100)));
      return {
        short: `Downloading ${percent}%`,
        full: `C assistant: downloading clangd (${mb(status.loaded)} of ${mb(status.total)} MB, once)...`,
        spoken,
      };
    }
    case 'starting':
      return same('Starting', 'C assistant: starting...');
    case 'ready':
      return same('Ready', 'C assistant: ready.');
    default:
      return same('Unavailable', `C assistant unavailable: ${status.message || 'clangd stopped'}.`);
  }
}

/**
 * The link after a pass: the next lesson, or after the last one the list.
 * Lessons open in any order, so the last may pass before others are done.
 */
export function nextLesson(next, total, allPassed) {
  if (next) return { href: `#/ex/${next.slug}`, text: `Next lesson: ${next.title}` };
  return { href: '#/', text: allPassed ? `You finished all ${total} lessons. See them all` : 'See all lessons' };
}

/**
 * Whether a finished run should scroll the results into view, or an opened
 * manual page the terminal: when their start is above the window or too low
 * to read.
 */
export function startOffScreen(rect, viewportHeight, room = 96) {
  return rect.top < 0 || rect.top > viewportHeight - room;
}

/**
 * How far to scroll the results' pane so that `part` of it can be read:
 * 0 when it is in view, else just enough, never past its first line. Both
 * are {top, bottom} in the window.
 */
export function scrollToRead(part, pane, room = 4) {
  const hidden = part.bottom + room - pane.bottom;
  return hidden <= 0 ? 0 : Math.max(0, Math.min(hidden, part.top - room - pane.top));
}
