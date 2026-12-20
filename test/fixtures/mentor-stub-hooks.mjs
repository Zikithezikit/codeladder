// Module resolve hook for the runner and UI tests: imports of src/mentor/*
// from src/runner/ and src/ui/ get small deterministic stand-ins from
// test/fixtures/mentor-stub/, so these tests do not depend on the real
// mentor (written and tested separately). Registered with
// module.register() at the top of the tests that need it.
const STUBS = new Set(['diagnostics.js', 'hints.js', 'lint.js']);

export async function resolve(specifier, context, next) {
  const parent = context.parentURL ?? '';
  const m = /^\.\.\/mentor\/([\w.-]+)$/.exec(specifier);
  if (m && STUBS.has(m[1]) && /\/src\/(runner|ui)\/[^/]+$/.test(parent)) {
    return { url: new URL(`./mentor-stub/${m[1]}`, import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
}
