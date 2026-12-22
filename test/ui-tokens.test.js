// The color tokens in src/styles/tokens.css meet WCAG 2.2 AA in both
// themes and on both sides of the boundary: text 4.5:1 on every ground it
// is used on, focus rings, scroll bars and the boundary 3:1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const CSS = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The custom properties declared in the block that starts at `at`. */
function declarations(at) {
  const open = CSS.indexOf('{', at);
  let depth = 1;
  let i = open + 1;
  while (depth) {
    if (CSS[i] === '{') depth++;
    else if (CSS[i] === '}') depth--;
    i++;
  }
  const body = CSS.slice(open + 1, i - 1);
  return Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

/** The blocks of a selector outside and inside the dark-theme media query. */
function blocks(selector) {
  const dark = CSS.indexOf('@media (prefers-color-scheme: dark)');
  assert.ok(dark > 0, 'a dark theme');
  const re = new RegExp(`(^|[\\s,}])${selector.replace('.', '\\.')}\\s*\\{`, 'g');
  const light = [];
  const inDark = [];
  for (const m of CSS.matchAll(re)) (m.index > dark ? inDark : light).push(declarations(m.index));
  return { light: Object.assign({}, ...light), dark: Object.assign({}, ...inDark) };
}

const root = blocks(':root');
const kernel = blocks('.kernel');

/** The tokens in effect in a theme and scope, as {name: value}. */
function scope(theme, side) {
  const layers = [root.light];
  if (theme === 'dark') layers.push(root.dark);
  if (side === 'kernel') layers.push(kernel.light);
  if (side === 'kernel' && theme === 'dark') layers.push(kernel.dark);
  return Object.assign({}, ...layers);
}

/** A token's color as [r, g, b], following var() references. */
function color(tokens, name, seen = new Set()) {
  assert.ok(!seen.has(name), `${name} refers to itself`);
  seen.add(name);
  const value = tokens[name];
  assert.ok(value, `${name} is defined`);
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  if (ref) return color(tokens, ref[1], seen);
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  assert.ok(hex, `${name} is a six-digit hex color or a var() (got ${value})`);
  return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16));
}

function luminance([r, g, b]) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Text colors, each read on the ground of its side and the raised ground.
const TEXT = ['--ink', '--muted', '--link', '--ok', '--bad', '--warn',
  '--tok-keyword', '--tok-type', '--tok-string', '--tok-number', '--tok-comment',
  '--tok-def', '--tok-macro', '--tok-property', '--tok-atom'];
const GROUNDS = ['--ground', '--ground-2'];

for (const theme of ['light', 'dark']) {
  for (const side of ['user', 'kernel']) {
    test(`${theme} theme, ${side} side: text has 4.5:1 on its grounds`, () => {
      const tokens = scope(theme, side);
      const failures = [];
      for (const fg of TEXT) {
        for (const bg of GROUNDS) {
          const ratio = contrast(color(tokens, fg), color(tokens, bg));
          if (ratio < 4.5) failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)}`);
        }
      }
      assert.deepEqual(failures, []);
    });

    test(`${theme} theme, ${side} side: the focus ring and scroll bars have 3:1 on its grounds`, () => {
      const tokens = scope(theme, side);
      for (const fg of ['--focus', '--scrollbar']) {
        for (const bg of GROUNDS) {
          const ratio = contrast(color(tokens, fg), color(tokens, bg));
          assert.ok(ratio >= 3, `${fg} on ${bg}: ${ratio.toFixed(2)}`);
        }
      }
    });
  }

  test(`${theme} theme: the boundary stands out from petrol, and text on it is legible`, () => {
    const tokens = scope(theme, 'user');
    for (const bg of ['--kernel', '--kernel-2']) {
      const ratio = contrast(color(tokens, '--line'), color(tokens, bg));
      assert.ok(ratio >= 3, `--line on ${bg}: ${ratio.toFixed(2)}`);
    }
    assert.ok(contrast(color(tokens, '--on-line'), color(tokens, '--line')) >= 4.5, '--on-line on --line');
  });
}

// The terminal (src/ui/terminal-theme.js) is Linux's side: every ANSI color
// a program may write in is read on its ground, except black, which
// programs use as a ground themselves, so the text on it is read instead.
const TERM_TEXT = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].flatMap((name) => [
  `--term-${name}`, `--term-bright-${name}`]).concat('--term-bright-black');

for (const theme of ['light', 'dark']) {
  test(`${theme} theme: the terminal's colors have 4.5:1 on petrol`, () => {
    const tokens = scope(theme, 'kernel');
    const failures = [];
    for (const fg of TERM_TEXT) {
      const ratio = contrast(color(tokens, fg), color(tokens, '--ground'));
      if (ratio < 4.5) failures.push(`${fg}: ${ratio.toFixed(2)}`);
    }
    for (const bg of ['--term-black', '--term-selection']) {
      const ratio = contrast(color(tokens, '--ink'), color(tokens, bg));
      if (ratio < 4.5) failures.push(`--ink on ${bg}: ${ratio.toFixed(2)}`);
    }
    assert.deepEqual(failures, []);
  });

  test(`${theme} theme: the terminal's cursor stands out from petrol`, () => {
    const tokens = scope(theme, 'kernel');
    assert.ok(contrast(color(tokens, '--line'), color(tokens, '--ground')) >= 3);
    assert.ok(contrast(color(tokens, '--on-line'), color(tokens, '--line')) >= 4.5);
  });
}

test('the kernel scope paints petrol: its grounds are the kernel tokens', () => {
  for (const theme of ['light', 'dark']) {
    const tokens = scope(theme, 'kernel');
    assert.deepEqual(color(tokens, '--ground'), color(tokens, '--kernel'));
    assert.deepEqual(color(tokens, '--ground-2'), color(tokens, '--kernel-2'));
    assert.deepEqual(color(tokens, '--ink'), color(tokens, '--kernel-ink'));
    assert.deepEqual(color(tokens, '--muted'), color(tokens, '--kernel-muted'));
  }
});

test('the spec values of the shared tokens', () => {
  const want = {
    light: { '--user': '#ffffff', '--user-2': '#eff3f2', '--ink': '#10262b', '--muted': '#4d6267', '--rule': '#cfd9d8',
      '--kernel': '#0e3b43', '--kernel-2': '#174d57', '--kernel-ink': '#eaf5f3', '--kernel-muted': '#a9cfcf',
      '--line': '#ffc400', '--on-line': '#10262b', '--link': '#0a5a6b' },
    dark: { '--user': '#1b2426', '--user-2': '#243033', '--ink': '#eef3f2', '--muted': '#a9b8b8', '--rule': '#36464a',
      '--kernel': '#082a31', '--kernel-2': '#0f3a43', '--kernel-ink': '#e4f1ef', '--kernel-muted': '#9cc3c4',
      '--line': '#ffc400', '--on-line': '#10262b', '--link': '#8fd0dc' },
  };
  for (const theme of ['light', 'dark']) {
    const tokens = scope(theme, 'user');
    for (const [name, value] of Object.entries(want[theme])) {
      assert.equal(color(tokens, name).map((c) => c.toString(16).padStart(2, '0')).join(''), value.slice(1), `${theme} ${name}`);
    }
  }
});
