// Glue to the mentor's linter: never throws, always returns well-formed
// findings ({rule, line, column, severity, title, explanation, fix}).
import { lint } from '../mentor/lint.js';

export function runLint(source) {
  let findings;
  try {
    findings = lint(String(source ?? ''));
  } catch (err) {
    console.warn('lint failed', err);
    return [];
  }
  if (!Array.isArray(findings)) return [];
  return findings
    .filter((f) => f && typeof f === 'object')
    .map((f) => ({
      rule: String(f.rule ?? ''),
      line: Number(f.line) || 0,
      column: Number(f.column) || 1,
      severity: f.severity === 'warning' ? 'warning' : 'info',
      title: String(f.title ?? ''),
      explanation: String(f.explanation ?? ''),
      fix: String(f.fix ?? ''),
    }))
    .sort((a, b) => a.line - b.line || a.column - b.column);
}
