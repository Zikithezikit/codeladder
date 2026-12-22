// The terminal's colors and font (src/ui/shell.js), kept apart so tests can
// load them without xterm.js. The colors are CSS custom properties of
// Linux's side (src/styles/tokens.css), read where the terminal is, so the
// theme follows the system's and its contrast is tested with the rest.

export const TERMINAL_FONT_SIZE = 14;
export const TERMINAL_LINE_HEIGHT = 1.2;
/** How long the terminal waits for its webfont before it opens with the fallback. */
export const FONT_WAIT_MS = 1000;

/** xterm.js theme keys and the tokens they come from. */
export const THEME_TOKENS = {
  background: '--ground',
  foreground: '--ink',
  cursor: '--line',
  cursorAccent: '--on-line',
  selectionBackground: '--term-selection',
  selectionInactiveBackground: '--term-selection',
  scrollbarSliderBackground: '--term-scrollbar',
  scrollbarSliderHoverBackground: '--term-scrollbar-hover',
  scrollbarSliderActiveBackground: '--term-scrollbar-hover',
  black: '--term-black',
  red: '--term-red',
  green: '--term-green',
  yellow: '--term-yellow',
  blue: '--term-blue',
  magenta: '--term-magenta',
  cyan: '--term-cyan',
  white: '--term-white',
  brightBlack: '--term-bright-black',
  brightRed: '--term-bright-red',
  brightGreen: '--term-bright-green',
  brightYellow: '--term-bright-yellow',
  brightBlue: '--term-bright-blue',
  brightMagenta: '--term-bright-magenta',
  brightCyan: '--term-bright-cyan',
  brightWhite: '--term-bright-white',
};

/** An xterm.js theme from read(token), e.g. a computed style's getPropertyValue. */
export function terminalTheme(read) {
  const theme = {};
  for (const [key, token] of Object.entries(THEME_TOKENS)) {
    const value = String(read(token) ?? '').trim();
    if (value) theme[key] = value;
  }
  return theme;
}

/** The font stack (--font-mono), its first family, and the rest. */
export function fontStack(stack) {
  const families = String(stack).split(',').map((f) => f.trim()).filter(Boolean);
  if (!families.length) families.push('monospace');
  return {
    first: families[0],
    all: families.join(', '),
    fallback: families.slice(1).join(', ') || 'monospace',
  };
}

/** Resolves true once `loading` does, false if it fails or `ms` pass first. */
export function settleWithin(loading, ms, timers = globalThis) {
  if (!loading) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = timers.setTimeout(() => resolve(false), ms);
    loading.then(
      () => {
        timers.clearTimeout(timer);
        resolve(true);
      },
      () => {
        timers.clearTimeout(timer);
        resolve(false);
      },
    );
  });
}
