// The results panel: overall status, compiler diagnostics with hints,
// per-test results (expected/actual, errno names, crash signals, timeouts),
// fd-leak/zombie warnings and the mentor's lint findings, each with its
// explanation. Input: a result from src/runner/run.js (docs/ARCHITECTURE.md).
import { h, icon, inlineCode } from './dom.js';
import { failureLeads, failureText, passedCleanly, showsValues, summaryText, tidyPath, warningText, warningTitle } from './format.js';

function basename(file) {
  return String(file ?? '').split('/').pop();
}

/** Segments ([string | {code}]) -> nodes. */
export function rich(segments) {
  return (segments ?? []).map((s) => (s && typeof s === 'object' ? h('code', null, s.code) : s));
}

/** A hint box: title, explanation, fix. */
export function hintBox(hint, className = '') {
  if (!hint || (!hint.title && !hint.explanation && !hint.fix)) return null;
  return h(
    'div',
    { class: ['hint', className] },
    hint.title ? h('p', { class: 'hint-title' }, inlineCode(hint.title)) : null,
    hint.explanation ? h('p', { class: 'hint-text' }, inlineCode(hint.explanation)) : null,
    hint.fix ? h('p', { class: 'hint-fix' }, h('strong', null, 'How to fix it: '), inlineCode(hint.fix)) : null,
  );
}

/**
 * The full hint the first time it appears in a result; after that a
 * collapsed copy, so nine identical failures do not repeat the same text.
 */
function onceHint(hint, ctx) {
  if (!hint) return null;
  const key = hint.id || hint.title;
  if (!ctx.seenHints || !key) return hintBox(hint);
  if (!ctx.seenHints.has(key)) {
    ctx.seenHints.add(key);
    return hintBox(hint);
  }
  return h('details', { class: 'hint-again' }, h('summary', null, 'Why? (same explanation as above)'), hintBox(hint));
}

function jumpButton(ctx, file, line, column, label, cls = 'diag-loc') {
  const name = basename(file);
  if (!ctx.onJump || !line || !ctx.jumpableFiles?.has(name)) return h('span', { class: cls }, label);
  return h('button', {
    type: 'button',
    class: `${cls} link-button`,
    title: `Go to line ${line} of ${name}`,
    onclick: () => ctx.onJump(name, Number(line), Number(column) || 1),
  }, label);
}

/** The outcome in a sentence, which heads the panel (options: see summaryText). */
export function outcomeLine(result, options) {
  const { kind, text } = summaryText(result, options);
  return h('p', { class: ['status-line', `status-line-${kind}`] },
    icon(kind === 'ok' ? 'pass' : kind === 'error' ? 'warning' : 'fail'), h('span', null, text));
}

const TEST_STATUS = {
  pass: { label: 'passed', icon: 'pass' },
  fail: { label: 'failed', icon: 'fail' },
  crash: { label: 'crashed', icon: 'crash' },
  timeout: { label: 'timed out', icon: 'timeout' },
  'not-run': { label: 'did not run', icon: 'not-run' },
};

function valueRow(label, value) {
  return h('div', { class: 'value-row' },
    h('dt', null, label),
    h('dd', null, h('code', { class: 'value' }, value === '' ? '""' : value)));
}

function testItem(test, ctx) {
  const st = TEST_STATUS[test.status] ?? TEST_STATUS['not-run'];
  const f = test.failure;
  const details = [];
  if (f) {
    details.push(h('p', { class: 'failure-text' }, rich(failureText(f))));
    if (showsValues(f)) {
      details.push(h('dl', { class: 'values' },
        valueRow('Expected', f.expected),
        valueRow('Actual', f.kind === 'file' && f.actual === 'NULL' ? '(file missing)'
          : f.kind === 'file' && /^UNREADABLE /.test(f.actual) ? '(cannot be read)' : f.actual)));
    }
    if (f.hint) details.push(onceHint(f.hint, ctx));
  }
  if (test.status === 'crash') {
    details.push(h('p', { class: 'failure-text' },
      test.signal
        ? ['The test process was killed by ', h('code', null, test.signal.name), ` (signal ${test.signal.number}).`]
        : 'The test program stopped while this test was running.'));
    if (test.hint) details.push(onceHint(test.hint, ctx));
  }
  if (test.status === 'timeout') {
    details.push(h('p', { class: 'failure-text' },
      test.seconds
        ? `Still running after ${test.seconds} seconds, so the test was stopped.`
        : 'This test was running when the time ran out.'));
    if (test.hint) details.push(onceHint(test.hint, ctx));
  }
  if (f?.line > 0 && ctx.testFile) {
    details.push(h('p', { class: 'small' },
      jumpButton(ctx, ctx.testFile, f.line, 1, ['See the test: ', h('code', null, `${ctx.testFile}:${f.line}`)], 'test-link')));
  }
  for (const w of test.warnings ?? []) {
    details.push(h('p', { class: 'test-warning' }, icon('warning'), h('span', null, rich(warningText(w)))));
  }
  if (test.output && test.output.trim()) {
    details.push(h('details', { class: 'test-output' },
      h('summary', null, 'What the test printed'),
      h('pre', null, tidyPath(test.output))));
  }
  return h(
    'li',
    { class: ['test', `test-${test.status}`, test.warnings?.length && 'test-warned'] },
    h('div', { class: 'test-head' },
      icon(st.icon, 'test-icon'),
      h('span', { class: 'test-desc' }, test.description || test.id),
      h('span', { class: 'test-status-label' }, st.label)),
    details.length ? h('div', { class: 'test-body' }, details) : null,
  );
}

function diagnosticItem(diag, ctx) {
  const file = basename(diag.file);
  const where = file && diag.line ? `${file}:${diag.line}` : file;
  const severity = diag.severity === 'warning' ? 'warning' : 'error';
  return h(
    'li',
    { class: ['diag', `diag-${severity}`] },
    h('div', { class: 'diag-head' },
      h('span', { class: 'diag-severity' }, severity === 'warning' ? 'Warning' : 'Error'),
      where ? jumpButton(ctx, file, diag.line, diag.column, where) : null),
    h('pre', { class: 'diag-message' }, diag.message ?? ''),
    hintBox(diag.hint),
  );
}

function findingItem(finding, ctx) {
  const file = ctx.exercise?.files?.solution ?? '';
  return h(
    'li',
    { class: ['finding', `finding-${finding.severity === 'warning' ? 'warning' : 'info'}`] },
    h('div', { class: 'diag-head' },
      h('span', { class: 'diag-severity' }, finding.severity === 'warning' ? 'Worth fixing' : 'Note'),
      finding.line ? jumpButton(ctx, file, finding.line, finding.column, `${file}:${finding.line}`) : null,
      finding.rule ? h('span', { class: 'rule-id' }, finding.rule) : null),
    hintBox({ title: finding.title, explanation: finding.explanation, fix: finding.fix }),
  );
}

/** One explanation per warning kind, listing the tests where it happened. */
function warningsSection(tests) {
  const byKind = new Map();
  for (const t of tests) {
    for (const w of t.warnings ?? []) {
      if (!byKind.has(w.kind)) {
        // Paths as in the test's own line, where the test's directory itself has none left.
        const hint = w.hint && { ...w.hint, explanation: tidyPath(w.hint.explanation).replace(': ``', '') };
        byKind.set(w.kind, { hint, tests: new Set() });
      }
      byKind.get(w.kind).tests.add(t.description || t.id);
    }
  }
  if (!byKind.size) return null;
  return h('section', { class: 'panel-section' },
    h('h3', null, 'Resource warnings'),
    h('p', { class: 'muted small' },
      'When a test passes, the site also looks for file descriptors left open and child processes nobody waited for. ',
      'The test still counts, but these are real bugs.'),
    h('ul', { class: 'finding-list' }, [...byKind].map(([kind, { hint, tests: names }]) =>
      h('li', { class: 'finding finding-warning' },
        h('div', { class: 'diag-head' },
          h('span', { class: 'diag-severity' }, warningTitle(kind)),
          h('span', { class: 'muted small' }, `in ${names.size} test${names.size === 1 ? '' : 's'}`)),
        hintBox(hint)))));
}

const RANK = { crash: 0, timeout: 1, fail: 2, 'not-run': 3, pass: 4 };

/**
 * Build the results panel content under the outcome.
 *   result:   runner result, or null before the first run
 *   findings: lint findings for the current code
 *   ctx:      {exercise, testFile, jumpableFiles: Set, onJump(file, line, col),
 *              nextLink: Node|null}
 * After a clean pass the lesson's own line comes first: what the learner
 * just built (exercise.built, from config.json).
 */
export function renderResults(result, findings, context) {
  const ctx = { ...context, seenHints: new Set() };
  const parts = [];
  if (result) {
    if (passedCleanly(result) && ctx.exercise?.built) {
      parts.push(h('p', { class: 'built' }, inlineCode(ctx.exercise.built)));
    }
    if (result.status === 'passed' && ctx.nextLink) parts.push(ctx.nextLink);

    if (result.status === 'internal-error' && result.error) {
      parts.push(h('p', { class: 'muted small' }, result.error));
    }
    // The outcome of a run that ended this way says it.
    if (result.truncated && result.status !== 'crashed') {
      parts.push(h('p', { class: 'muted small' },
        'The program printed so much that the rest was cut off. Is there a loop that never stops printing?'));
    }

    const diags = result.compile?.diagnostics ?? [];
    if (diags.length) {
      const sorted = [...diags].sort((a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1));
      parts.push(h('section', { class: 'panel-section' },
        h('h3', null, result.compile.ok ? 'Compiler warnings' : 'Compiler errors'),
        h('ul', { class: 'diag-list' }, sorted.map((d) => diagnosticItem(d, ctx)))));
    } else if (result.status === 'compile-error' && result.compile?.output) {
      parts.push(h('section', { class: 'panel-section' },
        h('h3', null, 'Compiler output'),
        h('pre', { class: 'diag-message' }, result.compile.output)));
    }

    const tests = result.tests ?? [];
    if (tests.length && result.status !== 'compile-error' && result.status !== 'internal-error') {
      const ordered = [...tests].sort((a, b) => (RANK[a.status] ?? 3) - (RANK[b.status] ?? 3));
      parts.push(h('section', { class: 'panel-section' },
        h('h3', { class: failureLeads(result) && 'visually-hidden' }, 'Tests'),
        h('ol', { class: 'test-list' }, ordered.map((t) => testItem(t, ctx)))));
      const warnings = warningsSection(tests);
      if (warnings) parts.push(warnings);
    }
  }

  if (findings && findings.length) {
    parts.push(h('section', { class: 'panel-section' },
      h('h3', null, 'Mentor notes'),
      h('p', { class: 'muted small' }, "From a quick look through your code for common mistakes with Linux calls. They're suggestions: they don't affect the tests."),
      h('ul', { class: 'finding-list' }, findings.map((f) => findingItem(f, ctx)))));
  }

  if (result?.raw) {
    parts.push(h('details', { class: 'panel-section raw-output' },
      h('summary', null, 'Raw output from Linux'),
      h('pre', null, result.raw.replace(/\x1f/g, ' | '))));
  }

  if (!parts.length && !result) {
    parts.push(h('p', { class: 'muted' }, 'Nothing here yet. Press Run tests to see what Linux makes of your code.'));
  }
  return parts;
}
