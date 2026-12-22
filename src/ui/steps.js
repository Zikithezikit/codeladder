// A lesson's three steps, in the order it is read. Its plain address,
// #/ex/<slug>, is the first (parseRoute in src/ui/format.js).
export const STEPS = ['learn', 'example', 'exercise'];

export function isStep(step) {
  return STEPS.includes(step);
}
