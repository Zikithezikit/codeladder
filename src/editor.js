// CodeMirror 6 editor for C files.
//
//   const ed = createEditor(parent, {doc, readOnly, label, describedBy, onChange, onRun, vim, lsp});
//   (describedBy: the id of the note on the editor's keys)
//   ed.getValue(); ed.setValue(text);
//   ed.jumpToLine(12);                       // select the line, scroll, focus
//   ed.setDiagnostics([{line, severity: 'error'|'warning'|'info', message}]);
//   ed.setVim(true);                         // vim key bindings on or off
//   ed.setLanguageServer({client, uri});     // join clangd (src/lsp/client.js), or null
//   ed.destroy();
//
// The editor uses 4-space indentation and colors tokens with `tok-*`
// classes (styled in src/styles/base.css for light and dark).
//
// With a language server the editor gets clangd's completions, hover
// documentation, signature help and live diagnostics, plus F12 (go to
// definition), Shift-F12 (references), F2 (rename), Shift-Alt-F (format)
// and Mod-K Mod-I (show the documentation at the cursor). In vim mode,
// gd, gD (declaration), gr and K do the same in normal mode, :w runs the tests and :format
// formats the file.
import { basicSetup } from 'codemirror';
import { indentWithTab } from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { indentUnit, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState, Prec, StateEffect, StateField, RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, keymap, showTooltip } from '@codemirror/view';
import { closeCompletion } from '@codemirror/autocomplete';
import { classHighlighter } from '@lezer/highlight';
import { LSPPlugin, findReferences, formatDocument, jumpToDeclaration, jumpToDefinition } from '@codemirror/lsp-client';
import { Vim, getCM, vim } from '@replit/codemirror-vim';

// ---------------------------------------------------------------------------
// Documentation at the cursor (the keyboard way to get a hover tooltip)

const setCursorDoc = StateEffect.define();

const cursorDocField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setCursorDoc)) return e.value;
    return tr.docChanged || tr.selection ? null : value;
  },
  provide: (f) => showTooltip.from(f),
});

/** Ask the language server for the documentation of the symbol at the cursor. */
export function showDocumentationAtCursor(view) {
  const plugin = LSPPlugin.get(view);
  if (!plugin) return false;
  const pos = view.state.selection.main.head;
  plugin.client.sync();
  plugin.client
    .request('textDocument/hover', { textDocument: { uri: plugin.uri }, position: plugin.toPosition(pos) })
    .then((result) => {
      if (!result?.contents || view.state.selection.main.head !== pos) return;
      const html = plugin.docToHTML(result.contents);
      if (!html.trim()) return;
      view.dispatch({
        effects: setCursorDoc.of({
          pos,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.className = 'cm-lsp-documentation cm-cursor-doc';
            dom.innerHTML = html;
            return { dom };
          },
        }),
      });
    })
    .catch(() => {});
  return true;
}

const closeCursorDoc = (view) => {
  if (!view.state.field(cursorDocField, false)) return false;
  view.dispatch({ effects: setCursorDoc.of(null) });
  return true;
};

// ---------------------------------------------------------------------------
// Vim

// What :w runs, per editor.
const runCommands = new WeakMap();
let vimConfigured = false;

function configureVim() {
  if (vimConfigured) return;
  vimConfigured = true;
  const viewOf = (cm) => cm.cm6;
  Vim.defineEx('write', 'w', (cm) => runCommands.get(viewOf(cm))?.());
  Vim.defineEx('format', 'form', (cm) => formatDocument(viewOf(cm)));
  Vim.defineAction('lspDefinition', (cm) => jumpToDefinition(viewOf(cm)));
  Vim.defineAction('lspDeclaration', (cm) => jumpToDeclaration(viewOf(cm)));
  Vim.defineAction('lspReferences', (cm) => findReferences(viewOf(cm)));
  Vim.defineAction('lspHover', (cm) => showDocumentationAtCursor(viewOf(cm)));
  Vim.mapCommand('gd', 'action', 'lspDefinition', {}, { context: 'normal' });
  Vim.mapCommand('gD', 'action', 'lspDeclaration', {}, { context: 'normal' });
  Vim.mapCommand('gr', 'action', 'lspReferences', {}, { context: 'normal' });
  Vim.mapCommand('K', 'action', 'lspHover', {}, { context: 'normal' });
}

// Vim handles Escape before any other keymap sees it, so leaving insert
// mode also closes the completion list and the documentation tooltip.
const closePopupsOnNormalMode = ViewPlugin.define((view) => {
  let cm = null;
  const onMode = (event) => {
    if (event?.mode === 'insert') return;
    closeCompletion(view);
    closeCursorDoc(view);
  };
  const attach = () => {
    cm = getCM(view);
    cm?.on('vim-mode-change', onMode);
  };
  queueMicrotask(attach);
  return {
    destroy() {
      cm?.off('vim-mode-change', onMode);
    },
  };
});

function vimExtension(on) {
  if (!on) return [];
  configureVim();
  // vim() must come before the other keymaps to see keys first.
  return [Prec.highest(vim({ status: true })), closePopupsOnNormalMode];
}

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
    color: 'var(--ink)',
    backgroundColor: 'var(--ground)',
    fontSize: 'var(--text-code)',
    height: '100%',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.55',
  },
  '.cm-content': { caretColor: 'var(--ink)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ink)' },
  '.cm-gutters': {
    backgroundColor: 'var(--ground)',
    color: 'var(--muted)',
    borderRight: '1px solid var(--rule)',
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
    backgroundColor: 'var(--ground)',
    color: 'var(--ink)',
    border: '1px solid var(--rule)',
  },
  '.cm-panels': { backgroundColor: 'var(--ground)', color: 'var(--ink)' },
});

export function createEditor(parent, {
  doc = '', readOnly = false, label = '', describedBy = '', onChange, onRun, vim: vimOn = false, lsp = null,
} = {}) {
  const vimSlot = new Compartment();
  const lspSlot = new Compartment();
  const lspExtension = (server) => (server ? server.client.plugin(server.uri, 'c') : []);
  const extensions = [
    vimSlot.of(vimExtension(vimOn)),
    basicSetup,
    cpp(),
    syntaxHighlighting(classHighlighter),
    EditorState.tabSize.of(4),
    indentUnit.of('    '),
    baseTheme,
    // Half of Run tests hangs over the editor's last lines: the caret's line
    // stops above it (src/styles/exercise.css, .run-bar).
    EditorView.scrollMargins.of(() => ({ bottom: 32 })),
    diagnosticsField,
    EditorView.contentAttributes.of({
      'aria-label': label,
      ...(describedBy ? { 'aria-describedby': describedBy } : {}),
      spellcheck: 'false',
      autocapitalize: 'off',
      autocorrect: 'off',
    }),
    keymap.of([indentWithTab]),
    cursorDocField,
    keymap.of([
      { key: 'Mod-k Mod-i', run: showDocumentationAtCursor },
      { key: 'Escape', run: closeCursorDoc },
    ]),
    lspSlot.of(lspExtension(lsp)),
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
  if (onRun) runCommands.set(view, onRun);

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
    setVim(on) {
      view.dispatch({ effects: vimSlot.reconfigure(vimExtension(on)) });
    },
    setLanguageServer(server) {
      view.dispatch({ effects: lspSlot.reconfigure(lspExtension(server)) });
    },
    requestMeasure() {
      view.requestMeasure();
    },
    destroy() {
      view.destroy();
    },
  };
}
