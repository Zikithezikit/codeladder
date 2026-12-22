// The exercise page, in three steps (spec: "The page"): Learn, the lesson
// alone; Example, the demo beside the terminal; Exercise, the rest of the
// lesson beside the editor, results and the terminal, and "Work locally".
// One terminal panel and one file sync per visit: the panel moves between
// Example and Exercise, and a step change (#/ex/<slug>/<step>) keeps the
// editor, the panel and the sync.
import { createEditor } from '../editor.js';
import { getEditorSettings, onEditorSettings, setEditorSettings } from '../editor-settings.js';
import { fileUri, languageServer, unsupportedReason } from '../lsp/client.js';
import { runExercise } from '../runner/run.js';
import { loadExercise, loadIndex, nextExercise } from './data.js';
import { announce, h, icon } from './dom.js';
import { runLint } from './feedback.js';
import { VM_UNAVAILABLE_TEXT, downloadUrl, localCommand, summaryText } from './format.js';
import { difficultyLabel } from './lessons.js';
import { renderResults } from './results.js';
import { createShellPanel } from './shell.js';
import { HEADER_NOTE, leaveQuestion, runButtonState } from './shell-text.js';
import { STEPS, isStep, rememberStep } from './steps.js';
import { createFileSync, folderPreparer } from './sync.js';
import { transcriptFor } from './transcript.js';
import { vmChip } from './vm.js';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const RUN_SHORTCUT = isMac ? '⌘ Enter' : 'Ctrl+Enter';
const UNDO_KEY = isMac ? '⌘Z' : 'Ctrl+Z';
const STEP_LABELS = { learn: 'Learn', example: 'Example', exercise: 'Exercise' };
const MAKE_TEST_NOTE = 'Typing make test in the terminal runs the same tests; only Run tests records your progress.';

function difficultyBadge(level) {
  const n = Math.min(3, Math.max(1, Number(level) || 1));
  const label = difficultyLabel(n);
  return h(
    'span',
    { class: 'difficulty', title: `Difficulty: ${label}` },
    h('span', { class: 'difficulty-dots', 'aria-hidden': 'true' },
      [1, 2, 3].map((i) => h('span', { class: ['dot', i <= n && 'on'] }))),
    h('span', { class: 'difficulty-text' }, label),
  );
}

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
    h('div', { class: 'command-row' }, h('pre', { class: 'command-box kernel' }, code), copy),
    h('p', { class: 'small' },
      h('a', { href: downloadUrl(slug), download: `${slug}.tar.gz` }, icon('download'), ` Download ${slug}.tar.gz`),
      ' · ', h('a', { href: '#/local' }, 'How working locally works'), ' ', message));
}

/**
 * Render the exercise page at `step`. Returns null when the exercise is not
 * found, else {slug, showStep(step), leaveQuestion(), dispose()}:
 * leaveQuestion() is the question to ask before leaving the exercise, or null.
 */
export async function renderExercise(root, slug, ctx, step = 'learn') {
  const { progress } = ctx;
  let index;
  let ex;
  try {
    [index, ex] = await Promise.all([loadIndex(), loadExercise(slug)]);
  } catch (err) {
    console.error(err);
    ex = undefined;
  }
  if (!ex) {
    renderNotFound(root, slug, ex === undefined);
    return null;
  }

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

  // ---- the lesson, split into its steps at build time ----
  const lesson = document.createElement('div');
  lesson.innerHTML = ex.readmeHtml; // rendered at build time from the repo's README.md
  const part = (name) => [...(lesson.querySelector(`section[data-step="${name}"]`)?.childNodes ?? [])];
  const hook = h('div', { class: 'prose ex-hook' }, part('head'));
  hook.querySelector('h1')?.remove(); // the page shows its own title
  const pageHeader = h('header', { class: 'ex-header' },
    h('nav', { class: 'breadcrumb', 'aria-label': 'Breadcrumb' },
      h('a', { href: '#/' }, 'Lessons'), h('span', { 'aria-hidden': 'true' }, ' / '),
      h('span', null, unit?.title ?? '')),
    h('h1', { id: 'ex-title', class: 'ex-title' }, ex.title),
    h('div', { class: 'ex-tags' },
      difficultyBadge(ex.difficulty),
      ...(ex.syscalls ?? []).map((s) => h('code', { class: 'chip chip-code' }, s)),
      ...(ex.concepts ?? []).filter((c) => !/\(\)$/.test(c)).map((c) => h('span', { class: 'chip' }, c))),
    hook);

  const stepHref = (name) => `#/ex/${slug}/${name}`;
  const stepLinks = new Map(STEPS.map((name, i) => [name, h('a', { class: 'step-link', href: stepHref(name) },
    h('span', { class: 'step-number', 'aria-hidden': 'true' }, String(i + 1)), STEP_LABELS[name])]));
  const stepBar = h('nav', { class: 'step-bar', 'aria-label': 'Steps' },
    h('ol', null, STEPS.map((name) => h('li', null, stepLinks.get(name)))));
  const nextStepLink = (name) => h('p', { class: 'step-next' },
    h('a', { class: 'button button-primary', href: stepHref(name) },
      `Next: ${STEP_LABELS[name]}`, h('span', { 'aria-hidden': 'true' }, ' →')));
  const stepViews = new Map(STEPS.map((name) => [name, h('div', { class: 'ex-step', dataset: { step: name } },
    h('div', { class: 'prose ex-body' }, part(name)))]));
  stepViews.get('learn').append(nextStepLink('example'));
  stepViews.get('example').append(nextStepLink('exercise'));
  stepViews.get('exercise').append(workLocallyBox(slug));
  const lessonColumn = h('section', { class: 'ex-lesson', 'aria-label': 'Lesson' }, [...stepViews.values()]);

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
  const shell = createShellPanel(ctx.vm, {
    dir: slug,
    prepare: folderPreparer({
      getVm: () => ctx.vm.vm(),
      ex,
      getText: () => mainEditor.getValue(),
      // The sync then knows the guest has the editor's text.
      track: (text, start) => sync.track(text, start),
      // A revisit's wait for the watch's report starts when clmux runs it.
      watching: (handled) => sync.watching(handled),
      isDisposed: () => disposed,
      printNote: (text) => shell.printNote(text),
    }),
  });
  const nextSlot = h('span', { class: 'next-slot' });
  const toolbar = h('div', { class: 'toolbar' }, runButton, resetButton, chip.el, nextSlot);
  const makeTestNote = h('p', { class: 'muted small make-test-note' }, MAKE_TEST_NOTE);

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

  // The terminal panel sits in one of these, depending on the step.
  const exampleSide = h('div', { class: 'ex-side' });
  const exerciseShellSlot = h('div', { class: 'ex-shell-slot' });
  const workspace = h('section', { class: 'ex-workspace', 'aria-label': 'Editor and results' },
    tabList, editorArea, settingsBar, toolbar, makeTestNote, results, exerciseShellSlot, keyboardNote);

  const layout = h('div', { class: 'ex-layout' }, lessonColumn, exampleSide, workspace);
  root.replaceChildren(h('article', { class: 'ex-page', 'aria-labelledby': 'ex-title' }, pageHeader, stepBar, layout));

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
    note: (text) => shell.printNote(text),
    announce,
    undoKey: UNDO_KEY,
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
    // Nothing is printed while a program (vi) holds the terminal.
    shell.printTranscript(transcriptFor(result, ex));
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

  // ---- click-to-run: a Run button on every `$ ` line of Example and
  // Exercise; before the shell runs, the panel queues the command ----
  const runCommandButtons = [];
  for (const name of ['example', 'exercise']) {
    for (const command of stepViews.get(name).querySelectorAll('.console-command[data-command]')) {
      const cmd = command.dataset.command;
      const button = h('button', {
        type: 'button',
        class: 'console-run',
        'aria-label': `Run in the terminal: ${cmd}`,
        onclick: () => shell.typeCommand(cmd),
      }, icon('play'), 'Run');
      command.after(button);
      runCommandButtons.push(button);
    }
  }
  // A foreground program such as vi would take the click's keystrokes as input.
  const renderRunButtons = () => {
    const { disabled, title } = runButtonState({ vmStatus: ctx.vm.state().status, ...shell.foreground() });
    for (const button of runCommandButtons) {
      button.disabled = disabled;
      button.title = title;
    }
  };
  // The panel hears these first, so shell.foreground() is up to date here.
  const unsubscribeRunButtons = [ctx.vm.subscribe(renderRunButtons),
    ...['foreground', 'shellExit', 'rebooted'].map((event) => ctx.vm.on(event, renderRunButtons))];
  renderRunButtons();

  // Linux boots and the folder is written while the learner reads Learn.
  shell.open();

  // ---- steps ----
  // Each step is an address of its own, so a step change starts the new
  // step's lesson at its top, as the window does: the lesson column, which
  // scrolls on its own beside the editor, would otherwise keep the offset
  // it had when the learner left Exercise. Showing the step already shown
  // (the same address again) keeps the learner's place.
  let shownStep = null;
  function showStep(next, { focus = true } = {}) {
    step = isStep(next) ? next : 'learn';
    rememberStep(slug, step);
    document.title = `${ex.title} (${STEP_LABELS[step]}) · CodeLadder`;
    layout.dataset.step = step;
    for (const [name, view] of stepViews) view.hidden = name !== step;
    for (const [name, link] of stepLinks) {
      if (name === step) link.setAttribute('aria-current', 'step');
      else link.removeAttribute('aria-current');
    }
    exampleSide.hidden = step !== 'example';
    workspace.hidden = step !== 'exercise';
    if (step !== shownStep) lessonColumn.scrollTop = 0;
    shownStep = step;
    // One panel, one shell session: it moves with the learner.
    if (step === 'example' && shell.el.parentNode !== exampleSide) exampleSide.append(shell.el);
    if (step === 'exercise' && shell.el.parentNode !== exerciseShellSlot) exerciseShellSlot.append(shell.el);
    if (step === 'exercise') {
      // The editors were measured while hidden.
      const shown = [...tabButtons].find(([, b]) => b.getAttribute('aria-selected') === 'true')?.[0];
      editors.get(shown ?? solution)?.requestMeasure();
    }
    shell.fit();
    if (!focus) return;
    // Keyboard and screen reader users land on the new step's first heading.
    const view = stepViews.get(step);
    const target = view.querySelector('h2') ?? view;
    target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  showStep(step, { focus: false });

  const onKey = (event) => {
    if (step !== 'exercise') return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.defaultPrevented) {
      event.preventDefault();
      runTests();
    }
  };
  document.addEventListener('keydown', onKey);

  const dispose = () => {
    disposed = true;
    clearTimeout(lintTimer);
    document.removeEventListener('keydown', onKey);
    for (const off of unsubscribeRunButtons) off();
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

  return {
    slug,
    showStep,
    leaveQuestion: () => leaveQuestion(shell.foreground()),
    dispose,
  };
}

function renderNotFound(root, slug, loadFailed) {
  document.title = 'Not found · CodeLadder';
  root.replaceChildren(h('section', { class: 'page narrow' },
    h('h1', null, loadFailed ? 'This lesson could not be loaded' : 'Lesson not found'),
    loadFailed
      ? h('p', null, 'Check your connection and reload the page.')
      : h('p', null, 'There is no lesson called ', h('code', null, slug), '. Maybe the link is old?'),
    h('p', null, h('a', { class: 'button', href: '#/' }, 'See all lessons'))));
}
