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
import { loadExercise, loadIndex, nextExercise, orderedExercises } from './data.js';
import { announce, h, icon, isMac } from './dom.js';
import {
  assistStatus, headingId, lessonName, metaLine, nextLesson, startOffScreen,
  scrollToRead, tocEntries,
} from './exercise-text.js';
import { runLint } from './feedback.js';
import { VM_UNAVAILABLE_TEXT, downloadUrl, localCommand, spokenOutcome } from './format.js';
import { outcomeLine, renderResults } from './results.js';
import { createRunButtons } from './run-buttons.js';
import { createShellPanel } from './shell.js';
import { HEADER_NOTE, isManCommand, leaveQuestion } from './shell-text.js';
import { createSplitter } from './splitter.js';
import { STEPS, isStep } from './steps.js';
import { createFileSync, folderPreparer } from './sync.js';
import { transcriptFor } from './transcript.js';
import { vmChip } from './vm.js';

const RUN_SHORTCUT = isMac ? '⌘ Enter' : 'Ctrl+Enter';
const UNDO_KEY = isMac ? '⌘Z' : 'Ctrl+Z';
const STEP_LABELS = { learn: 'Learn', example: 'Example', exercise: 'Exercise' };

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
        // No clipboard access: select the text, ready to copy.
        const range = document.createRange();
        range.selectNodeContents(code);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        message.textContent = `Press ${isMac ? '⌘C' : 'Ctrl+C'} to copy.`;
      }
      setTimeout(() => {
        message.textContent = '';
      }, 4000);
    },
  }, icon('copy'), 'Copy');
  return h('section', { class: 'work-locally', 'aria-labelledby': `local-${slug}` },
    h('h2', { id: `local-${slug}` }, 'Work locally'),
    h('p', null, "Rather use your own editor? If you're on Linux (or WSL) and have ", h('code', null, 'gcc'),
      ' or ', h('code', null, 'clang'), ' and ', h('code', null, 'make'), ', run this in a terminal:'),
    h('div', { class: 'command-row' }, h('pre', { class: 'command-box kernel' }, code), copy),
    h('p', { class: 'small' },
      h('a', { href: downloadUrl(slug), download: `${slug}.tar.gz` }, icon('download'), ` Download ${slug}.tar.gz`),
      ' · ', h('a', { href: '#/local' }, 'How working locally works'), ' ', message));
}

/**
 * Render the exercise page at `step`. Returns null when the exercise is not
 * found, else {name, slug, showStep(step), leaveQuestion(), dispose()}:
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
  if (!root.isConnected) return null; // the reader went on to another page
  if (!ex) {
    renderNotFound(root, slug, ex === undefined);
    return null;
  }

  // Boot Linux in the background while the student reads.
  ctx.vm.warmUp();

  const unit = index.units.find((u) => u.id === ex.unit);
  const lessons = orderedExercises(index);
  const next = nextExercise(index, slug);
  const headerSlot = document.getElementById('header-slot');
  const { solution, header, test } = ex.files;
  const files = [
    { name: solution, editable: true, text: ex.stub },
    { name: header, editable: false, text: ex.contents[header] },
    { name: test, editable: false, text: ex.contents[test] },
  ];

  // ---- the lesson, split into its steps at build time ----
  const lesson = document.createElement('div');
  lesson.innerHTML = ex.readmeHtml; // rendered at build time from the repo's README.md
  // What Linux offers or says stands on its side: the calls, and the
  // console sessions (src/styles/lesson.css places them).
  for (const block of lesson.querySelectorAll('figure.call-diagram, pre.console-block')) block.classList.add('kernel');
  const part = (name) => [...(lesson.querySelector(`section[data-step="${name}"]`)?.childNodes ?? [])];
  const hook = h('div', { class: 'prose ex-hook' }, part('head'));
  hook.querySelector('h1')?.remove(); // the page shows its own title
  const intro = h('header', { class: 'ex-intro' },
    h('h1', { id: 'ex-title', class: 'ex-title' }, ex.title),
    hook,
    h('p', { class: 'ex-meta' }, metaLine(ex.difficulty, unit?.title)));

  const stepHref = (name) => `#/ex/${slug}/${name}`;
  const nextStepLink = (name, text) => h('p', { class: 'step-next' },
    h('a', { class: 'button button-primary', href: stepHref(name) }, text));
  const stepViews = new Map(STEPS.map((name) => [name, h('div', { class: 'ex-step', dataset: { step: name } },
    h('div', { class: 'prose ex-body' }, part(name)))]));
  // Section ids for "On this page" and in-page links; the step comes first,
  // so a heading shared by two steps keeps two ids.
  const ids = new Set();
  for (const [name, view] of stepViews) {
    for (const heading of view.querySelectorAll('h2')) heading.id = headingId(name, heading.textContent, ids);
  }
  const toc = tocEntries([...stepViews.get('learn').querySelectorAll('h2')]
    .map((heading) => ({ id: heading.id, text: heading.textContent })));
  const tocNav = h('nav', { class: 'ex-toc kernel', 'aria-labelledby': 'toc-title', hidden: !toc.length },
    h('h2', { id: 'toc-title', class: 'toc-title' }, 'On this page'),
    // The address is the lesson's, for a new tab; a click goes to the section (src/main.js).
    h('ol', null, toc.map((entry) => h('li', null,
      h('a', { href: stepHref('learn'), dataset: { section: entry.href } }, entry.text)))));
  stepViews.get('learn').append(nextStepLink('example', 'See the example'));
  stepViews.get('example').append(nextStepLink('exercise', 'Start the exercise'));

  // Stacked, the editor and the terminal are screens below the text that
  // sends the learner there: a button after the task, and after the demo's
  // first commands, goes there (src/styles/exercise.css hides it elsewhere).
  const scrollToStart = (el) => {
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
  };
  const showTerminal = () => {
    if (startOffScreen(shell.el.getBoundingClientRect(), window.innerHeight)) scrollToStart(shell.el);
  };
  const jump = (text, onclick) => h('p', { class: 'step-jump' }, h('button', { type: 'button', class: 'button', onclick }, text));
  const task = stepViews.get('exercise').querySelectorAll('h2');
  task[1]?.before(jump('Go to the editor', () => {
    editors.get(selectedTab())?.focus();
    scrollToStart(workspace);
  }));
  stepViews.get('example').querySelector('.console-block')?.after(jump('Go to the terminal', () => {
    shell.focus();
    scrollToStart(exampleSide);
  }));

  // ---- the header: the lesson's name, its steps, the way back ----
  const stepLinks = new Map(STEPS.map((name) => [name, h('a', { class: 'step-link', href: stepHref(name) }, STEP_LABELS[name])]));
  const headerParts = [
    h('span', { class: 'ex-name' }, lessonName(lessons, slug, ex.title)),
    h('nav', { class: 'step-bar', 'aria-label': 'Steps' },
      h('ol', null, STEPS.map((name) => h('li', null, stepLinks.get(name))))),
    h('a', { class: 'all-lessons', href: '#/' }, 'All lessons'),
  ];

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
    }, h('span', { class: 'tab-name' }, file.name),
    // The space keeps the two words apart in the tab's name.
    file.editable ? null : [' ', h('span', { class: 'tab-note' }, 'read-only')]);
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
  // Where the tab row is narrow only the icon shows.
  const resetName = `Reset ${solution} to the starting code`;
  const resetButton = h('button', {
    type: 'button',
    class: 'button button-quiet button-small',
    title: resetName,
    'aria-label': resetName,
  }, icon('undo'), h('span', { class: 'reset-label' }, 'Reset'));
  const chip = vmChip(ctx.vm);
  // The terminal's folder, /home/learner/<slug>: the demos and the exercise's
  // files, written once per boot of Linux. Its solution follows the editor.
  // With the page in two sides, Example's terminal has up to a tenth fewer
  // columns than Exercise's: a run's lines must fit both.
  const twoSides = window.matchMedia('(min-width: 1100px)');
  const shell = createShellPanel(ctx.vm, {
    dir: slug,
    lineWidth: (cols) => (twoSides.matches ? Math.floor(cols * 0.9) : cols - 1),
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
  const nextSlot = h('div', { class: 'next-slot' });

  const resultsBody = h('div', { class: 'results-body' });
  // After a run the outcome heads the results, in their title's place.
  const resultsTitle = h('h2', { id: 'results-title', class: 'results-title' }, 'Results');
  const outcome = h('div', { class: 'results-outcome' });
  const showOutcome = (line) => {
    outcome.replaceChildren(...(line ? [line] : []));
    resultsTitle.classList.toggle('visually-hidden', Boolean(line));
  };
  const results = h('section', { class: 'results', 'aria-labelledby': 'results-title', 'aria-busy': 'false' },
    h('div', { class: 'results-head' },
      resultsTitle,
      outcome,
      chip.el),
    nextSlot,
    resultsBody);
  const keyboardNote = h('p', { class: 'editor-note', id: `keys-${slug}` });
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
  // The editor's keys, what make test does not do, and what the terminal's
  // files survive: closed by default, beside the task it supports.
  const keyboardHelp = h('details', { class: 'keyboard-help' },
    h('summary', null, 'Keyboard and terminal'),
    keyboardNote,
    h('p', null, 'You can also type ', h('code', null, 'make test'), ' in the terminal. It runs the same tests, but only Run tests records your progress.'),
    h('p', null, HEADER_NOTE));
  // Every lesson ends with its man pages (they become buttons, below).
  stepViews.get('exercise').append(
    h('p', { class: 'muted small' }, 'Click a page to read it in the terminal. If ', h('code', null, 'vi'),
      ' or another program is running there, quit it first. ', h('kbd', null, 'Space'), ' scrolls down, ',
      h('kbd', null, 'b'), ' back up, and ', h('kbd', null, 'q'), ' closes the page. All of them are at ',
      h('a', { href: 'https://man7.org/linux/man-pages/', rel: 'noopener noreferrer', target: '_blank' }, 'man7.org'), ' too.'),
    workLocallyBox(slug), keyboardHelp);
  const lessonColumn = h('section', { class: 'ex-lesson', 'aria-label': 'Lesson' }, intro, tocNav, [...stepViews.values()]);

  // ---- editor settings: vim keys and the C language server ----
  const vimBox = h('input', { type: 'checkbox', id: 'opt-vim' });
  const assistBox = h('input', { type: 'checkbox', id: 'opt-assist' });
  // A few words that keep their width while clangd downloads; the full text
  // is the tooltip, and the live region says each step once.
  const assistShort = h('span', { class: 'assist-short', 'aria-hidden': 'true' });
  const assistSpoken = h('span', { class: 'visually-hidden', role: 'status' });
  const assistState = h('span', { class: 'assist-status' }, assistShort, assistSpoken);
  const showAssist = (status) => {
    const text = assistStatus(status);
    assistShort.textContent = text.short;
    assistState.hidden = !text.short;
    if (text.full) assistState.title = text.full;
    else assistState.removeAttribute('title');
    if (assistSpoken.textContent !== text.spoken) assistSpoken.textContent = text.spoken;
  };
  const settingsBar = h('div', { class: 'editor-settings' },
    h('label', { for: 'opt-vim' }, vimBox, 'Vim keys'),
    h('label', { for: 'opt-assist', title: 'Completions, documentation and live errors from clangd, the C language server, running in your browser' },
      assistBox, 'C assistant'),
    assistState,
    resetButton);
  vimBox.addEventListener('change', () => setEditorSettings({ vim: vimBox.checked }));
  assistBox.addEventListener('change', () => setEditorSettings({ assist: assistBox.checked }));

  // The terminal panel sits in one of these, depending on the step.
  const exampleSide = h('div', { class: 'ex-side kernel' });
  const exerciseShellSlot = h('div', { class: 'ex-shell-slot kernel' });
  // Run tests sits on the boundary between your code and what Linux says;
  // in the workbench the boundary can be moved.
  const linuxSide = h('div', { class: 'ex-linux kernel', id: 'ex-linux' }, results, exerciseShellSlot);
  const workspace = h('section', { class: 'ex-workspace', 'aria-label': 'Editor and results' });
  const splitter = createSplitter({ workspace, editor: editorArea, linux: linuxSide });
  const runRow = h('div', { class: 'ex-run' },
    splitter.line,
    h('div', { class: 'run-bar' }, runButton, splitter.toggle));
  workspace.append(h('div', { class: 'ex-tabbar' }, tabList, settingsBar), editorArea, runRow, linuxSide);

  const layout = h('div', { class: 'ex-layout' }, lessonColumn, exampleSide, workspace);
  const page = h('article', { class: 'ex-page', 'aria-labelledby': 'ex-title' }, layout);
  root.replaceChildren(page);
  headerSlot?.replaceChildren(...headerParts);

  // ---- editors ----
  let settings = getEditorSettings();
  let server = null;
  let unsubscribeServer = () => {};
  const connectServer = () => {
    unsubscribeServer();
    unsubscribeServer = () => {};
    server = settings.assist ? languageServer() : null;
    if (!settings.assist) {
      showAssist(null);
    } else if (!server) {
      showAssist({ state: 'unsupported', message: unsupportedReason() });
    } else {
      const files = {};
      for (const [name, text] of Object.entries(ex.contents)) files[`/work/${slug}/${name}`] = text;
      files[`/work/${slug}/${solution}`] = ex.stub;
      server.writeFiles(files);
      showAssist(server.status());
      unsubscribeServer = server.subscribe(showAssist);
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
      describedBy: keyboardNote.id,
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

  function selectedTab() {
    return [...tabButtons].find(([, b]) => b.getAttribute('aria-selected') === 'true')?.[0] ?? solution;
  }

  function jumpTo(file, line, column) {
    const name = String(file).split('/').pop();
    if (!editors.has(name)) return;
    selectTab(name);
    editors.get(name).jumpToLine(line, column);
  }

  const jumpableFiles = new Set(files.map((f) => f.name));
  const nextLink = () => {
    const allPassed = lessons.every((l) => progress.status(l.slug) === 'passed');
    const link = nextLesson(next, lessons.length, allPassed);
    return h('a', { class: 'button button-next', href: link.href }, link.text);
  };
  let lastResult = null;
  // How many tests passed in the last run that finished, and in the one
  // before the result shown: the outcome says whether it got further.
  let lastCount;
  let countBefore;
  const outcomeOptions = (result) => ({
    timeoutSeconds: result?.timeLimitSeconds ?? ex.timeout_seconds,
    built: ex.built,
    before: countBefore,
  });
  const showResults = (result, findings) => {
    lastResult = result;
    showOutcome(result && outcomeLine(result, outcomeOptions(result)));
    resultsBody.replaceChildren(...renderResults(result, findings, {
      exercise: ex,
      testFile: test,
      jumpableFiles,
      onJump: jumpTo,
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
    resetButton.disabled = true; // the results are for the code it would clear
    runLabel.textContent = 'Running...';
    results.setAttribute('aria-busy', 'true');
    const source = mainEditor.getValue();
    progress.saveCode(slug, source);
    progress.flush();
    const findings = runLint(source);
    const vmState = ctx.vm.state().status;
    showOutcome(null);
    resultsBody.replaceChildren(h('p', { class: 'muted running-note' },
      h('span', { class: 'spinner', 'aria-hidden': 'true' }),
      vmState === 'ready' || vmState === 'busy'
        ? 'Compiling and running the tests in Linux...'
        : "Linux is still booting. The tests will run as soon as it's up..."));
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
    countBefore = lastCount;
    if (result.status === 'passed' || result.status === 'failed') lastCount = result.summary?.passed;
    showResults(result, findings);
    // Nothing is printed while a program (vi) holds the terminal.
    shell.printTranscript(transcriptFor(result, ex));
    const diagnostics = (result.compile?.diagnostics ?? [])
      .filter((d) => String(d.file ?? '').split('/').pop() === solution)
      .map((d) => ({ line: d.line, severity: d.severity, message: d.message }));
    markLint(findings, diagnostics);
    updateNextSlot();
    runButton.disabled = false;
    resetButton.disabled = false;
    runLabel.textContent = 'Run tests';
    results.setAttribute('aria-busy', 'false');
    announce(spokenOutcome(result, outcomeOptions(result)));
    // Stacked, the results may be below the window: bring Run tests and the
    // outcome up, unless the learner can already read it.
    if (startOffScreen(results.getBoundingClientRect(), window.innerHeight)) {
      scrollToStart(runRow);
    }
    // In the workbench the results scroll on their own: why the first test
    // failed, or the first compiler error, is in view without a scroll.
    if (result.status !== 'passed') {
      const first = resultsBody.querySelector('.diag-error .diag-message, .failure-text');
      if (first) {
        const last = first.nextElementSibling?.matches('.values') ? first.nextElementSibling : first;
        results.scrollTop += scrollToRead(
          { top: first.getBoundingClientRect().top, bottom: last.getBoundingClientRect().bottom },
          results.getBoundingClientRect(),
        );
      }
    }
  }

  runButton.addEventListener('click', runTests);
  resetButton.addEventListener('click', () => {
    if (!window.confirm(`Reset ${solution} to the starting code? You'll lose your changes to this file.`)) return;
    mainEditor.setValue(ex.stub);
    progress.clearCode(slug);
    sync?.reset(ex.stub);
    const findings = runLint(ex.stub);
    lastCount = undefined;
    showResults(null, findings);
    markLint(findings);
    updateNextSlot();
    selectTab(solution);
    mainEditor.focus();
  });

  // ---- click-to-run: a Run button on every `$ ` line of Example and Exercise ----
  const runButtons = createRunButtons(ctx.vm, shell);
  for (const name of ['example', 'exercise']) {
    for (const command of stepViews.get(name).querySelectorAll('.console-command[data-command]')) {
      command.after(runButtons.button(command.dataset.command));
    }
  }
  for (const code of stepViews.get('exercise').querySelectorAll('.ex-body :not(pre) > code')) {
    if (!isManCommand(code.textContent)) continue;
    const open = runButtons.page(code.textContent);
    open.addEventListener('click', showTerminal);
    const next = code.nextSibling;
    if (next?.data?.startsWith(',')) {
      // A line may break after a button: keep the comma on the button's line.
      next.data = next.data.slice(1);
      code.replaceWith(h('span', { class: 'page-link' }, open, ','));
    } else {
      code.replaceWith(open);
    }
  }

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
    document.title = `${ex.title} (${STEP_LABELS[step]}) · CodeLadder`;
    page.dataset.step = step;
    for (const [name, view] of stepViews) view.hidden = name !== step;
    tocNav.hidden = step !== 'learn' || !toc.length;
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
      editors.get(selectedTab())?.requestMeasure();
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
    runButtons.dispose();
    unsubscribeProgress();
    unsubscribeSettings();
    unsubscribeServer();
    unsubscribeDisplay();
    chip.dispose();
    splitter.dispose();
    for (const node of headerParts) node.remove();
    sync?.dispose();
    shell.dispose();
    progress.flush();
    for (const ed of editors.values()) ed.destroy();
  };

  return {
    name: 'exercise',
    slug,
    showStep,
    leaveQuestion: () => leaveQuestion(shell.foreground()),
    dispose,
  };
}

function renderNotFound(root, slug, loadFailed) {
  document.body.dataset.route = 'not-found'; // the bar with the site's name and links
  document.title = `${loadFailed ? "This lesson didn't load" : 'Lesson not found'} · CodeLadder`;
  root.replaceChildren(h('section', { class: 'page narrow' },
    h('h1', loadFailed ? { dataset: { failed: '' } } : null, loadFailed ? "This lesson didn't load" : 'Lesson not found'),
    loadFailed
      ? h('p', null, 'Check your connection, then reload the page.')
      : h('p', null, "There's no lesson called ", h('code', null, slug), '. Maybe the link is old?'),
    h('p', null, h('a', { class: 'button', href: '#/' }, 'See all lessons'))));
}
