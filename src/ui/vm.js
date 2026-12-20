// One Linux VM for the whole app, created on the first exercise page, plus
// the status chip shown in the exercise toolbar.
import { LinuxVM } from '../vm/client.js';
import { h } from './dom.js';
import { vmStatusText } from './format.js';

export function createVmController({ createVM } = {}) {
  let vm = null;
  let status = 'idle';
  let loadedBytes = 0;
  let startedAt = 0;
  let readyAt = 0;
  const listeners = new Set();

  const emit = () => {
    for (const fn of listeners) {
      try {
        fn(ctrl.state());
      } catch (err) {
        console.error(err);
      }
    }
  };

  function get() {
    if (vm) return vm;
    try {
      vm = createVM
        ? createVM()
        : new LinuxVM({ base: new URL('linux/', document.baseURI).href });
    } catch (err) {
      console.error(err);
      status = 'unavailable';
      emit();
      return null;
    }
    vm.onStatus = (s) => {
      if ((s === 'loading' || s === 'booting') && (status === 'idle' || status === 'crashed' || status === 'ready')) {
        startedAt = performance.now();
        loadedBytes = 0;
      }
      if (s === 'ready' && status !== 'busy') readyAt = performance.now();
      status = s;
      emit();
    };
    vm.onProgress = (p) => {
      loadedBytes = p?.loadedBytes ?? loadedBytes;
      emit();
    };
    return vm;
  }

  const ctrl = {
    /** The LinuxVM (created on first use), or null if it cannot be created. */
    vm: get,
    /** Start booting in the background (idempotent). */
    warmUp() {
      const machine = get();
      if (!machine) return;
      if (status === 'idle' || status === 'crashed') {
        startedAt = performance.now();
        machine.boot().catch((err) => console.warn('Linux boot failed', err));
      }
    },
    state() {
      const seconds = startedAt ? ((readyAt > startedAt ? readyAt : performance.now()) - startedAt) / 1000 : 0;
      return { status, loadedBytes, seconds, bootSeconds: readyAt > startedAt ? seconds : null };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Raw console, for the optional terminal view. */
    terminal(onData) {
      const machine = get();
      return machine?.terminal ? machine.terminal(onData) : () => {};
    },
    bootLog() {
      return Array.isArray(vm?.log) ? vm.log.join('') : '';
    },
  };
  return ctrl;
}

/**
 * The "Linux: booting... 2.1 s" chip. Returns {el, dispose}.
 * Updates on VM events and every 100 ms while loading or booting.
 */
export function vmChip(ctrl) {
  const text = h('span', { class: 'vm-chip-text', 'aria-hidden': 'true' });
  const dot = h('span', { class: 'vm-chip-dot', 'aria-hidden': 'true' });
  // Screen readers get the coarse state only, not every timer tick.
  const sr = h('span', { class: 'visually-hidden', role: 'status' });
  const el = h('span', { class: 'vm-chip' }, dot, text, sr);
  let timer = null;
  const render = () => {
    const st = ctrl.state();
    el.dataset.state = st.status;
    const label = vmStatusText(st.status, st);
    text.textContent = label;
    const coarse = { loading: 'Linux: downloading...', booting: 'Linux: booting...' }[st.status] ?? label;
    if (sr.textContent !== coarse) sr.textContent = coarse;
    if (st.status === 'ready' && st.bootSeconds) el.title = `Linux booted in ${st.bootSeconds.toFixed(1)} s`;
    else el.removeAttribute('title');
    const ticking = st.status === 'loading' || st.status === 'booting';
    if (ticking && !timer) timer = setInterval(render, 100);
    if (!ticking && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
  const unsubscribe = ctrl.subscribe(render);
  render();
  return {
    el,
    dispose() {
      unsubscribe();
      if (timer) clearInterval(timer);
    },
  };
}
