// Stand-in for src/mentor/lint.js in the UI tests.
export function lint(source) {
  return String(source).includes('signal(')
    ? [{ rule: 'use-sigaction', line: 1, column: 1, severity: 'warning', title: 't', explanation: 'e', fix: 'f' }]
    : [];
}
