// Tiny DOM helpers. h('div', {class: 'x', onclick: fn}, child, 'text', [more])
// Attributes: `class`, `dataset`, `style` (object), `on<event>` handlers,
// booleans (true -> present, false/null/undefined -> absent), others as strings.

/** Where the keys are ⌘C and ⌘Z, and Ctrl+C is only the terminal's. */
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs && (typeof attrs !== 'object' || Array.isArray(attrs) || attrs instanceof Node)) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'class') el.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : value;
    else if (name === 'dataset') Object.assign(el.dataset, value);
    else if (name === 'style' && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) el.style.setProperty(k, v);
    } else if (name.startsWith('on') && typeof value === 'function') {
      el.addEventListener(name.slice(2), value);
    } else if (value === true) el.setAttribute(name, '');
    else el.setAttribute(name, String(value));
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(el, child);
    else if (child instanceof Node) el.appendChild(child);
    else el.appendChild(document.createTextNode(String(child)));
  }
  return el;
}

/** Text with `backtick code` -> nodes (mentor hints, unit summaries). */
export function inlineCode(text) {
  const parts = String(text ?? '').split(/(`[^`\n]+`)/);
  return parts.filter(Boolean).map((p) => (p.length > 2 && p.startsWith('`') && p.endsWith('`') ? h('code', null, p.slice(1, -1)) : p));
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

/** Inline SVG icon from a small set (decorative: aria-hidden). */
const ICONS = {
  passed: '<path d="M5 12.5l4.5 4.5L19 7.5" />',
  started: '<circle cx="12" cy="12" r="4" />',
  'not-started': '',
  fail: '<path d="M7 7l10 10M17 7L7 17" />',
  crash: '<path d="M12 6v8M12 17.5v.5" />',
  'not-run': '<path d="M7 12h10" />',
  pass: '<path d="M5 12.5l4.5 4.5L19 7.5" />',
  play: '<path d="M8 5.5v13l10.5-6.5z" />',
  reset: '<path d="M5 12a7 7 0 1 0 2.1-5M5 4.5V9h4.5" />',
  undo: '<path d="M9 5.5L4.5 10 9 14.5M4.5 10H14a5 5 0 0 1 0 10H9" />',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14" />',
  upload: '<path d="M12 20V9M7 13.5l5-5 5 5M5 4.5h14" />',
  timeout: '<circle cx="12" cy="12" r="8" /><path d="M12 8v4.5l3 2" />',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" />',
  'chevron-up': '<path d="M6.5 14.5l5.5-5.5 5.5 5.5" />',
  'chevron-down': '<path d="M6.5 9.5l5.5 5.5 5.5-5.5" />',
  warning: '<path d="M12 4.5l8.5 15h-17z" /><path d="M12 10v4.5M12 17v.3" />',
};

export function icon(name, className = 'icon') {
  const span = document.createElement('span');
  span.className = `${className} ${className}-${name}`;
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ''}</svg>`;
  return span;
}

/** Announce a message to screen readers through the shared live region. */
export function announce(text) {
  const region = document.getElementById('live');
  if (!region) return;
  region.textContent = '';
  setTimeout(() => {
    region.textContent = text;
  }, 30);
}
