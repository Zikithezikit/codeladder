// Tests for the terminal's colors and font (src/ui/terminal-theme.js).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { THEME_TOKENS, fontStack, settleWithin, terminalTheme } from '../src/ui/terminal-theme.js';

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
const TOKENS_CSS = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');

describe('terminal theme', () => {
  test('every ANSI color, normal and bright, comes from a token', () => {
    for (const name of ANSI) {
      const bright = `bright${name[0].toUpperCase()}${name.slice(1)}`;
      assert.ok(THEME_TOKENS[name], name);
      assert.ok(THEME_TOKENS[bright], bright);
    }
  });

  test('the terminal is Linux\'s side: its ground and text are the side\'s, the cursor is the yellow line', () => {
    assert.equal(THEME_TOKENS.background, '--ground');
    assert.equal(THEME_TOKENS.foreground, '--ink');
    assert.equal(THEME_TOKENS.cursor, '--line');
    assert.equal(THEME_TOKENS.cursorAccent, '--on-line');
  });

  test('every token it reads is declared in the stylesheet', () => {
    for (const token of Object.values(THEME_TOKENS)) {
      assert.match(TOKENS_CSS, new RegExp(`${token}\\s*:`), token);
    }
  });

  test('a theme from the computed tokens; values are trimmed, missing ones left to xterm.js', () => {
    const values = { '--ground': ' #0e3b43', '--ink': '#eaf5f3 ', '--term-red': '#ff9f97' };
    const theme = terminalTheme((name) => values[name] ?? '');
    assert.equal(theme.background, '#0e3b43');
    assert.equal(theme.foreground, '#eaf5f3');
    assert.equal(theme.red, '#ff9f97');
    assert.equal('green' in theme, false);
  });
});

describe('terminal font', () => {
  const STACK = '"Atkinson Hyperlegible Mono Variable", ui-monospace, "Cascadia Mono", monospace';

  test('the webfont first, and the stack without it while it is not there', () => {
    assert.deepEqual(fontStack(STACK), {
      first: '"Atkinson Hyperlegible Mono Variable"',
      all: STACK,
      fallback: 'ui-monospace, "Cascadia Mono", monospace',
    });
  });

  test('a stack read from CSS may come with spaces around it', () => {
    assert.equal(fontStack(`  ${STACK} `).all, STACK);
  });

  test('a stack of one family falls back to monospace', () => {
    assert.equal(fontStack('"X Mono"').fallback, 'monospace');
    assert.equal(fontStack('').all, 'monospace');
  });

  describe('waiting for the font, for a short while', () => {
    const neverTimer = { setTimeout: () => 0, clearTimeout() {} };
    const nowTimer = { setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {} };

    test('true once the font is loaded', async () => {
      assert.equal(await settleWithin(Promise.resolve(), 1000, neverTimer), true);
    });

    test('false when it fails to load', async () => {
      assert.equal(await settleWithin(Promise.reject(new Error('404')), 1000, neverTimer), false);
    });

    test('false when it takes too long', async () => {
      assert.equal(await settleWithin(new Promise(() => {}), 1000, nowTimer), false);
    });

    test('false without a font loading API', async () => {
      assert.equal(await settleWithin(undefined, 1000, neverTimer), false);
    });
  });
});
