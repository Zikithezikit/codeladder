// The workbench's boundary as a splitter (spec: "Exercise"): drag the
// yellow line, or focus it and use the keys in src/ui/boundary.js; Enter
// and the button beside Run tests toggle Linux's side to its most and
// back; a double click puts it back to the default. Only in the workbench
// (src/styles/exercise.css); stacked, the line is only a line.
//
//   const splitter = createSplitter({workspace, editor, linux});
//   runBar.append(splitter.toggle);  // the line is splitter.line
//   splitter.dispose();
//
// The share is set as the grid's two fr rows (--editor-fr, --linux-fr);
// the minimums are the CSS min-block-size of the editor and Linux's side.
import {
  DEFAULT_SHARE, atMost, clampShare, percent, readShare, saveShare, shareForKey, shareFromPointer, shareLimits,
  toggleLabel, toggleShare,
} from './boundary.js';
import { h, icon } from './dom.js';

const WORKBENCH = '(min-width: 1100px) and (min-height: 600px)';

export function createSplitter({ workspace, editor, linux }) {
  let share = readShare() ?? DEFAULT_SHARE;
  let before = null; // the size Enter or the button left, to go back to
  let limits = { min: 0, max: 1 };
  let drag = null; // {id, offset}: the pointer and where on the line it took it

  const line = h('div', { class: 'boundary' });
  const toggleIcon = h('span', { class: 'boundary-toggle-icon' });
  const toggle = h('button', { type: 'button', class: 'button boundary-toggle', 'aria-controls': linux.id }, toggleIcon);
  const wide = window.matchMedia(WORKBENCH);

  const minimum = (el) => parseFloat(getComputedStyle(el).minBlockSize) || 0;

  /** Measure, keep the share within what fits now, and say so. */
  function layout() {
    if (!wide.matches) return;
    const available = editor.getBoundingClientRect().height + linux.getBoundingClientRect().height;
    if (!available) return; // not shown (another step)
    limits = shareLimits(available, minimum(linux), minimum(editor));
    const shown = clampShare(share, limits);
    // Out of 100, so the two always fill the height between them.
    workspace.style.setProperty('--editor-fr', `${(1 - shown) * 100}fr`);
    workspace.style.setProperty('--linux-fr', `${shown * 100}fr`);
    line.setAttribute('aria-valuenow', String(percent(shown)));
    line.setAttribute('aria-valuemin', String(percent(limits.min)));
    line.setAttribute('aria-valuemax', String(percent(limits.max)));
    line.setAttribute('aria-valuetext', `${percent(shown)}%`);
    const label = toggleLabel(shown, limits);
    if (toggle.getAttribute('aria-label') !== label) {
      toggle.setAttribute('aria-label', label);
      toggle.title = label;
      // The line moves the way the chevron points.
      toggleIcon.replaceChildren(icon(atMost(shown, limits) ? 'chevron-down' : 'chevron-up'));
    }
  }

  const shownShare = () => clampShare(share, limits);

  function set(next, { save = true } = {}) {
    share = next;
    if (save) saveShare(next);
    layout();
  }

  /** The workbench makes the line a splitter; stacked, it is only a line. */
  function setMode() {
    if (wide.matches) {
      line.setAttribute('role', 'separator');
      line.setAttribute('aria-orientation', 'horizontal');
      line.setAttribute('aria-controls', linux.id);
      line.setAttribute('aria-label', 'Height of the results and terminal');
      line.tabIndex = 0;
      toggle.hidden = false;
      layout();
    } else {
      for (const name of ['role', 'aria-orientation', 'aria-controls', 'aria-label', 'aria-valuenow',
        'aria-valuemin', 'aria-valuemax', 'aria-valuetext', 'tabindex']) line.removeAttribute(name);
      toggle.hidden = true;
      workspace.style.removeProperty('--editor-fr');
      workspace.style.removeProperty('--linux-fr');
    }
  }

  function flip() {
    const out = toggleShare(shownShare(), limits, before);
    before = out.before;
    set(out.share);
  }

  // ---- pointer: mouse, touch and pen ----
  const center = () => {
    const box = line.getBoundingClientRect();
    return box.top + box.height / 2;
  };
  line.addEventListener('pointerdown', (event) => {
    if (!wide.matches || !event.isPrimary || event.button !== 0) return;
    event.preventDefault(); // no text selection, no focus ring from the mouse
    drag = { id: event.pointerId, offset: event.clientY - center() };
    line.setPointerCapture(event.pointerId);
    workspace.classList.add('is-resizing');
  });
  line.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const top = editor.getBoundingClientRect().top;
    const bottom = linux.getBoundingClientRect().bottom;
    const next = shareFromPointer(event.clientY - drag.offset, top, bottom);
    if (Number.isFinite(next)) set(clampShare(next, limits), { save: false });
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    workspace.classList.remove('is-resizing');
    before = null;
    set(shownShare());
  };
  line.addEventListener('lostpointercapture', endDrag);
  line.addEventListener('pointercancel', endDrag);
  line.addEventListener('dblclick', () => {
    if (!wide.matches) return;
    before = null;
    share = DEFAULT_SHARE;
    saveShare(null);
    layout();
  });

  // ---- keys ----
  line.addEventListener('keydown', (event) => {
    if (!wide.matches || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      flip();
      return;
    }
    const next = shareForKey(event.key, shownShare(), limits);
    if (next === null) return;
    event.preventDefault();
    before = null;
    set(next);
  });

  toggle.addEventListener('click', flip);
  // The mouse leaves the focus where it is, as a drag of the line does: Space
  // in an open manual page scrolls it, and on this button would press it again.
  toggle.addEventListener('mousedown', (event) => event.preventDefault());

  const observer = new ResizeObserver(() => layout());
  observer.observe(workspace);
  wide.addEventListener('change', setMode);
  setMode();

  return {
    line,
    toggle,
    dispose() {
      observer.disconnect();
      wide.removeEventListener('change', setMode);
    },
  };
}
