// The terminal panel's words and pure helpers (src/ui/shell.js). Kept apart
// from the panel so tests can load them without xterm.js.

/** The terminal header's line about what survives (spec: "When Linux restarts"). */
export const HEADER_NOTE = 'Files you make in the terminal live only in this tab: closing or reloading '
  + 'the page clears them. Your solution in the editor is saved.';

export const RESTART_TITLE = 'Restart Linux?';
export const RESTART_CONFIRM = 'Running programs stop, and files you made in the terminal are deleted. '
  + 'Your solution is kept and written back.';

/** After a reboot, once the exercise folder is written again (src/ui/exercise.js). */
export const RESTARTED_NOTE = 'Linux was restarted. Programs stopped and files you made in the terminal are gone, '
  + 'but your solution is back in its folder.';
/** When a page's files could not be written (src/ui/sync.js, src/ui/home-shell.js). */
export const FOLDER_FAILED_NOTE = "This page's files couldn't be written into Linux. "
  + 'To try again, type exit, then press Enter for a new shell.';

/** The same three on the home page, whose terminal has no solution behind it. */
export const HOME_GREETING = 'Nothing you do here can hurt your computer, so poke around. '
  + 'Files you make are gone when you close or reload the tab.';
export const HOME_RESTART_CONFIRM = 'Running programs stop, and files you made in the terminal are deleted.';
export const HOME_RESTARTED_NOTE = 'Linux was restarted. Programs stopped and files you made in the terminal are gone.';
/** A file of Linux's did not come, and the program that opened it only knows of an I/O error. */
export const UNREAD_NOTE = "Part of Linux didn't download. Check your connection, then run the command again.";
export const SHELL_ENDED = '[shell ended: press Enter for a new one]';
/** Linux runs, but not the shell the page asked for (src/vm/client.js, openShell). */
export const SHELL_NO_ANSWER = "[the shell didn't start: press Enter to try again]";
/** Linux itself didn't start: its files could not be downloaded, say. */
export const LINUX_NOT_STARTED = "[Linux didn't start: press Enter to try again]";

/** Under the terminal: the way out for keyboard users (see createFocusEscape). */
export const KEYS_NOTE = 'Tab completes. To leave the terminal, press Esc and then Tab.';

/** The dim line shown while clmux pauses the learner's programs for a test run. */
export function formatPauseNote(paused) {
  return paused ? 'terminal paused while the tests run' : null;
}

/**
 * Whether the program in the foreground only shows text: less, which man
 * opens its pages in, and more. Leaving one loses nothing, and a clicked
 * command closes it (CLOSE_PAGER).
 */
export const isPager = (fg) => Boolean(fg?.busy) && ['less', 'more', 'man'].includes(fg.name);

/** Whether the program in the foreground would take a clicked command's keys as its own input, as vi would. */
export const takesKeys = (fg) => Boolean(fg?.busy) && !isPager(fg);

/**
 * Ctrl-U and Backspace give up a half-typed search, and q closes the page. In
 * less's help q only leads back to the page, so these may be needed twice.
 */
export const CLOSE_PAGER = '\x15\x7fq';

/** True for a command that opens a manual page, as the lessons write it: man 2 open. */
export const isManCommand = (text) => /^man \d\w* [\w.-]+$/.test(text);

/**
 * The question before leaving an exercise while a program runs in the
 * foreground of its terminal (spec: "When Linux restarts"), or null.
 */
export function leaveQuestion(fg) {
  if (!fg?.busy || isPager(fg)) return null;
  return `${fg.name || 'A program'} is still running in the terminal; leave anyway?`;
}

/** The click-to-run `$ ` buttons. busy: a program that takesKeys() has the terminal, and is there to stay. */
export function runButtonState({ vmStatus, busy, name }) {
  if (vmStatus === 'unavailable') return { disabled: true, title: shellStatusText(vmStatus) };
  if (busy) return { disabled: true, title: `${name || 'A program'} is running in the terminal: quit it to use this button` };
  return { disabled: false, title: '' };
}

/**
 * Says when something has been on for ms: call the returned function with
 * whether it is on, and onHeld(true) comes once it stayed on that long,
 * onHeld(false) as soon as it is off again. Shorter spells pass unseen.
 */
export function heldFor(ms, onHeld, timers = globalThis) {
  let timer = null;
  let held = false;
  return (on) => {
    if (on) {
      timer ??= timers.setTimeout(() => {
        held = true;
        onHeld(true);
      }, ms);
      return;
    }
    timers.clearTimeout(timer);
    timer = null;
    if (!held) return;
    held = false;
    onHeld(false);
  };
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
 * Whether these keys leave something on an empty command line. Space,
 * Backspace, Page Down and the arrows, pressed to scroll the page, say, do
 * not; Up brings a line back.
 */
const leavesText = (keys) => /[^\s\x7f]/.test(keys.replace(/\x1b(?:[[O][\d;]*[B-Z~])?/g, ''));

/**
 * Keys on their way to the shell. Some wait for its prompt: what is typed
 * before the first one, while Linux starts, and commands clicked while
 * another runs. Sent any sooner they would show twice: the tty echoes them
 * by itself, and the shell draws them again after its prompt.
 *
 * send(keys, typed) passes keys on; typed: the learner typed them. Call
 * atPrompt() when the shell asks where the cursor is: busybox does that
 * right after a prompt, but not when keys are already waiting, so an idle()
 * shell counts as at its prompt a while after its last output() as well.
 * inProgram(): what is typed goes to an open page, or to vi, and is no part
 * of a command line.
 */
export function createPromptInput(send, { idle, inProgram = () => false, after = 1000, timers = globalThis }) {
  const waiting = []; // {text}: typed; {cmd}: clicked
  let heard = false; // this shell has printed something
  let started = false; // it has had its first prompt
  let ready = false; // it waits for a command
  let half = false; // the learner typed a part of a line
  let timer = null;
  const pass = ({ text, cmd }) => {
    const keys = text ?? commandKeys(cmd);
    if (keys.includes('\r')) ready = false;
    const parts = keys.split(/[\r\x03\x15]/); // Enter, Ctrl-C and Ctrl-U end what was typed before them
    half = (leavesText(parts.at(-1)) && !inProgram()) || (half && parts.length === 1);
    send(keys, text !== undefined);
  };
  const atPrompt = () => {
    timers.clearTimeout(timer);
    started = true;
    ready = true;
    while (ready && waiting.length) pass(waiting.shift());
    if (waiting.length) half = false; // clicked after it was typed: the command clears it
  };
  const watch = () => {
    timers.clearTimeout(timer);
    if (heard && waiting.length) timer = timers.setTimeout(() => { if (idle() && !half) atPrompt(); }, after);
  };
  return {
    /** The learner's keys: to the shell as they come, once it has had a prompt. */
    type(text) {
      if (started) {
        // What was typed before the first prompt and still waits goes first.
        while (waiting.some((w) => w.text !== undefined)) pass(waiting.shift());
        pass({ text });
        return;
      }
      if (waiting.at(-1)?.text === undefined) waiting.push({ text: '' });
      waiting.at(-1).text += text;
      watch();
    },
    /** A clicked command: now if the shell waits for one. Clicking it again while it waits adds nothing. */
    run(cmd) {
      if (ready && !waiting.length) {
        pass({ cmd });
        return;
      }
      if (waiting.at(-1)?.cmd !== cmd) waiting.push({ cmd });
      half = false; // clicked after it was typed: the command clears it
      watch();
    },
    /** Whether a clicked command waits for the prompt. */
    waits: () => waiting.some((w) => w.cmd !== undefined),
    atPrompt,
    output() {
      heard = true;
      watch();
    },
    /** The shell is gone: from now on, what comes waits for the next one's first prompt. */
    shellGone() {
      timers.clearTimeout(timer);
      heard = false;
      started = false;
      ready = false;
      half = false;
    },
    cancel() {
      timers.clearTimeout(timer);
      waiting.length = 0;
    },
  };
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

/** The status in the terminal header, from the VM controller's state. */
export function shellStatusText(status, loadingFiles = false) {
  switch (status) {
    case 'ready':
    case 'busy':
      return loadingFiles ? 'Loading files…' : 'Linux ready';
    case 'crashed':
      return 'Linux stopped';
    case 'unavailable':
      return "Linux can't run in this browser";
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

/** True for xterm.js's answer to "where is the cursor?" (ESC[6n). */
export function isCursorReport(data) {
  return /^\x1b\[\d+;\d+R$/.test(data);
}

/** The shell's prompt in the folder it opens in (PS1 in image/guest/profile). */
export const shellPrompt = (dir) => `learner@codeladder:~/${dir}$ `;

/**
 * True for a terminal row that has the prompt, in whatever folder, or starts
 * with "> ", which asks for the rest of a command.
 */
export function hasPrompt(row = '') {
  return /learner@codeladder:|^> /.test(row);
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
 * Text broken between words into lines of at most `cols` characters. A longer
 * word stays whole, and so does a line's indentation.
 */
export function wrapWords(text, cols) {
  return String(text).split('\n').flatMap((line) => {
    const lines = [];
    for (const word of line.split(' ')) {
      const last = lines.length - 1;
      if (last >= 0 && (!lines[last].trim() || lines[last].length + 1 + word.length <= cols)) lines[last] += ` ${word}`;
      else lines.push(word);
    }
    return lines;
  }).join('\n');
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

/**
 * Moves a full-screen program, such as a manual page, by rows: call the
 * returned function with how many (negative: up). Parts of a row add up
 * until they make one. send(direction, rows): 'A' is up, 'B' down, as in
 * the arrow keys' sequences.
 */
export function createRowScroll(send) {
  let part = 0;
  return (rows) => {
    part += rows;
    const whole = Math.trunc(part);
    part -= whole;
    if (whole) send(whole < 0 ? 'A' : 'B', Math.abs(whole));
  };
}

/**
 * A trackpad goes on turning the wheel for about a second after a flick. A
 * key ends the turn it falls into: after q in a page, the rest would reach
 * the shell as arrow keys, and Up brings back an old command. key(): a key
 * went down; counts(time): whether the wheel event of that time still does.
 * A pause (ms) starts a new turn.
 */
export function createWheelTurns(pause = 150) {
  let last = -Infinity;
  let over = false;
  return {
    key() {
      over = true;
    },
    counts(time) {
      if (time - last > pause) over = false;
      last = time;
      return !over;
    },
  };
}

/** Ctrl+C by keyCode, as xterm.js reads it, so in every keyboard layout. */
export const isCtrlC = (event) => event.keyCode === 67 && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey;

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

/**
 * xterm.js key handler (term.attachCustomKeyEventHandler) that keeps the
 * terminal from trapping the keyboard: a Tab or Shift+Tab right after Esc is
 * left to the browser, which moves focus. So is one right after the Tab that
 * brought focus here (its keyup comes without its keydown): tabbing through
 * the page passes a terminal nobody typed in. Esc itself goes to the shell only
 * when escapeToShell() says so: a program like vi needs it, but busybox's
 * prompt reads a lone ESC as the start of a key sequence and throws away the
 * next burst of input. Returns false for the events xterm.js must not handle.
 */
export function createFocusEscape(escapeToShell = () => true) {
  const plainTab = (event) => event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey;
  let armed = false;
  let tabDown = false; // a Tab the shell got, not released yet
  return (event) => {
    if (event.type === 'keyup' && plainTab(event)) {
      if (!tabDown) armed = true;
      tabDown = false;
    }
    if (event.type !== 'keydown' || MODIFIERS.has(event.key)) return true;
    const leave = armed && plainTab(event);
    tabDown = event.key === 'Tab' && !leave;
    armed = event.key === 'Escape';
    if (armed) return escapeToShell();
    return !leave;
  };
}
