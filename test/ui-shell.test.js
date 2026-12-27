// Tests for the terminal panel's pure helpers (src/ui/shell-text.js).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import {
  HEADER_NOTE,
  HOME_GREETING,
  HOME_RESTART_CONFIRM,
  RESTART_CONFIRM,
  KEYS_NOTE,
  beforeUnloadNeeded,
  commandKeys,
  createFocusEscape,
  createPromptInput,
  createRowScroll,
  createWheelTurns,
  noteLines,
  formatPauseNote,
  hasPrompt,
  isCtrlC,
  isCursorReport,
  isManCommand,
  isTerminalReply,
  lastWithin,
  leaveQuestion,
  shellPrompt,
  shellStatusText,
  showsShellOutput,
  wrapWords,
} from '../src/ui/shell-text.js';

const fakeTimers = () => {
  let now = 0;
  const timers = new Map();
  let next = 1;
  return {
    setTimeout(fn, ms) {
      timers.set(next, { fn, at: now + ms });
      return next++;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id);
          t.fn();
        }
      }
    },
  };
};

describe('terminal panel helpers', () => {
  test('click-to-run clears a half-typed line first (busybox line editing: Ctrl-E, Ctrl-U)', () => {
    assert.equal(commandKeys('make test'), '\x05\x15make test\r');
  });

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
    assert.match(RESTART_CONFIRM, /files you made in the terminal are deleted/i);
    assert.match(RESTART_CONFIRM, /solution is kept and written back/i);
  });

  test('on the home page, where there is no solution, nothing is said about one', () => {
    assert.match(HOME_RESTART_CONFIRM, /running programs stop/i);
    assert.match(HOME_RESTART_CONFIRM, /files you made in the terminal are deleted/i);
    assert.match(HOME_GREETING, /close or reload/i);
    for (const text of [HOME_RESTART_CONFIRM, HOME_GREETING]) assert.doesNotMatch(text, /solution/i);
  });

  test('leaving with a program in the foreground asks, in the spec\'s words', () => {
    assert.equal(leaveQuestion({ busy: true, name: 'vi' }), 'vi is still running in the terminal; leave anyway?');
    assert.equal(leaveQuestion({ busy: true, name: '' }), 'A program is still running in the terminal; leave anyway?');
    assert.equal(leaveQuestion({ busy: false, name: '' }), null);
    assert.equal(leaveQuestion(null), null);
  });

  test('leaving with a manual page open does not ask: there is nothing to lose', () => {
    for (const name of ['less', 'man', 'more']) assert.equal(leaveQuestion({ busy: true, name }), null, name);
  });

  test('the commands that open a manual page, as the lessons write them', () => {
    for (const cmd of ['man 2 open', 'man 7 signal-safety', 'man 3 pthread_mutex_lock']) assert.equal(isManCommand(cmd), true, cmd);
    for (const text of ['man', 'open', 'man 2', 'man 2 open; rm x', 'a man 2 open']) assert.equal(isManCommand(text), false, text);
  });

  test('a program that has the whole terminal scrolls by whole rows; parts of a row add up', () => {
    const sent = [];
    const scroll = createRowScroll((direction, rows) => sent.push(`${rows}${direction}`));
    for (const rows of [0.4, 0.4, 0.4, 3, -0.1, -2.5]) scroll(rows);
    assert.deepEqual(sent, ['1B', '3B', '2A']);
  });

  test('a key ends the turn of the wheel it falls into: q in a page must not pass its rest on to the shell', () => {
    const turns = createWheelTurns(150);
    const flick = [0, 20, 40, 60].map((t) => turns.counts(t));
    assert.deepEqual(flick, [true, true, true, true]);
    turns.key();
    assert.deepEqual([80, 200, 340].map((t) => turns.counts(t)), [false, false, false]);
    assert.equal(turns.counts(500), true, 'a new turn');
    turns.key();
    assert.equal(turns.counts(1000), true, 'a key between two turns ends neither');
  });

  test('Ctrl+C, in any keyboard layout and with no other key', () => {
    const ctrlC = { key: 'c', keyCode: 67, ctrlKey: true };
    assert.equal(isCtrlC(ctrlC), true);
    assert.equal(isCtrlC({ ...ctrlC, key: 'ב' }), true);
    for (const other of [{ ctrlKey: false }, { shiftKey: true }, { altKey: true }, { metaKey: true }, { keyCode: 86 }]) {
      assert.equal(isCtrlC({ ...ctrlC, ...other }), false, JSON.stringify(other));
    }
  });

  test('status: starting until Linux is ready', () => {
    for (const s of ['idle', 'loading', 'booting']) assert.equal(shellStatusText(s), 'Starting Linux…');
    assert.equal(shellStatusText('ready'), 'Linux ready');
    assert.equal(shellStatusText('busy'), 'Linux ready');
    assert.equal(shellStatusText('ready', true), 'Loading files…');
    assert.equal(shellStatusText('booting', true), 'Starting Linux…');
    assert.equal(shellStatusText('crashed'), 'Linux stopped');
    assert.match(shellStatusText('unavailable'), /can't run in this browser/);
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

  test('shell output is shown only once the panel asked for its own shell', () => {
    // While the page writes the folder ('closed'), the previous exercise's
    // session (yes, say) may still print: none of it reaches this terminal.
    assert.equal(showsShellOutput('closed'), false);
    assert.equal(showsShellOutput('ended'), false);
    // 'opening' is set before TOPEN is sent, so the new shell's first
    // prompt, which may share a chunk with CLTOPEN, is shown.
    assert.equal(showsShellOutput('opening'), true);
    assert.equal(showsShellOutput('open'), true);
  });

  test('note lines are in the muted color (bright black, not dim: dim halves the contrast), end in CR LF and reset the color', () => {
    assert.equal(noteLines('a\nb'), '\x1b[90ma\x1b[39m\r\n\x1b[90mb\x1b[39m\r\n');
    assert.equal(noteLines('one\r\n'), '\x1b[90mone\x1b[39m\r\n');
  });

  describe('notes break between words at the terminal\'s width', () => {
    test('no line is longer than the terminal, and no word is cut', () => {
      assert.equal(wrapWords('one two three four', 9), 'one two\nthree\nfour');
      assert.equal(wrapWords('one two', 7), 'one two', 'a line as long as the terminal stays whole');
    });
    test('line breaks stay, and a word longer than the terminal stays whole', () => {
      assert.equal(wrapWords('a b\nc d', 80), 'a b\nc d');
      assert.equal(wrapWords('see /home/learner/demo now', 10), 'see\n/home/learner/demo\nnow');
      assert.equal(wrapWords('', 10), '');
    });
    test('an indented line keeps its indentation, before a longer word too', () => {
      assert.equal(wrapWords('    expected one two', 12), '    expected\none two');
      assert.equal(wrapWords('  /home/learner/demo', 10), '  /home/learner/demo');
    });
  });

  test("the panel finds the shell's prompt, which the guest's profile sets", () => {
    const profile = readFileSync(new URL('../image/guest/profile', import.meta.url), 'utf8');
    assert.match(profile, /^ *PS1='\\u@\\h:\\w\\\$ '$/m);
    assert.equal(shellPrompt('copy-file'), 'learner@codeladder:~/copy-file$ ');
    for (const row of [shellPrompt('copy-file'), 'learner@codeladder:/tmp$ ls', 'no newline here learner@codeladder:~$ ', '> done']) {
      assert.equal(hasPrompt(row), true, row);
    }
    for (const row of ['$ make test', '-rw-r--r-- 1 learner learner 5 a.c', 'a > b', '', undefined]) {
      assert.equal(hasPrompt(row), false, row);
    }
  });

  describe('keys sent too early would show twice, so they wait for the prompt', () => {
    const setup = () => {
      const timers = fakeTimers();
      const sent = [];
      const shell = { idle: true, inProgram: false };
      const input = createPromptInput((keys, typed) => sent.push(typed ? keys : `[${/\x15(.*)\r/.exec(keys)[1]}]`),
        { idle: () => shell.idle, inProgram: () => shell.inProgram, timers });
      return { timers, sent, shell, input };
    };

    test('commands clicked while Linux starts are typed one per prompt', () => {
      const { sent, input } = setup();
      input.run('gcc -o upper upper.c');
      input.run('./upper hello');
      input.output(); // the prompt
      assert.deepEqual(sent, []);
      input.atPrompt();
      assert.deepEqual(sent, ['[gcc -o upper upper.c]']);
      input.output(); // its echo
      assert.deepEqual(sent, ['[gcc -o upper upper.c]'], 'the second waits while the first runs');
      input.atPrompt();
      assert.deepEqual(sent, ['[gcc -o upper upper.c]', '[./upper hello]']);
      input.atPrompt();
      assert.equal(sent.length, 2);
    });

    test('at the prompt a click runs at once, and the next click waits until that ends', () => {
      const { sent, input } = setup();
      input.output();
      input.atPrompt();
      input.run('gcc -o upper upper.c');
      assert.deepEqual(sent, ['[gcc -o upper upper.c]']);
      input.run('./upper hello');
      assert.equal(sent.length, 1);
      input.output();
      input.atPrompt();
      assert.deepEqual(sent, ['[gcc -o upper upper.c]', '[./upper hello]']);
    });

    test('clicking a command again while it waits adds nothing; once it ran, it runs again', () => {
      const { sent, input } = setup();
      for (let i = 0; i < 3; i++) input.run('make test');
      input.output();
      input.atPrompt();
      input.atPrompt();
      assert.deepEqual(sent, ['[make test]']);
      input.run('make test');
      assert.deepEqual(sent, ['[make test]', '[make test]']);
    });

    test('what is typed while Linux starts comes in one piece at the first prompt, then keys go as they are typed', () => {
      const { sent, input } = setup();
      for (const key of 'ls\r') input.type(key);
      input.output();
      assert.deepEqual(sent, []);
      input.atPrompt();
      assert.deepEqual(sent, ['ls\r']);
      input.type('p'); // ls may still run: the terminal takes keys at any time
      input.type('wd\r');
      assert.deepEqual(sent, ['ls\r', 'p', 'wd\r']);
    });

    test('a click after a line typed early, or by hand, waits for that line to end', () => {
      const { sent, input } = setup();
      input.type('ls\r');
      input.run('make test');
      input.output();
      input.atPrompt();
      assert.deepEqual(sent, ['ls\r']);
      input.atPrompt();
      assert.deepEqual(sent, ['ls\r', '[make test]']);
      input.atPrompt();
      input.type('sleep 1\r');
      input.run('make test');
      assert.equal(sent.length, 3);
      input.atPrompt();
      assert.equal(sent.length, 4);
    });

    test('a click after half a line does not wait: the command clears it', () => {
      const { sent, input } = setup();
      input.type('ec');
      input.run('make test');
      input.output();
      input.atPrompt();
      assert.deepEqual(sent, ['ec', '[make test]']);
    });

    test('a shell that never asks where the cursor is (it does not when keys are waiting) gets them a moment later', () => {
      const { timers, sent, input } = setup();
      input.run('make test');
      timers.advance(5000);
      assert.deepEqual(sent, [], 'not before the shell printed anything');
      input.output();
      timers.advance(900);
      input.output(); // still printing
      timers.advance(900);
      assert.deepEqual(sent, []);
      timers.advance(200);
      assert.deepEqual(sent, ['[make test]']);
      timers.advance(5000);
      assert.equal(sent.length, 1);
      input.run('ls'); // no prompt was seen after make test
      timers.advance(1000);
      assert.deepEqual(sent, ['[make test]', '[ls]']);
    });

    test('but not while a program runs: it would take the keys as its own input', () => {
      const { timers, sent, shell, input } = setup();
      input.run('make test');
      shell.idle = false;
      input.output();
      timers.advance(5000);
      assert.deepEqual(sent, []);
      shell.idle = true;
      input.output(); // the prompt after it
      timers.advance(1000);
      assert.deepEqual(sent, ['[make test]']);
    });

    test('when the shell is gone, keys wait for the first prompt of the next one', () => {
      const { timers, sent, input } = setup();
      input.output();
      input.atPrompt();
      input.shellGone();
      input.type('ls\r');
      input.run('make test');
      timers.advance(5000);
      assert.deepEqual(sent, []);
      input.output();
      input.atPrompt();
      input.atPrompt();
      assert.deepEqual(sent, ['ls\r', '[make test]']);
    });

    test('what is typed after an early click keeps its order, across the first prompt too', () => {
      const { sent, input } = setup();
      input.run('gcc -o upper upper.c');
      input.type('cat uppe');
      input.output();
      input.atPrompt();
      assert.deepEqual(sent, ['[gcc -o upper upper.c]']);
      input.type('r.c\r'); // while gcc runs
      assert.deepEqual(sent, ['[gcc -o upper upper.c]', 'cat uppe', 'r.c\r']);
    });

    test('a command that waits does not clear a line typed after the click', () => {
      const { timers, sent, input } = setup();
      input.output();
      input.atPrompt();
      input.run('gcc -o upper upper.c');
      input.run('./upper hello');
      input.type('echo mi'); // while gcc runs, so the shell asks for no cursor position
      input.output();
      timers.advance(5000);
      assert.deepEqual(sent, ['[gcc -o upper upper.c]', 'echo mi']);
      input.type('ne\r');
      input.output();
      input.atPrompt();
      assert.deepEqual(sent.slice(2), ['ne\r', '[./upper hello]']);
    });

    test('a click after a line and a half typed early: the line runs, then the command clears the half', () => {
      // The shell asks for no cursor position after the first line: keys are waiting.
      for (const early of ['echo one\recho tw', '\r\x1b[6~']) {
        const { timers, sent, input } = setup();
        input.type(early);
        input.run('make test');
        input.output();
        input.atPrompt();
        assert.deepEqual(sent, [early]);
        input.output();
        timers.advance(1000);
        assert.deepEqual(sent, [early, '[make test]']);
      }
    });

    test('a key that types nothing holds no waiting command back; what leaves text on the line does', () => {
      const after = (...keys) => {
        const { timers, sent, input } = setup();
        input.output();
        input.atPrompt();
        input.run('gcc -o upper upper.c');
        input.run('./upper hello');
        for (const key of keys) input.type(key);
        input.output();
        timers.advance(1000);
        return sent.at(-1) === '[./upper hello]';
      };
      // Space, Tab, Backspace, Page Down, Down, End (both forms), Esc.
      for (const key of [' ', '\t', '\x7f', '\x1b[6~', '\x1b[B', '\x1b[F', '\x1bOF', '\x1b']) {
        assert.equal(after(key), true, JSON.stringify(key));
      }
      assert.equal(after('\x1b[A'), false, 'Up brings a line back');
      assert.equal(after('echo mi', '\x1b[D', ' '), false, 'a half line stays one');
      for (const end of ['\r', '\x03', '\x15']) assert.equal(after('echo mi', end), true, JSON.stringify(end));
      assert.equal(after('ls\recho mi'), false, 'pasted: a line and a half');
    });

    test('what is typed into an open page is no half line: the page clicked next comes', () => {
      const { timers, sent, shell, input } = setup();
      input.output();
      input.atPrompt();
      input.run('man 2 open');
      shell.inProgram = true;
      input.output();
      input.run('man 2 read');
      input.type('q');
      input.type('q'); // read by the shell: it asks for no cursor position
      shell.inProgram = false;
      input.output();
      timers.advance(1000);
      assert.deepEqual(sent, ['[man 2 open]', 'q', 'q', '[man 2 read]']);
    });

    test('a click after the shell is gone waits for the next one', () => {
      const { sent, input } = setup();
      input.output();
      input.atPrompt();
      input.shellGone();
      input.run('make test');
      assert.deepEqual(sent, []);
      input.output();
      input.atPrompt();
      assert.deepEqual(sent, ['[make test]']);
    });

    test('waits() says whether a clicked command waits: an open manual page is closed for it', () => {
      const { input } = setup();
      input.type('ls\r');
      assert.equal(input.waits(), false, 'typed, not clicked');
      input.run('make test');
      assert.equal(input.waits(), true);
      input.output();
      input.atPrompt();
      input.atPrompt();
      assert.equal(input.waits(), false);
      input.run('man 2 open');
      assert.equal(input.waits(), true, 'make test may still run');
    });

    test('cancel forgets them', () => {
      const { timers, sent, input } = setup();
      input.run('make test');
      input.output();
      input.cancel();
      timers.advance(5000);
      input.atPrompt();
      assert.deepEqual(sent, []);
    });

    test('the sign of a prompt is the answer to "where is the cursor?", no other', () => {
      assert.equal(isCursorReport('\x1b[24;3R'), true);
      for (const data of ['\x1b[?1;2c', '\x1b[I', '\x1b[A', 'R', 'ls\r']) assert.equal(isCursorReport(data), false);
    });
  });

  describe('Esc and then Tab moves focus out of the terminal', () => {
    const down = (key, mods = {}) => ({ type: 'keydown', key, shiftKey: false, ctrlKey: false, altKey: false,
      metaKey: false, ...mods });
    const up = (key) => ({ ...down(key), type: 'keyup' });

    test('Tab alone goes to the shell (completion)', () => {
      const handle = createFocusEscape();
      assert.equal(handle(down('Tab')), true);
      assert.equal(handle(down('Tab')), true);
    });

    test('Esc goes to the shell; the Tab right after it leaves the terminal', () => {
      const handle = createFocusEscape();
      assert.equal(handle(down('Escape')), true);
      assert.equal(handle(up('Escape')), true);
      assert.equal(handle(down('Tab')), false);
      assert.equal(handle(down('Tab')), true, 'only the first Tab after Esc');
    });

    test('Shift+Tab after Esc leaves backwards; pressing Shift does not cancel it', () => {
      const handle = createFocusEscape();
      handle(down('Escape'));
      assert.equal(handle(down('Shift', { shiftKey: true })), true);
      assert.equal(handle(down('Tab', { shiftKey: true })), false);
    });

    test('another key between Esc and Tab cancels it (vi, Esc-sequences)', () => {
      const handle = createFocusEscape();
      handle(down('Escape'));
      assert.equal(handle(down('a')), true);
      assert.equal(handle(down('Tab')), true);
      handle(down('Escape'));
      assert.equal(handle(down('Tab', { ctrlKey: true })), true);
    });

    test('Esc reaches the shell only when it should (a program like vi runs)', () => {
      // busybox's prompt reads a lone ESC as the start of a key sequence and
      // throws away the next burst of input (a paste, a typed command).
      let program = false;
      const handle = createFocusEscape(() => program);
      assert.equal(handle(down('Escape')), false, 'kept from the idle prompt');
      assert.equal(handle(down('Tab')), false, 'and still arms the way out');
      program = true;
      assert.equal(handle(down('Escape')), true, 'vi gets it');
      assert.equal(handle(down('Tab')), false);
    });

    test('a learner who only tabs through the page passes the terminal', () => {
      // Tab moved focus here: its keydown went to the element before, and
      // only its keyup comes here.
      const handle = createFocusEscape();
      assert.equal(handle(up('Tab')), true);
      assert.equal(handle(down('Tab')), false);
    });

    test('and backwards, with Shift held or pressed again', () => {
      const handle = createFocusEscape();
      handle(up('Tab'));
      handle(up('Shift'));
      assert.equal(handle(down('Shift', { shiftKey: true })), true);
      assert.equal(handle(down('Tab', { shiftKey: true })), false);
    });

    test('every time: the Tab that left is not remembered as held', () => {
      const handle = createFocusEscape();
      handle(up('Tab'));
      assert.equal(handle(down('Tab')), false); // its keyup goes to the next element
      handle(up('Tab')); // back again
      assert.equal(handle(down('Tab')), false);
    });

    test('coming back with Alt+Tab or Ctrl+Tab is not tabbing through the page', () => {
      for (const mod of ['altKey', 'ctrlKey', 'metaKey']) {
        const handle = createFocusEscape();
        handle(down('l'));
        handle({ ...up('Tab'), [mod]: true });
        assert.equal(handle(down('Tab')), true, mod);
      }
    });

    test('once something was typed, Tab completes again', () => {
      const handle = createFocusEscape();
      handle(up('Tab'));
      assert.equal(handle(down('l')), true);
      assert.equal(handle(up('l')), true);
      assert.equal(handle(down('Tab')), true);
      assert.equal(handle(up('Tab')), true, 'the keyup of a Tab typed here');
      assert.equal(handle(down('Tab')), true, 'a second Tab lists the completions');
    });

    test('the terminal says how to leave it', () => {
      assert.match(KEYS_NOTE, /Esc/);
      assert.match(KEYS_NOTE, /Tab/);
      assert.match(KEYS_NOTE, /leave the terminal/);
    });

    test('the note is short enough for one line under a narrow terminal', () => {
      assert.ok(KEYS_NOTE.length <= 64, `${KEYS_NOTE.length} characters`);
    });
  });

  describe('a terminal size reaches the guest at most once in a while, and the last one always', () => {
    test('a burst of sizes sends the last one, once', () => {
      const timers = fakeTimers();
      const sent = [];
      const send = lastWithin((cols, rows) => sent.push([cols, rows]), 100, timers);
      send(80, 20);
      send(80, 21);
      send(80, 22);
      assert.deepEqual(sent, []);
      timers.advance(100);
      assert.deepEqual(sent, [[80, 22]]);
      timers.advance(500);
      assert.deepEqual(sent, [[80, 22]]);
    });

    test('a long drag sends a size every interval, not every frame', () => {
      const timers = fakeTimers();
      const sent = [];
      const send = lastWithin((rows) => sent.push(rows), 100, timers);
      for (let rows = 10; rows < 40; rows++) {
        send(rows);
        timers.advance(16);
      }
      timers.advance(100);
      assert.ok(sent.length <= 6, `${sent.length} sizes sent`);
      assert.equal(sent.at(-1), 39);
    });

    test('cancel drops a size not yet sent', () => {
      const timers = fakeTimers();
      const sent = [];
      const send = lastWithin((rows) => sent.push(rows), 100, timers);
      send(5);
      send.cancel();
      timers.advance(200);
      assert.deepEqual(sent, []);
    });
  });
});
