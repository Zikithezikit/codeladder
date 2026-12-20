// Optional raw view of the Linux console (boot messages and the job
// protocol), behind a toggle. Read-only: the console belongs to the
// CodeLadder agent, which only understands RUN and PING.
import { h, icon } from './dom.js';

const MAX_CHARS = 200_000;

/** Make console text printable: protocol separators become visible marks. */
export function printable(text) {
  return String(text)
    .replace(/\r\n/g, '\n')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '') // ANSI escapes
    .replace(/\x1e/g, '␞')
    .replace(/\x1f/g, '␟')
    .replace(/[\x00-\x08\x0b-\x0c\x0e-\x1a\x1c\x1d\x7f]/g, '');
}

export function createTerminal(vmCtrl) {
  const pre = h('pre', { class: 'terminal-output', tabindex: '0', 'aria-label': 'Linux console output' });
  const panel = h('section', { class: 'terminal', hidden: true, 'aria-label': 'Linux console' },
    h('p', { class: 'muted small terminal-note' },
      'The raw console of the Linux machine running in this tab: boot messages and the test runs. ',
      'Lines starting with ␞ are the protocol between this page and Linux.'),
    pre);
  let unsubscribe = null;
  let text = '';
  let pending = '';
  let frame = 0;

  const flush = () => {
    frame = 0;
    text += pending;
    pending = '';
    if (text.length > MAX_CHARS) text = text.slice(text.length - MAX_CHARS);
    const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8;
    pre.textContent = text;
    if (atBottom) pre.scrollTop = pre.scrollHeight;
  };
  const onData = (data) => {
    pending += printable(typeof data === 'string' ? data : new TextDecoder().decode(data));
    if (!frame) frame = requestAnimationFrame(flush);
  };

  const toggle = h('button', {
    type: 'button',
    class: 'button button-quiet terminal-toggle',
    'aria-expanded': 'false',
    onclick: () => {
      const open = panel.hidden;
      panel.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.querySelector('.label').textContent = open ? 'Hide console' : 'Console';
      if (open && !unsubscribe) {
        text = printable(vmCtrl.bootLog());
        pre.textContent = text;
        unsubscribe = vmCtrl.terminal(onData);
      }
      if (open) pre.scrollTop = pre.scrollHeight;
    },
  }, icon('terminal'), h('span', { class: 'label' }, 'Console'));

  return {
    toggle,
    panel,
    dispose() {
      if (unsubscribe) unsubscribe();
      if (frame) cancelAnimationFrame(frame);
    },
  };
}
