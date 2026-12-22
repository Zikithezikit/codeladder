// The workbench's boundary as a splitter (spec: "Exercise"): how much of
// the height under the file tabs Linux's side (results and terminal) has,
// as a share from 0 to 1. The page (src/ui/exercise.js) measures and
// draws; the rules are here. Remembered in localStorage under
// `codeladder:boundary` as that share.
//
// Up and Down move the boundary by 2%, Page Up and Page Down by 10%; Home
// gives Linux its least and End its most, as the share is the separator's
// value. Enter, and the button beside Run tests, toggle between the size
// the learner had and the most Linux can have (the editor keeps its few
// lines): the quick way to read a long result or use vi, and back.

export const BOUNDARY_KEY = 'codeladder:boundary';
export const DEFAULT_SHARE = 0.4;
const STEP = 0.02;
const PAGE = 0.1;
// Within this of its most, Linux's side counts as at its most.
const EPSILON = 0.005;

const defaultStore = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // storage blocked
  }
};

/**
 * The shares Linux's side may have when `available` px are shared with the
 * editor: at least `minLinux` px for Linux, `minEditor` px for the editor.
 * If both do not fit, the space is shared in their proportion.
 */
export function shareLimits(available, minLinux, minEditor) {
  if (!(available > 0)) return { min: 0, max: 1 };
  const min = minLinux / available;
  const max = 1 - minEditor / available;
  if (min <= max) return { min, max };
  const fair = minLinux / (minLinux + minEditor);
  return { min: fair, max: fair };
}

export function clampShare(share, { min, max }) {
  const value = Number.isFinite(share) ? share : DEFAULT_SHARE;
  return Math.min(max, Math.max(min, value));
}

/** The separator's value: Linux's share in whole percent. */
export function percent(share) {
  return Math.round(share * 100);
}

/** The share after a key on the focused boundary, or null if the key is not its. */
export function shareForKey(key, share, limits) {
  const moves = { ArrowUp: STEP, ArrowDown: -STEP, PageUp: PAGE, PageDown: -PAGE };
  if (key in moves) return clampShare(share + moves[key], limits);
  if (key === 'Home') return limits.min;
  if (key === 'End') return limits.max;
  return null;
}

/** Whether Linux's side has (about) the most it can have. */
export function atMost(share, limits) {
  return share >= limits.max - EPSILON;
}

/**
 * Enter or the button: to Linux's most, remembering `share` as `before`;
 * from there back to `before`, or the default, or Linux's least, whichever
 * is the first that is not the most already.
 */
export function toggleShare(share, limits, before) {
  if (!atMost(share, limits)) return { share: limits.max, before: share };
  for (const candidate of [before, DEFAULT_SHARE]) {
    if (!Number.isFinite(candidate)) continue;
    const next = clampShare(candidate, limits);
    if (!atMost(next, limits)) return { share: next, before: null };
  }
  return { share: limits.min, before: null };
}

/** What the toggle does from `share`, as its name. */
export function toggleLabel(share, limits) {
  return atMost(share, limits) ? 'Show more of the editor' : 'Show more of the results and terminal';
}

/** The share for a pointer at `y`, between the editor's top and the bottom of Linux's side. */
export function shareFromPointer(y, top, bottom) {
  if (!(bottom > top)) return Number.NaN;
  return (bottom - y) / (bottom - top);
}

/** The remembered share, or null (none, not a share, or no storage). */
export function readShare(store = defaultStore()) {
  let raw = null;
  try {
    raw = store?.getItem(BOUNDARY_KEY) ?? null;
  } catch {
    return null;
  }
  if (raw === null || !/^\s*\d*\.?\d+\s*$/.test(raw)) return null;
  const share = Number(raw);
  return share > 0 && share < 1 ? share : null;
}

/** Remember `share`; null forgets it. Silently does nothing without storage. */
export function saveShare(share, store = defaultStore()) {
  try {
    if (share === null) store?.removeItem(BOUNDARY_KEY);
    else store?.setItem(BOUNDARY_KEY, String(Math.round(share * 1000) / 1000));
  } catch {
    // Storage full or blocked: the size lasts for this visit.
  }
}
