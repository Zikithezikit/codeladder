// The exercise page: instructions beside the editor, the Linux VM status,
// results, the terminal, and the "Work locally" box.
import { createEditor } from '../editor.js';
import { getEditorSettings, onEditorSettings, setEditorSettings } from '../editor-settings.js';
import { fileUri, languageServer, unsupportedReason } from '../lsp/client.js';
import { runExercise } from '../runner/run.js';
import { loadExercise, loadIndex, nextExercise } from './data.js';
import { announce, h, icon } from './dom.js';
import { runLint } from './feedback.js';
import { VM_UNAVAILABLE_TEXT, downloadUrl, localCommand, summaryText } from './format.js';
import { difficultyBadge } from './home.js';
import { renderResults } from './results.js';
import { createShellPanel } from './shell.js';
import { HEADER_NOTE, RESTARTED_NOTE } from './shell-text.js';
import { createFileSync, ensureFolder } from './sync.js';
import { vmChip } from './vm.js';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const RUN_SHORTCUT = isMac ? '⌘ Enter' : 'Ctrl+Enter';
const FOLDER_FAILED_NOTE = 'The exercise files could not be written into Linux; '
  + 'they are written again when the next shell starts.';

/** The "Work locally" box: copyable one-liner and a direct download link. */
export function workLocallyBox(slug) {
  const command = localCommand(slug);
  const message = h('span', { class: 'copy-message', role: 'status' });
  const code = h('code', { class: 'command', id: `cmd-${slug}` }, command);
  const copy = h('button', {
    type: 'button',
    class: 'button button-small',
    'aria-describedby': `cmd-${slug}`,
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(command);
        message.textContent = 'Copied.';
      } catch {
        // No clipboard access: select the text so Ctrl+C works.
        const range = document.createRange();
        range.selectNodeContents(code);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        message.textContent = 'Press Ctrl+C to copy.';
      }
      setTimeout(() => {
        message.textContent = '';
      }, 4000);
    },
  }, icon('copy'), 'Copy');
  return h('section', { class: 'work-locally', 'aria-labelledby': `local-${slug}` },
    h('h2', { id: `local-${slug}` }, 'Work locally'),
    h('p', null, 'Prefer your own editor? Run this in a Linux terminal (or WSL) with ', h('code', null, 'gcc'),
      ' or ', h('code', null, 'clang'), ' and ', h('code', null, 'make'), ' installed:'),
    h('div', { class: 'command-row' }, h('pre', { class: 'command-box' }, code), copy),
    h('p', { class: 'small' },
      h('a', { href: downloadUrl(slug), download: `${slug}.tar.gz` }, icon('download'), ` Download ${slug}.tar.gz`),
      ' · ', h('a', { href: '#/local' }, 'How working locally works'), ' ', message));
}

export async function renderExercise(root, slug, ctx) {
  const { progress } = ctx;
  let index;
  let ex;
  try {
    [index, ex] = await Promise.all([loadIndex(), loadExercise(slug)]);
  } catch (err) {
    console.error(err);
    ex = undefined;
  }
  if (!ex) return renderNotFound(root, slug, ex === undefined);
  document.title = `${ex.title} · CodeLadder`;

  // Boot Linux in the background while the student reads.
  ctx.vm.warmUp();

  const unit = index.units.find((u) => u.id === ex.unit);
  const next = nextExercise(index, slug);
  const { solution, header, test } = ex.files;
  const files = [
    { name: solution, editable: true, text: ex.stub },
    { name: header, editable: false, text: ex.contents[header] },
    { name: test, editable: false, text: ex.contents[test] },
  ];

  // ---- instructions column ----
  const body = h('div', { class: 'prose ex-body' });
  body.innerHTML = ex.readmeHtml; // rendered at build time from the repo's README.md
  body.querySelector('h1')?.remove(); // the page shows its own title
  const description = h('article', { class: 'ex-description', 'aria-labelledby': 'ex-title' },
    h('header', { class: 'ex-header' },
      h('nav', { class: 'breadcrumb', 'aria-label': 'Breadcrumb' },
        h('a', { href: '#/' }, 'Ladder'), h('span', { 'aria-hidden': 'true' }, ' / '),
        h('span', null, unit?.title ?? '')),
      h('h1', { id: 'ex-title', class: 'ex-title' }, ex.title),
      h('div', { class: 'ex-tags' },
        difficultyBadge(ex.difficulty),
        ...(ex.syscalls ?? []).map((s) => h('code', { class: 'chip chip-code' }, s)),
        ...(ex.concepts ?? []).filter((c) => !/\(\)$/.test(c)).map((c) => h('span', { class: 'chip' }, c)))),
    body,
    workLocallyBox(slug));

  // ---- workspace column ----
  const editorHosts = new Map();
  const editors = new Map();
  const tabButtons = new Map();
  const tabList = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Files' });
  const editorArea = h('div', { class: 'editor-area' });
  files.forEach((file, i) => {
    const button = h('button', {
      type: 'button',
      role: 'tab',
      id: `tab-${i}`,
      class: 'tab',
      'aria-controls': `panel-${i}`,
      'aria-selected': i === 0 ? 'true' : 'false',
      tabindex: i === 0 ? '0' : '-1',
      onclick: () => selectTab(file.name),
    }, h('span', { class: 'tab-name' }, file.name), file.editable ? null : h('span', { class: 'tab-note' }, 'read-only'));
    tabButtons.set(file.name, button);
    tabList.append(button);
    const host = h('div', { class: 'editor-host', role: 'tabpanel', id: `panel-${i}`, 'aria-labelledby': `tab-${i}`, hidden: i !== 0 });
    editorHosts.set(file.name, host);
    editorArea.append(host);
  });
  tabList.addEventListener('keydown', (event) => {
    const names = files.map((f) => f.name);
    const current = names.findIndex((n) => tabButtons.get(n) === document.activeElement);
    if (current < 0) return;
    let target = null;
    if (event.key === 'ArrowRight') target = (current + 1) % names.length;
    else if (event.key === 'ArrowLeft') target = (current - 1 + names.length) % names.length;
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = names.length - 1;
    if (target === null) return;
    event.preventDefault();
    selectTab(names[target]);
    tabButtons.get(names[target]).focus();
  });

  const runLabel = h('span', { class: 'run-label' }, 'Run tests');
  const runButton = h('button', {
    type: 'button',
    class: 'button button-primary run-button',
    'aria-keyshortcuts': isMac ? 'Meta+Enter' : 'Control+Enter',
  }, icon('play'), runLabel, h('kbd', { class: 'shortcut' }, RUN_SHORTCUT));
  const resetButton = h('button', { type: 'button', class: 'button button-quiet' }, icon('reset'), 'Reset');
  const chip = vmChip(ctx.vm);
  // The terminal's folder, /home/learner/<slug>: the demos and the exercise's
  // files, written once per boot of Linux. Its solution follows the editor.
  let folderGeneration = 0; // the boot of Linux this page last wrote the folder in
  const shell = createShellPanel(ctx.vm, {
    dir: slug,
    prepare: async () => {
      const machine = ctx.vm.vm();
      if (!machine || disposed) return;
      const { generation } = machine;
      try {
        await ensureFolder({
          vm: machine,
          ex,
          solutionText: mainEditor.getValue(),
          // The sync then knows the guest has the editor's text.
          putFiles: (dir, files) => sync.track(files[solution], machine.putFiles(dir, files)),
        });
        if (folderGeneration && folderGeneration !== generation) shell.printNote(RESTARTED_NOTE);
        folderGeneration = generation;
      } catch (err) {
        // A restart while writing: the panel prepares again.
        if (machine.generation === generation && !disposed) shell.printNote(FOLDER_FAILED_NOTE);
        console.warn(err);
      }
      // Every time: a restart of clmux or Linux forgets the watch.
      machine.watchFile(slug, solution);
    },
  });
  const nextSlot = h('span', { class: 'next-slot' });
  const toolbar = h('div', { class: 'toolbar' }, runButton, resetButton, chip.el, nextSlot);

  const resultsBody = h('div', { class: 'results-body' });
  const results = h('section', { class: 'results', 'aria-labelledby': 'results-title', 'aria-busy': 'false' },
    h('h2', { id: 'results-title', class: 'results-title' }, 'Results'),
    resultsBody);
  const keyboardNote = h('p', { class: 'muted small editor-note' });
  const renderKeyboardNote = (settings) => {
    const k = (text) => h('kbd', null, text);
    const assist = settings.assist && server;
    const parts = settings.vim
      ? ['Vim keys are on: ', k(':w'), ' runs the tests. To move focus out of the editor, press ',
        k(isMac ? 'Shift+Alt+M' : 'Ctrl+M'), ' and then ', k('Tab'), '. ']
      : ['In the editor, ', k('Tab'), ' indents. To move focus out of the editor, press ', k('Esc'),
        ' and then ', k('Tab'), '. '];
    parts.push(k(RUN_SHORTCUT), ' runs the tests.');
    if (assist) {
      parts.push(' ', k('Ctrl+Space'), ' suggests completions, ', k('F12'), ' goes to a definition, ',
        k('F2'), ' renames and ', k('Shift+Alt+F'), ' formats.');
      if (settings.vim) {
        parts.push(' In normal mode, ', k('gd'), ' and ', k('gD'), ' go to a definition or declaration, ',
          k('gr'), ' lists references and ', k('K'), ' shows the documentation under the cursor.');
      }
    }
    keyboardNote.replaceChildren(...parts);
  };

  // ---- editor settings: vim keys and the C language server ----
  const vimBox = h('input', { type: 'checkbox', id: 'opt-vim' });
  const assistBox = h('input', { type: 'checkbox', id: 'opt-assist' });
  const assistStatus = h('span', { class: 'assist-status muted', role: 'status' });
  const settingsBar = h('div', { class: 'editor-settings small' },
    h('label', { for: 'opt-vim' }, vimBox, ' Vim keys'),
    h('label', { for: 'opt-assist', title: 'clangd, the C language server, running in your browser' },
      assistBox, ' C assistant (completions, docs, live errors)'),
    assistStatus);
  vimBox.addEventListener('change', () => setEditorSettings({ vim: vimBox.checked }));
  assistBox.addEventListener('change', () => setEditorSettings({ assist: assistBox.checked }));

  const workspace = h('section', { class: 'ex-workspace', 'aria-label': 'Editor and results' },
    tabList, editorArea, settingsBar, toolbar, results, shell.el, keyboardNote);

  root.replaceChildren(h('div', { class: 'ex-layout' }, description, workspace));

  // ---- editors ----
  let settings = getEditorSettings();
  let server = null;
  let unsubscribeServer = () => {};
  const describeServer = (status) => {
    if (status.state === 'loading') {
      const mb = (n) => (n / 1e6).toFixed(1);
      return status.total
        ? `C assistant: downloading clangd (${mb(status.loaded)} of ${mb(status.total)} MB, once)...`
        : 'C assistant: downloading clangd (once)...';
    }
    if (status.state === 'starting') return 'C assistant: starting...';
    if (status.state === 'ready') return 'C assistant: ready.';
    return `C assistant unavailable: ${status.message || 'clangd stopped'}.`;
  };
  const connectServer = () => {
    unsubscribeServer();
    unsubscribeServer = () => {};
    server = settings.assist ? languageServer() : null;
    if (!settings.assist) {
      assistStatus.textContent = '';
    } else if (!server) {
      assistStatus.textContent = `C assistant unavailable: ${unsupportedReason()}.`;
    } else {
      const files = {};
      for (const [name, text] of Object.entries(ex.contents)) files[`/work/${slug}/${name}`] = text;
      files[`/work/${slug}/${solution}`] = ex.stub;
      server.writeFiles(files);
      const show = (status) => {
        assistStatus.textContent = describeServer(status);
      };
      show(server.status());
      unsubscribeServer = server.subscribe(show);
    }
    return server;
  };
  connectServer();
  // The test file stays out of clangd: it defines _GNU_SOURCE and includes
  // ladder.h, and clangd would offer the harness's functions (and GNU-only
  // names the guest does not declare for the solution) as completions.
  const lspFor = (name) => (server && name !== test ? { client: server.client, uri: fileUri(slug, name) } : null);

  const saved = progress.getCode(slug);
  for (const file of files) {
    const doc = file.editable && typeof saved === 'string' ? saved : file.text ?? '';
    editors.set(file.name, createEditor(editorHosts.get(file.name), {
      doc,
      readOnly: !file.editable,
      label: `${file.name}${file.editable ? '' : ' (read-only)'}`,
      onRun: () => runTests(),
      onChange: file.editable ? (text) => onEdit(text) : undefined,
      vim: settings.vim,
      lsp: lspFor(file.name),
    }));
  }
  const mainEditor = editors.get(solution);

  // ---- the solution in the terminal's folder ----
  let warnedGuestChange = false;
  const machine = ctx.vm.vm();
  const sync = machine && createFileSync({
    vm: machine,
    on: ctx.vm.on,
    dir: slug,
    name: solution,
    getText: () => mainEditor.getValue(),
    setText: (text) => mainEditor.setValue(text), // onEdit saves it
    notify: (text) => {
      shell.printNote(text);
      announce(text);
    },
    onGuestChange: () => {
      ctx.vm.markUsed();
      if (warnedGuestChange) return;
      warnedGuestChange = true;
      shell.printNote(HEADER_NOTE);
    },
  });

  let unsubscribeDisplay = () => {};
  const listenForJumps = () => {
    unsubscribeDisplay();
    unsubscribeDisplay = server
      ? server.onDisplayFile((uri) => {
        const name = files.find((f) => fileUri(slug, f.name) === uri)?.name;
        if (!name) return;
        selectTab(name);
        editors.get(name)?.focus();
      })
      : () => {};
  };
  listenForJumps();

  const applySettings = (next) => {
    const prev = settings;
    settings = next;
    vimBox.checked = next.vim;
    assistBox.checked = next.assist;
    if (prev.vim !== next.vim) for (const ed of editors.values()) ed.setVim(next.vim);
    if (prev.assist !== next.assist) {
      connectServer();
      for (const [name, ed] of editors) ed.setLanguageServer(lspFor(name));
      listenForJumps();
    }
    renderKeyboardNote(next);
  };
  applySettings(settings);
  const unsubscribeSettings = onEditorSettings(applySettings);

  function selectTab(name) {
    for (const [n, button] of tabButtons) {
      const on = n === name;
      button.setAttribute('aria-selected', on ? 'true' : 'false');
      button.tabIndex = on ? 0 : -1;
      editorHosts.get(n).hidden = !on;
    }
    editors.get(name)?.requestMeasure();
  }

  function jumpTo(file, line, column) {
    const name = String(file).split('/').pop();
    if (!editors.has(name)) return;
    selectTab(name);
    editors.get(name).jumpToLine(line, column);
  }

  const jumpableFiles = new Set(files.map((f) => f.name));
  const nextLink = () => (next
    ? h('a', { class: 'button button-next', href: `#/ex/${next.slug}` }, 'Next: ', next.title, h('span', { 'aria-hidden': 'true' }, ' →'))
    : h('a', { class: 'button button-next', href: '#/' }, 'You finished the whole ladder! Back to the start'));
  let lastResult = null;
  const showResults = (result, findings) => {
    lastResult = result;
    resultsBody.replaceChildren(...renderResults(result, findings, {
      exercise: ex,
      testFile: test,
      jumpableFiles,
      onJump: jumpTo,
      timeoutSeconds: result?.timeLimitSeconds ?? ex.timeout_seconds,
      nextLink: nextLink(),
    }));
  };

  const markLint = (findings, diagnostics = []) => {
    mainEditor.setDiagnostics([
      ...diagnostics,
      ...findings.map((f) => ({ line: f.line, severity: f.severity === 'warning' ? 'warning' : 'info', message: f.title })),
    ]);
  };

  let lintTimer = null;
  function onEdit(text) {
    progress.saveCode(slug, text);
    sync?.edited();
    clearTimeout(lintTimer);
    lintTimer = setTimeout(() => {
      if (disposed || running) return;
      const findings = runLint(mainEditor.getValue());
      showResults(lastResult, findings);
    }, 800);
  }

  const initialFindings = runLint(mainEditor.getValue());
  showResults(null, initialFindings);
  markLint(initialFindings);

  const updateNextSlot = () => {
    // The results panel shows its own link right after a passing run.
    const show = progress.status(slug) === 'passed' && lastResult?.status !== 'passed';
    nextSlot.replaceChildren(show ? nextLink() : '');
  };
  updateNextSlot();

  // ---- running ----
  let disposed = false;
  let running = false;
  // Another tab may record a pass for this exercise.
  const unsubscribeProgress = progress.subscribe((changed) => {
    if (!running && (changed === null || changed === slug)) updateNextSlot();
  });
  async function runTests() {
    if (running || disposed) return;
    running = true;
    clearTimeout(lintTimer);
    runButton.disabled = true;
    runLabel.textContent = 'Running...';
    results.setAttribute('aria-busy', 'true');
    const source = mainEditor.getValue();
    progress.saveCode(slug, source);
    progress.flush();
    const findings = runLint(source);
    const vmState = ctx.vm.state().status;
    resultsBody.replaceChildren(h('p', { class: 'muted running-note' },
      h('span', { class: 'spinner', 'aria-hidden': 'true' }),
      vmState === 'ready' || vmState === 'busy'
        ? 'Compiling and running the tests in Linux...'
        : 'Waiting for Linux to boot, then compiling and running the tests...'));
    announce('Running the tests.');
    let result;
    const failed = (status, error) => ({
      status,
      error,
      compile: { ok: false, output: '', diagnostics: [] },
      tests: [],
      summary: { passed: 0, failed: 0, total: ex.tests.length },
    });
    try {
      const vm = ctx.vm.vm();
      result = vm ? await runExercise(vm, ex, source) : failed('crashed', VM_UNAVAILABLE_TEXT);
    } catch (err) {
      result = failed('internal-error', err?.message ?? String(err));
    }
    running = false;
    if (disposed) return;
    if (result.status !== 'internal-error' && result.status !== 'crashed') {
      progress.recordRun(slug, result.status === 'passed');
    }
    showResults(result, findings);
    const diagnostics = (result.compile?.diagnostics ?? [])
      .filter((d) => String(d.file ?? '').split('/').pop() === solution)
      .map((d) => ({ line: d.line, severity: d.severity, message: d.message }));
    markLint(findings, diagnostics);
    updateNextSlot();
    runButton.disabled = false;
    runLabel.textContent = 'Run tests';
    results.setAttribute('aria-busy', 'false');
    // The same sentence the results panel starts with.
    announce(summaryText(result, { timeoutSeconds: result?.timeLimitSeconds ?? ex.timeout_seconds }).text);
  }

  runButton.addEventListener('click', runTests);
  resetButton.addEventListener('click', () => {
    if (!window.confirm(`Reset ${solution} to the starting code? Your changes to this file will be lost.`)) return;
    mainEditor.setValue(ex.stub);
    progress.clearCode(slug);
    sync?.reset(ex.stub);
    const findings = runLint(ex.stub);
    showResults(null, findings);
    markLint(findings);
    updateNextSlot();
    selectTab(solution);
    mainEditor.focus();
  });

  shell.open();

  const onKey = (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.defaultPrevented) {
      event.preventDefault();
      runTests();
    }
  };
  document.addEventListener('keydown', onKey);

  return () => {
    disposed = true;
    clearTimeout(lintTimer);
    document.removeEventListener('keydown', onKey);
    unsubscribeProgress();
    unsubscribeSettings();
    unsubscribeServer();
    unsubscribeDisplay();
    chip.dispose();
    sync?.dispose();
    shell.dispose();
    progress.flush();
    for (const ed of editors.values()) ed.destroy();
  };
}

function renderNotFound(root, slug, loadFailed) {
  document.title = 'Not found · CodeLadder';
  root.replaceChildren(h('section', { class: 'page narrow' },
    h('h1', null, loadFailed ? 'This exercise could not be loaded' : 'Exercise not found'),
    loadFailed
      ? h('p', null, 'Check your connection and reload the page.')
      : h('p', null, 'There is no exercise called ', h('code', null, slug), '. Maybe the link is old?'),
    h('p', null, h('a', { class: 'button', href: '#/' }, 'Back to the ladder'))));
}
