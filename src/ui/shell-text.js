// The terminal panel's words and pure helpers (src/ui/shell.js). Kept apart
// from the panel so tests can load them without xterm.js.

/** The terminal header's line about what survives (spec: "When Linux restarts"). */
export const HEADER_NOTE = 'Files you make in the terminal live only in this tab: closing or reloading '
  + 'the page clears them. Your solution in the editor is saved.';

export const RESTART_TITLE = 'Restart Linux?';
export const RESTART_CONFIRM = 'Running programs stop and files made in the terminal are deleted. '
  + 'Your solution is kept and written back.';

/** After a reboot, once the exercise folder is written again (src/ui/exercise.js). */
export const RESTARTED_NOTE = 'Linux was restarted: programs stopped and files made in the terminal are gone. '
  + 'Your solution was written back.';
/** When the exercise folder could not be written (src/ui/sync.js, folderPreparer). */
export const FOLDER_FAILED_NOTE = 'The exercise files could not be written into Linux; '
  + 'they are written again when the next shell starts.';
export const SHELL_ENDED = '[shell ended: press Enter for a new one]';
/** Linux did not answer the request for a shell (src/vm/client.js, openShell). */
export const SHELL_NO_ANSWER = '[the shell did not start: press Enter to try again]';

/** Under the terminal: the way out for keyboard users (see createFocusEscape). */
export const KEYS_NOTE = 'Tab completes. To move focus out of the terminal, press Esc and then Tab.';

/** The dim line shown while clmux pauses the learner's programs for a test run. */
export function formatPauseNote(paused) {
  return paused ? 'terminal paused while the tests run' : null;
}

/**
 * The question before leaving an exercise while a program runs in the
 * foreground of its terminal (spec: "When Linux restarts"), or null.
 */
export function leaveQuestion(fg) {
  if (!fg?.busy) return null;
  return `${fg.name || 'A program'} is still running in the terminal; leave anyway?`;
}

/**
 * The click-to-run `$ ` buttons: a foreground program such as vi would take
 * the keystrokes as its own input, so they wait until it ends.
 */
export function runButtonState({ vmStatus, busy, name }) {
  if (vmStatus === 'unavailable') return { disabled: true, title: '' };
  if (busy) return { disabled: true, title: `${name || 'A program'} is running in the terminal: quit it to use this button` };
  return { disabled: false, title: '' };
}

/**
 * The keys click-to-run types for a command: Ctrl-E (end of line) and
 * Ctrl-U (delete to the start of the line) clear whatever is half-typed at
 * the prompt, then the command and Enter.
 */
export function commandKeys(cmd) {
  return `\x05\x15${cmd}\r`;
}

/**
 * Whether the panel shows shell output in its state (src/ui/shell.js):
 * only once it asked for its own shell ('opening': TOPEN sent; the client
 * drops the old session's output until CLTOPEN) or has it ('open'). Before
 * that, while the page writes the folder, the session the panel will
 * replace (the previous exercise's) may still print.
 */
export function showsShellOutput(state) {
  return state === 'opening' || state === 'open';
}

/** Whether leaving the page should ask first: once the terminal has been used. */
export function beforeUnloadNeeded(state) {
  return Boolean(state?.used);
}

/** The status in the terminal header, from the VM controller's status. */
export function shellStatusText(status) {
  switch (status) {
    case 'ready':
    case 'busy':
      return 'Linux ready';
    case 'crashed':
      return 'Linux stopped';
    case 'unavailable':
      return 'Linux is not available in this browser';
    default:
      return 'Starting Linux…';
  }
}

// Answers xterm.js sends by itself: cursor position (busybox asks with
// ESC[6n after every prompt), device attributes, focus in and out.
const REPLY_RE = /^\x1b\[(?:\d+;\d+R|[?>][\d;]*c|[IO])$/;

/** True for input xterm.js generated itself rather than the learner typing. */
export function isTerminalReply(data) {
  return REPLY_RE.test(data);
}

/**
 * The page's notes as terminal lines, each ending in CR LF, in bright black:
 * the theme makes it the muted text color of Linux's side
 * (src/ui/terminal-theme.js). Not SGR 2 (dim), which halves the contrast.
 */
export function noteLines(text) {
  return String(text)
    .replace(/\r?\n$/, '')
    .split(/\r?\n/)
    .map((line) => `\x1b[90m${line}\x1b[39m\r\n`)
    .join('');
}

/**
 * fn(...args) at most once every `ms`, always with the last arguments, and
 * never sooner than `ms` after the first call: a drag of the boundary
 * resizes the terminal every frame, and the guest needs only some of the
 * sizes and the last. Returns the throttled function, with cancel().
 */
export function lastWithin(fn, ms, timers = globalThis) {
  let timer = null;
  let args = [];
  const throttled = (...latest) => {
    args = latest;
    timer ??= timers.setTimeout(() => {
      timer = null;
      fn(...args);
    }, ms);
  };
  throttled.cancel = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  return throttled;
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

/**
 * xterm.js key handler (term.attachCustomKeyEventHandler) that keeps the
 * terminal from trapping the keyboard: a Tab or Shift+Tab right after Esc is
 * left to the browser, which moves focus. Esc itself goes to the shell only
 * when escapeToShell() says so: a program like vi needs it, but busybox's
 * prompt reads a lone ESC as the start of a key sequence and throws away the
 * next burst of input. Returns false for the events xterm.js must not handle.
 */
export function createFocusEscape(escapeToShell = () => true) {
  let armed = false;
  return (event) => {
    if (event.type !== 'keydown' || MODIFIERS.has(event.key)) return true;
    const leave = armed && event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey;
    armed = event.key === 'Escape';
    if (armed) return escapeToShell();
    return !leave;
  };
}
