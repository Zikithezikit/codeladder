// Tests for the terminal panel's pure helpers (src/ui/shell-text.js).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  HEADER_NOTE,
  RESTART_CONFIRM,
  beforeUnloadNeeded,
  dimLines,
  formatPauseNote,
  isTerminalReply,
  shellStatusText,
} from '../src/ui/shell-text.js';

describe('terminal panel helpers', () => {
  test('beforeUnloadNeeded is false until the terminal is used', () => {
    assert.equal(beforeUnloadNeeded({ used: false }), false);
    assert.equal(beforeUnloadNeeded({}), false);
    assert.equal(beforeUnloadNeeded(null), false);
  });

  test('beforeUnloadNeeded is true after use', () => {
    assert.equal(beforeUnloadNeeded({ used: true }), true);
  });

  test('pause notes use the spec\'s text', () => {
    assert.equal(formatPauseNote(true), 'terminal paused while the tests run');
    assert.equal(formatPauseNote(false), null);
  });

  test('the header and the restart dialog say what is lost and what is kept', () => {
    assert.equal(HEADER_NOTE, 'Files you make in the terminal live only in this tab: closing or reloading '
      + 'the page clears them. Your solution in the editor is saved.');
    assert.match(RESTART_CONFIRM, /running programs stop/i);
    assert.match(RESTART_CONFIRM, /files made in the terminal are deleted/i);
    assert.match(RESTART_CONFIRM, /solution is kept and written back/i);
  });

  test('status: starting until Linux is ready', () => {
    for (const s of ['idle', 'loading', 'booting']) assert.equal(shellStatusText(s), 'Starting Linux…');
    assert.equal(shellStatusText('ready'), 'Linux ready');
    assert.equal(shellStatusText('busy'), 'Linux ready');
    assert.equal(shellStatusText('crashed'), 'Linux stopped');
    assert.match(shellStatusText('unavailable'), /not available/);
  });

  test('the terminal\'s own answers are not keystrokes', () => {
    assert.equal(isTerminalReply('\x1b[24;3R'), true); // cursor position (ESC[6n)
    assert.equal(isTerminalReply('\x1b[?1;2c'), true); // device attributes
    assert.equal(isTerminalReply('\x1b[>0;276;0c'), true);
    assert.equal(isTerminalReply('\x1b[I'), true); // focus in/out
    assert.equal(isTerminalReply('\x1b[O'), true);
    assert.equal(isTerminalReply('l'), false);
    assert.equal(isTerminalReply('\r'), false);
    assert.equal(isTerminalReply('\x1b[A'), false); // arrow up
    assert.equal(isTerminalReply('ls -l\r'), false); // a paste
  });

  test('dim lines end in CR LF and reset the style', () => {
    assert.equal(dimLines('a\nb'), '\x1b[2ma\x1b[22m\r\n\x1b[2mb\x1b[22m\r\n');
    assert.equal(dimLines('one\r\n'), '\x1b[2mone\x1b[22m\r\n');
  });
});
