// CodeMirror 6 editor for C files.
//
//   const ed = createEditor(parent, {doc, readOnly, label, onChange, onRun});
//   ed.getValue(); ed.setValue(text);
//   ed.jumpToLine(12);                       // select the line, scroll, focus
//   ed.setDiagnostics([{line, severity: 'error'|'warning'|'info', message}]);
//   ed.destroy();
//
// The editor uses 4-space indentation and colors tokens with `tok-*`
// classes (styled in styles.css for light and dark).
import { basicSetup } from 'codemirror';
import { indentWithTab } from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { indentUnit, syntaxHighlighting } from '@codemirror/language';
import { EditorState, Prec, StateEffect, StateField, RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, keymap } from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';

const setDiagnosticsEffect = StateEffect.define();

const SEVERITY_ORDER = { error: 3, warning: 2, info: 1 };

const diagnosticsField = StateField.define({
  create() {
    return Decoration.none;
  },
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setDiagnosticsEffect)) next = effect.value;
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function buildDiagnostics(doc, diagnostics) {
  // One decoration per line; the most severe diagnostic wins.
  const byLine = new Map();
  for (const d of diagnostics) {
    const line = Number(d.line);
    if (!Number.isInteger(line) || line < 1 || line > doc.lines) continue;
    const prev = byLine.get(line);
    const sev = SEVERITY_ORDER[d.severity] ? d.severity : 'info';
    if (!prev) byLine.set(line, { severity: sev, messages: [d.message] });
    else {
      prev.messages.push(d.message);
      if (SEVERITY_ORDER[sev] > SEVERITY_ORDER[prev.severity]) prev.severity = sev;
    }
  }
  const builder = new RangeSetBuilder();
  for (const line of [...byLine.keys()].sort((a, b) => a - b)) {
    const { severity, messages } = byLine.get(line);
    const from = doc.line(line).from;
    builder.add(
      from,
      from,
      Decoration.line({
        class: `cm-diag-line cm-diag-${severity}`,
        attributes: { title: messages.filter(Boolean).join('\n') },
      }),
    );
  }
  return builder.finish();
}

const baseTheme = EditorView.theme({
  '&': {
    color: 'var(--code-fg)',
    backgroundColor: 'var(--code-bg)',
    fontSize: '0.95rem',
    height: '100%',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.55',
  },
  '.cm-content': { caretColor: 'var(--code-fg)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--code-fg)' },
  '.cm-gutters': {
    backgroundColor: 'var(--code-gutter-bg)',
    color: 'var(--code-gutter-fg)',
    borderRight: '1px solid var(--border)',
  },
  '.cm-activeLine': { backgroundColor: 'var(--code-active-line)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--code-active-line)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--code-selection) !important',
  },
  '.cm-diag-error': { backgroundColor: 'var(--diag-error-bg)' },
  '.cm-diag-warning': { backgroundColor: 'var(--diag-warning-bg)' },
  '.cm-diag-info': { backgroundColor: 'var(--diag-info-bg)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--surface)',
    color: 'var(--fg)',
    border: '1px solid var(--border)',
  },
  '.cm-panels': { backgroundColor: 'var(--surface)', color: 'var(--fg)' },
});

export function createEditor(parent, { doc = '', readOnly = false, label = '', onChange, onRun } = {}) {
  const extensions = [
    basicSetup,
    cpp(),
    syntaxHighlighting(classHighlighter),
    EditorState.tabSize.of(4),
    indentUnit.of('    '),
    baseTheme,
    diagnosticsField,
    EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' }),
    keymap.of([indentWithTab]),
  ];
  if (onRun) {
    extensions.push(
      Prec.highest(
        keymap.of([
          {
            key: 'Mod-Enter',
            run: () => {
              onRun();
              return true;
            },
          },
        ]),
      ),
    );
  }
  if (readOnly) extensions.push(EditorState.readOnly.of(true));
  if (onChange) {
    extensions.push(
      EditorView.updateListener.of((update) => {
        if (update.docChanged) onChange(update.state.doc.toString());
      }),
    );
  }

  const view = new EditorView({
    state: EditorState.create({ doc, extensions }),
    parent,
  });

  return {
    view,
    getValue() {
      return view.state.doc.toString();
    },
    setValue(text) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        effects: setDiagnosticsEffect.of(Decoration.none),
      });
    },
    jumpToLine(lineNumber, column = 1) {
      const doc = view.state.doc;
      const n = Math.min(Math.max(1, Number(lineNumber) || 1), doc.lines);
      const line = doc.line(n);
      const pos = Math.min(line.from + Math.max(0, (Number(column) || 1) - 1), line.to);
      view.dispatch({
        selection: { anchor: pos, head: column > 1 ? pos : line.to },
        effects: EditorView.scrollIntoView(pos, { y: 'center' }),
      });
      view.focus();
    },
    setDiagnostics(diagnostics) {
      view.dispatch({ effects: setDiagnosticsEffect.of(buildDiagnostics(view.state.doc, diagnostics || [])) });
    },
    focus() {
      view.focus();
    },
    requestMeasure() {
      view.requestMeasure();
    },
    destroy() {
      view.destroy();
    },
  };
}
