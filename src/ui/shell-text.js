// The terminal panel's words and pure helpers (src/ui/shell.js). Kept apart
// from the panel so tests can load them without xterm.js.

/** The terminal header's line about what survives (spec: "When Linux restarts"). */
export const HEADER_NOTE = 'Files you make in the terminal live only in this tab: closing or reloading '
  + 'the page clears them. Your solution in the editor is saved.';

export const RESTART_TITLE = 'Restart Linux?';
export const RESTART_CONFIRM = 'Running programs stop and files made in the terminal are deleted. '
  + 'Your solution is kept and written back.';

export const RESTARTED_NOTE = 'Linux was restarted.';
export const SHELL_ENDED = '[shell ended: press Enter for a new one]';

/** The dim line shown while clmux pauses the learner's programs for a test run. */
export function formatPauseNote(paused) {
  return paused ? 'terminal paused while the tests run' : null;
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

/** Text as dim terminal lines, each ending in CR LF. */
export function dimLines(text) {
  return String(text)
    .replace(/\r?\n$/, '')
    .split(/\r?\n/)
    .map((line) => `\x1b[2m${line}\x1b[22m\r\n`)
    .join('');
}
