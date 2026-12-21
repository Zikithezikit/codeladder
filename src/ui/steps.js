// The exercise page's steps, and the step `#/ex/<slug>` reopens: the one
// last visited for that exercise, or Learn on a first visit. Remembered in
// localStorage under `codeladder:steps` as {slug: step}.

export const STEPS = ['learn', 'example', 'exercise'];

const KEY = 'codeladder:steps';

const defaultStore = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // storage blocked
  }
};

function read(store) {
  try {
    const value = JSON.parse(store?.getItem(KEY) ?? 'null');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function isStep(step) {
  return STEPS.includes(step);
}

/** Remember the step shown for an exercise (silently does nothing without storage). */
export function rememberStep(slug, step, store = defaultStore()) {
  if (!isStep(step) || !store) return;
  const steps = read(store);
  if (Object.hasOwn(steps, slug) && steps[slug] === step) return;
  steps[slug] = step;
  try {
    store.setItem(KEY, JSON.stringify(steps));
  } catch {
    // Storage full or blocked: #/ex/<slug> opens Learn next time.
  }
}

/** The step to open for `#/ex/<slug>`. */
export function stepToOpen(slug, store = defaultStore()) {
  const steps = read(store);
  const step = Object.hasOwn(steps, slug) ? steps[slug] : null;
  return isStep(step) ? step : 'learn';
}
