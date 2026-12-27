// The terminal panel: xterm.js on the shell that clmux runs in the guest as
// `learner`, in /home/learner/<dir>. See docs/ARCHITECTURE.md, "The console
// protocol", and the spec's "When Linux restarts".
//
//   const panel = createShellPanel(vmCtrl, {dir: slug, onUsed, prepare});
//   parent.append(panel.el);
//   panel.open();
//
// The panel may move between parents (the exercise page's steps share it);
// it refits on size changes, and panel.fit() refits at once.
//
// prepare() (optional, async) runs before every new shell once Linux is
// ready, so the folder can be written first. The page says what a restart
// of Linux lost (its folder is written again), and calls vmCtrl.markUsed()
// when the learner changes a file in the guest. note is the line under the
// header (null: none) and restartConfirm what the restart dialog says.
// lineWidth(cols) is the length of the lines the page writes, which keep
// their breaks when the panel moves to a narrower place.
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';

import { h, icon, isMac } from './dom.js';
import {
  CLOSE_PAGER,
  HEADER_NOTE,
  KEYS_NOTE,
  LINUX_NOT_STARTED,
  RESTART_CONFIRM,
  RESTART_TITLE,
  SHELL_ENDED,
  SHELL_NO_ANSWER,
  UNREAD_NOTE,
  beforeUnloadNeeded,
  createFocusEscape,
  createPromptInput,
  createRowScroll,
  createWheelTurns,
  formatPauseNote,
  hasPrompt,
  isCtrlC,
  isCursorReport,
  isPager,
  isTerminalReply,
  lastWithin,
  noteLines,
  shellPrompt,
  shellStatusText,
  showsShellOutput,
  wrapWords,
} from './shell-text.js';
import {
  FONT_WAIT_MS, TERMINAL_FONT_SIZE, TERMINAL_LINE_HEIGHT, fontStack, settleWithin, terminalTheme,
} from './terminal-theme.js';

export { beforeUnloadNeeded, formatPauseNote };

const READY = new Set(['ready', 'busy']);
// The guest hears of a new size at most this often while the boundary is dragged.
const RESIZE_EVERY_MS = 100;
// A program may miss several files, one after the other: one note is enough.
const UNREAD_NOTE_EVERY_MS = 5000;
// A page still open this long after it was told to close needs telling again.
const CLOSE_AGAIN_MS = 700;
// How often, and how many times, to look whether less, just started, has the
// screen (less -X never takes it).
const SCREEN_MS = 50;
const SCREEN_LOOKS = 40;

let nextId = 1;

export function createShellPanel(vmCtrl, {
  dir, onUsed = () => {}, prepare = async () => {}, note = HEADER_NOTE, restartConfirm = RESTART_CONFIRM,
  // One column to spare: fitted again at the same width, some terminals
  // come out one column narrower (xterm.js rounds the width of a cell).
  lineWidth = (cols) => cols - 1,
}) {
  // closed: no shell (not started yet, or Linux is restarting)
  // opening: TOPEN sent; open: the shell runs; ended: waits for Enter
  let shell = 'closed';
  let opening = null;
  let asked = false; // open() was called: the page wants a shell here
  let fg = { busy: false, name: '' };
  let paused = false; // the tests run: nothing in the terminal does
  let disposed = false;
  let used = false; // onUsed fired for this panel
  const deferredNotes = [];  // notes held back (see noteMustWait)
  const waiters = new Set(); // cancel functions of whenReady()

  // ---- DOM ----
  const id = nextId++;
  const status = h('span', { class: 'shell-status', role: 'status' });
  const restartButton = h('button', { type: 'button', class: 'button button-small button-quiet shell-restart' },
    icon('reset'), 'Restart Linux');
  const screen = h('div', { class: 'shell-screen' });
  const keysNote = h('p', { class: 'shell-keys', id: `shell-keys-${id}` }, KEYS_NOTE);
  const pauseLine = h('p', { class: 'shell-pause', role: 'status', hidden: true });
  const confirmButton = h('button', { type: 'button', class: 'button button-primary' }, 'Restart Linux');
  const cancelButton = h('button', { type: 'button', class: 'button' }, 'Cancel');
  const dialog = h('dialog', {
    class: 'shell-dialog',
    'aria-labelledby': `shell-restart-${id}`,
    'aria-describedby': `shell-restart-desc-${id}`,
  },
    h('h2', { id: `shell-restart-${id}` }, RESTART_TITLE),
    h('p', { id: `shell-restart-desc-${id}` }, restartConfirm),
    h('div', { class: 'shell-dialog-buttons' }, cancelButton, confirmButton));
  // The terminal is Linux's side wherever it stands.
  const el = h('section', { class: 'shell kernel', 'aria-label': 'Linux terminal' },
    h('header', { class: 'shell-header' },
      h('h2', { class: 'shell-title' }, 'Terminal'),
      status,
      restartButton),
    note && h('p', { class: 'shell-note muted small' }, note),
    screen,
    h('div', { class: 'shell-foot' }, pauseLine, keysNote),
    dialog);

  // ---- terminal ----
  const fonts = fontStack(getComputedStyle(document.documentElement).getPropertyValue('--font-mono'));
  const term = new Terminal({
    fontFamily: fonts.fallback,
    fontSize: TERMINAL_FONT_SIZE,
    lineHeight: TERMINAL_LINE_HEIGHT,
    scrollback: 5000,
    // Programs may write in any color, black on petrol included.
    minimumContrastRatio: 4.5,
  });
  const fit = new FitAddon();
  const promptLength = shellPrompt(dir).length;
  term.loadAddon(fit);
  // xterm.js keeps Tab (completion) and Shift+Tab: Esc then Tab leaves.
  // Esc reaches the shell only while a program (vi, less) runs.
  const focusEscape = createFocusEscape(() => fg.busy);
  let copying = false;
  term.attachCustomKeyEventHandler((event) => {
    // The browser copies what is selected, a line of a manual page, say. The
    // selection goes when the key is let go (held down, it repeats), so that
    // the next Ctrl+C is the program's again.
    if (copying && event.type === 'keyup') {
      copying = false;
      term.clearSelection();
    }
    if (isMac || !isCtrlC(event) || !term.hasSelection()) return focusEscape(event);
    copying = true;
    return false;
  });

  // The colors are Linux's side's tokens, read where the panel is.
  const applyTheme = () => {
    if (!el.isConnected) return;
    const style = getComputedStyle(el);
    term.options.theme = terminalTheme((token) => style.getPropertyValue(token));
  };
  const darkTheme = window.matchMedia('(prefers-color-scheme: dark)');
  darkTheme.addEventListener('change', applyTheme);

  // xterm.js measures its font when it opens: it waits a moment for the
  // webfont (preloaded, so usually there), else opens with the fallback
  // and measures again when the webfont comes.
  let fontSettled = false;
  const fontLoading = document.fonts?.load(`${TERMINAL_FONT_SIZE}px ${fonts.first}`);
  const fontReady = settleWithin(fontLoading, FONT_WAIT_MS).then((loaded) => {
    fontSettled = true;
    if (disposed) return;
    if (loaded) term.options.fontFamily = fonts.all;
    fitToScreen();
  });
  fontLoading?.then(() => {
    if (disposed || !fontSettled || term.options.fontFamily === fonts.all) return;
    term.options.fontFamily = fonts.all;
    fitToScreen();
  }, () => {});

  /** xterm.js measures its font when opened, so it opens once it is on the page. */
  const fitToScreen = () => {
    if (disposed || !fontSettled || !screen.isConnected || !screen.clientWidth || !screen.clientHeight) return;
    if (!term.element) {
      applyTheme();
      term.open(screen);
      // xterm.js draws no cursor before the terminal was in focus once, but
      // it is what says "type here". Leaving the alternate screen, which it
      // is not on, makes it draw one (an outline, until then).
      term.write('\x1b[?47l');
      term.textarea?.setAttribute('aria-describedby', keysNote.id);
    }
    // Never as wide as the prompt: the shell would take its cursor to be on
    // the next row, and draw the prompt again a row too high.
    const size = fit.proposeDimensions();
    const { rows } = term;
    if (size?.cols) term.resize(size.cols === promptLength ? size.cols - 1 : size.cols, size.rows);
    // Made shorter, xterm.js forgets the alternate screen while it is not
    // shown: less would then have old lines above its page, and a scrollbar.
    // Going there and back starts it anew.
    if (term.rows < rows && term.buffer.active.type === 'normal') term.write('\x1b[?47h\x1b[?47l');
    flushDeferred();
  };
  const resizeObserver = new ResizeObserver(() => {
    // Hidden with the panel, an open dialog would still block the page.
    if (dialog.open && !el.clientWidth) dialog.close('');
    fitToScreen();
  });
  resizeObserver.observe(screen);

  const vm = () => vmCtrl.vm();
  const shellRuns = () => shell === 'open' || shell === 'opening';
  // Whether what is typed goes to an open manual page, or to a program with
  // the whole screen, such as vi. (Linux reports less up to half a second
  // after it is on the screen.) busybox's vi leaves its screen behind when
  // Ctrl-Z stops it: then it's the shell that has it, and says so by asking
  // where the cursor is.
  let screenLeft = false;
  const inProgram = () => isPager(fg) || (fullScreen() && !screenLeft);
  const input = createPromptInput((keys, typed) => {
    // vi counted when it was started, and turning a page doesn't.
    if (typed && !inProgram()) markUsed();
    vm()?.shellInput(keys);
  }, { idle: () => isIdle() && !inProgram() && !paused, inProgram });

  term.onData((data) => {
    if (shell === 'ended') {
      if (data.includes('\r')) open();
    } else if (!isTerminalReply(data)) {
      input.type(data);
    } else if (shellRuns()) {
      // xterm.js answers busybox's cursor-position query itself.
      vm()?.shellInput(data);
      if (isCursorReport(data)) {
        screenLeft = true;
        input.atPrompt();
      }
    }
  });
  term.buffer.onBufferChange(() => { screenLeft = false; });
  // The wheel or a finger moves a full-screen program, such as a manual
  // page, by as many rows as it would move the page. (xterm.js sends one
  // arrow key per turn of the wheel, and knows no touch.)
  const fullScreen = () => term.buffer.active.type === 'alternate' && term.modes.mouseTrackingMode === 'none';
  const rowHeight = () => screen.querySelector('.xterm-screen').clientHeight / term.rows;
  const scrollProgram = createRowScroll((direction, rows) => {
    term.input(`\x1b${term.modes.applicationCursorKeysMode ? 'O' : '['}${direction}`.repeat(rows));
  });
  // Before xterm.js sees it: after a change of size out of sight, its own
  // scroll area is out of date and would keep the wheel for itself.
  const wheelTurns = createWheelTurns();
  const wheel = (event) => {
    const counts = wheelTurns.counts(event.timeStamp);
    if (counts && !fullScreen()) return; // the lines above the prompt
    event.stopPropagation();
    if (event.ctrlKey) return; // the browser's zoom, by a pinch as well
    event.preventDefault();
    if (!counts) return;
    const inRows = { [WheelEvent.DOM_DELTA_LINE]: 1, [WheelEvent.DOM_DELTA_PAGE]: term.rows }[event.deltaMode];
    scrollProgram(event.deltaY * (inRows ?? 1 / rowHeight()));
  };
  screen.addEventListener('wheel', wheel, { capture: true, passive: false });
  screen.addEventListener('keydown', wheelTurns.key, true);
  let fingerY = null;
  const fingerDown = ({ touches }) => {
    fingerY = fullScreen() && touches.length === 1 ? touches[0].clientY : null;
  };
  const fingerMove = (event) => {
    if (fingerY === null) return;
    event.preventDefault();
    const { clientY } = event.touches[0];
    scrollProgram((fingerY - clientY) / rowHeight());
    fingerY = clientY;
  };
  screen.addEventListener('touchstart', fingerDown, { passive: true });
  screen.addEventListener('touchmove', fingerMove, { passive: false });
  // A drag of the boundary resizes the terminal every frame.
  const sendSize = lastWithin(() => {
    if (!disposed && shellRuns()) vm()?.resizeShell(term.cols, term.rows);
  }, RESIZE_EVERY_MS);
  term.onResize(sendSize);

  // ---- once the terminal was used, leaving the tab asks first (the VM
  // controller keeps that for the tab: the files outlive this page) ----
  function markUsed() {
    if (used || disposed) return;
    used = true;
    vmCtrl.markUsed();
    onUsed();
  }

  // ---- writing into the terminal ----
  /** Lines on a line of their own (after the output so far). */
  const writeLines = (lines) => {
    term.write('', () => {
      if (!disposed) term.write((term.buffer.active.cursorX ? '\r\n' : '') + lines);
    });
  };

  /**
   * How far below the row where the shell's prompt starts the cursor is: a
   * phone may break the prompt, and any terminal a long half-typed command.
   */
  const rowsBelowPrompt = () => {
    const { active } = term.buffer;
    for (let up = 0; up <= active.cursorY; up += 1) {
      if (hasPrompt(active.getLine(active.baseY + active.cursorY - up)?.translateToString())) return up;
    }
    return 0;
  };

  /**
   * Lines above the shell's prompt: clear the prompt, write them, and make
   * the shell draw its prompt and half-typed line again (busybox line
   * editing redraws on SIGWINCH, which only a real size change sends). It
   * draws them from as many rows up as they took.
   */
  const aboveThePrompt = (lines) => {
    if (shell !== 'open') {
      writeLines(lines);
      return;
    }
    term.write('', () => {
      if (disposed) return;
      const up = rowsBelowPrompt();
      term.write(`${up ? `\x1b[${up}A` : ''}\r\x1b[J${lines}${'\r\n'.repeat(up)}`, () => {
        const machine = vm();
        if (disposed || shell !== 'open' || !machine) return;
        const { cols, rows } = term;
        machine.resizeShell(cols, rows > 2 ? rows - 1 : rows + 1);
        machine.resizeShell(cols, rows);
      });
    });
  };

  // Until the terminal is on the page its width is not known, and a
  // program such as vi owns the screen while it runs.
  const noteMustWait = () => !term.element || (shell === 'open' && fg.busy);
  const writeNote = (text) => aboveThePrompt(noteLines(wrapWords(text, lineWidth(term.cols))));

  function printNote(text) {
    if (!noteMustWait()) writeNote(text);
    // Each :w in vi may bring the same note: show it once.
    else if (!deferredNotes.includes(text)) deferredNotes.push(text);
  }

  /** Not while a program such as vi owns the screen. Before the shell opens, its prompt comes after the lines. */
  function printTranscript(text) {
    if (fg.busy) return false;
    writeNote(text);
    return true;
  }

  // A file of Linux's did not come. The program that opened it does not know
  // yet: the note goes on the empty line where its own words will follow.
  let unreadNoted = -Infinity;
  const noteUnread = () => {
    if (performance.now() - unreadNoted < UNREAD_NOTE_EVERY_MS) return;
    unreadNoted = performance.now();
    const { type, cursorX } = term.buffer.active;
    if (shell === 'open' && type === 'normal' && cursorX === 0) {
      writeLines(noteLines(wrapWords(UNREAD_NOTE, lineWidth(term.cols))));
    } else printNote(UNREAD_NOTE);
  };

  const flushDeferred = () => {
    if (deferredNotes.length && !noteMustWait()) writeNote(deferredNotes.splice(0).join('\n'));
  };

  function isIdle() {
    return shell === 'open' && !fg.busy;
  }

  // ---- the shell's life ----
  /**
   * A page open in less keeps a clicked command from the prompt: close it.
   * Not before less has the screen, or the q would be echoed on the line
   * above the page, or go to the shell if man finds no page. (Linux reports
   * man until less is there, and as long as it still writes a page into it.)
   * Nor while the tests run: less would read the q only after them.
   */
  let closeAgain = null;
  const closePager = (tries = 3, looks = SCREEN_LOOKS) => {
    clearTimeout(closeAgain);
    if (!tries || !isPager(fg) || !input.waits() || paused) return;
    const loading = fg.name === 'man';
    if (term.buffer.active.type === 'normal' && (loading || (looks && fg.name === 'less'))) {
      closeAgain = setTimeout(closePager, SCREEN_MS, tries, loading ? looks : looks - 1);
      return;
    }
    vm()?.shellInput(CLOSE_PAGER);
    closeAgain = setTimeout(closePager, CLOSE_AGAIN_MS, tries - 1, 0);
  };
  const setForeground = (next) => {
    fg = { busy: Boolean(next?.busy), name: next?.busy ? String(next.name ?? '') : '' };
    if (!fg.busy) flushDeferred();
    closePager();
  };

  /** No shell: Linux starts or restarts ('closed'), or the shell ended. */
  const shellGone = (state) => {
    shell = state;
    // Whatever had the whole screen, such as vi, went too. Its screen goes
    // first: the notes that waited for it are written next.
    if (term.buffer.active.type === 'alternate') term.write('\x1b[?1049l');
    setForeground(null);
    input.shellGone();
  };
  const ended = (line = SHELL_ENDED) => {
    shellGone('ended');
    writeLines(noteLines(line));
  };

  /** Resolves when Linux is ready; rejects if it stops or cannot run. */
  const whenReady = () => new Promise((resolve, reject) => {
    const finish = (fn, arg) => {
      unsubscribe();
      waiters.delete(cancel);
      fn(arg);
    };
    const check = ({ status: s }) => {
      if (READY.has(s)) finish(resolve);
      else if (s === 'crashed' || s === 'unavailable') finish(reject, new Error(`Linux is ${s}`));
    };
    const cancel = () => finish(reject, new Error('the panel was closed'));
    const unsubscribe = vmCtrl.subscribe(check);
    waiters.add(cancel);
    check(vmCtrl.state());
  });

  async function start() {
    const machine = vm();
    if (!machine) return; // the header says Linux is not available
    shellGone('closed');
    try {
      // A reboot while the folder is written loses it: write it again.
      for (;;) {
        vmCtrl.warmUp();
        await whenReady();
        const generation = machine.generation;
        try {
          await prepare();
        } catch (err) {
          console.warn('could not prepare the exercise folder', err);
        }
        if (disposed) return;
        if (machine.generation === generation && READY.has(vmCtrl.state().status)) break;
      }
      await fontReady;
      if (disposed) return;
      fitToScreen();
      // Before TOPEN goes out (openShell sends it): the new shell's first
      // prompt may come in the same chunk as CLTOPEN.
      shell = 'opening';
      await machine.openShell(dir, { cols: term.cols, rows: term.rows });
      if (disposed || shell !== 'opening') return;
      shell = 'open';
    } catch (err) {
      if (disposed) return;
      // Restarting: onRebooted opens the next shell.
      const s = vmCtrl.state().status;
      if (s === 'loading' || s === 'booting' || s === 'unavailable') shellGone('closed');
      else ended(s === 'crashed' ? LINUX_NOT_STARTED : SHELL_NO_ANSWER);
    }
  }

  /** Start a shell once Linux is ready (one at a time; later calls join it). */
  function open() {
    if (disposed) return Promise.resolve();
    asked = true;
    if (!opening) opening = start().finally(() => { opening = null; });
    return opening;
  }

  /** Type cmd at the prompt and run it. markUsed: false for commands that make nothing worth keeping. */
  function typeCommand(cmd, { markUsed: uses = true } = {}) {
    if (uses) markUsed();
    input.run(cmd);
    closePager();
    if (!shellRuns()) open();
    focusAfterClick();
  }

  // What the learner used last: a click doesn't say in every browser what made it.
  let lastUsed = '';
  const pointerDown = (event) => { lastUsed = event.pointerType; };
  const keyDown = () => { lastUsed = 'keyboard'; };
  document.addEventListener('pointerdown', pointerDown, true);
  document.addEventListener('keydown', keyDown, true);

  /**
   * After a click on a button that runs something here: what is typed next is
   * for the terminal. But on a phone or a tablet the focus brings up a
   * keyboard, which would cover the output, unless there is a real one.
   */
  function focusAfterClick() {
    const real = lastUsed === 'mouse' || lastUsed === 'keyboard';
    if (real || !window.matchMedia('(pointer: coarse)').matches) term.focus();
  }

  // ---- Restart Linux ----
  let answer = null;
  confirmButton.addEventListener('click', () => dialog.close('restart'));
  cancelButton.addEventListener('click', () => dialog.close(''));
  dialog.addEventListener('close', () => {
    const resolve = answer;
    answer = null;
    resolve?.(dialog.returnValue === 'restart');
  });
  const confirmRestart = () => new Promise((resolve) => {
    if (typeof dialog.showModal !== 'function') {
      resolve(window.confirm(`${RESTART_TITLE} ${restartConfirm}`));
      return;
    }
    answer = resolve;
    dialog.returnValue = '';
    dialog.showModal();
    cancelButton.focus();
  });

  /** Ask in the page's dialog, then reboot; the new shell opens on onRebooted. */
  async function restart() {
    if (disposed || dialog.open || !(await confirmRestart()) || disposed) return;
    const machine = vm();
    if (!machine) return;
    if (shell === 'open') input.cancel(); // what waited for the shell that goes now
    else if (shell === 'ended') shellGone('closed'); // the next one opens without Enter
    term.focus(); // what is typed next is for the new one
    try {
      await machine.reboot();
    } catch (err) {
      console.warn('Linux restart failed', err);
    }
  }
  restartButton.addEventListener('click', () => restart());

  // ---- VM events ----
  const renderStatus = (state) => {
    const text = shellStatusText(state.status, state.loadingFiles);
    if (status.textContent !== text) status.textContent = text; // set again, a screen reader may say it again
    el.dataset.state = state.status;
    restartButton.disabled = state.status === 'unavailable';
    // The machine goes away under the shell: after a reboot onRebooted opens a new one.
    const up = READY.has(state.status);
    if (!up) setPause(false); // the tests that paused the terminal are gone with it
    const lost = shell === 'open' && !up;
    if (lost) shellGone('closed');
    if (state.status === 'crashed') {
      // The watchdog reboots right after it says 'crashed', so only a
      // machine still stopped a moment later needs Enter. (While a shell is
      // being opened, start() says so.)
      queueMicrotask(() => {
        if (disposed || !asked || opening || shell !== 'closed' || vmCtrl.state().status !== 'crashed') return;
        ended(lost ? SHELL_ENDED : LINUX_NOT_STARTED);
      });
    }
  };
  const setPause = (on) => {
    paused = Boolean(on);
    const text = formatPauseNote(paused);
    pauseLine.hidden = !text;
    pauseLine.textContent = text ?? '';
  };
  const unsubscribers = [
    vmCtrl.subscribe(renderStatus),
    vmCtrl.on('shellOutput', (bytes) => {
      if (!showsShellOutput(shell)) return;
      term.write(bytes);
      input.output();
    }),
    vmCtrl.on('shellExit', () => {
      if (shell === 'open') ended(); // a pending open reports its own failure
    }),
    vmCtrl.on('foreground', setForeground),
    vmCtrl.on('pause', (on) => {
      setPause(on);
      clearTimeout(closeAgain);
      // For what was clicked meanwhile. Not before less has read the keys
      // typed meanwhile: with a q among them, this one would reach the shell.
      if (!on) closeAgain = setTimeout(closePager, SCREEN_MS);
    }),
    vmCtrl.on('unread', noteUnread),
    vmCtrl.on('rebooted', () => {
      shellGone('closed');
      open(); // prepare() says what the restart lost
    }),
  ];
  renderStatus(vmCtrl.state());

  return {
    el,
    open,
    typeCommand,
    printNote,
    printTranscript,
    isIdle,
    foreground: () => ({ ...fg }),
    /** Move focus into the terminal (before it opens there is nothing to focus). */
    focus: () => term.focus(),
    focusAfterClick,
    /** Fit the terminal to its screen again (after the panel moved or was shown). */
    fit() {
      // Moved on the page, an open dialog is no longer modal.
      if (dialog.open && !dialog.matches(':modal')) dialog.close('');
      fitToScreen();
    },
    restart,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const cancel of [...waiters]) cancel();
      for (const off of unsubscribers) off();
      resizeObserver.disconnect();
      sendSize.cancel();
      input.cancel();
      clearTimeout(closeAgain);
      darkTheme.removeEventListener('change', applyTheme);
      document.removeEventListener('pointerdown', pointerDown, true);
      document.removeEventListener('keydown', keyDown, true);
      if (dialog.open) dialog.close('');
      term.dispose();
    },
  };
}
