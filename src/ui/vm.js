// One Linux VM for the whole app, created by the first page that needs it,
// plus the status chip shown in the head of the exercise's results.
import { LinuxVM } from '../vm/client.js';
import { h } from './dom.js';
import { vmStatusText } from './format.js';
import { beforeUnloadNeeded, heldFor } from './shell-text.js';

const VM_EVENTS = ['shellOutput', 'shellExit', 'fileChanged', 'foreground', 'pause', 'rebooted', 'unread'];
// The status says so when Linux, already running, waits this long for its
// files. Between two files the wait stops for a moment.
const LOADING_MS = 700;
const BETWEEN_FILES_MS = 300;

/** Whether this browser can run the emulator (WebAssembly in a Web Worker). */
export function browserCanRunVM(g = globalThis) {
  return typeof g.WebAssembly === 'object' && g.WebAssembly !== null && typeof g.Worker === 'function';
}

/**
 *   createVM:   factory for the LinuxVM (tests)
 *   supported:  () => boolean, default browserCanRunVM; when false, status
 *               is 'unavailable' and vm() returns null
 *   win:        where the beforeunload listener goes (tests), default window
 *   timers:     setTimeout and clearTimeout (tests)
 */
export function createVmController({
  createVM,
  supported = createVM ? () => true : browserCanRunVM,
  win = globalThis.window,
  timers = globalThis,
} = {}) {
  let vm = null;
  const usage = { used: false };
  let status = 'idle';
  let loadedBytes = 0;
  let startedAt = 0;
  let readyAt = 0;
  const listeners = new Set();
  const events = new Map(); // event name -> Set of listeners (see ctrl.on)

  const emit = () => {
    for (const fn of listeners) {
      try {
        fn(ctrl.state());
      } catch (err) {
        console.error(err);
      }
    }
  };

  // The first gcc or man of a visit is downloaded first, and until then the
  // terminal shows nothing.
  let loadingFiles = false;
  const showLoading = heldFor(LOADING_MS, (held) => {
    loadingFiles = held;
    emit();
  }, timers);
  let betweenFiles = null;
  const setDownloading = (active) => {
    timers.clearTimeout(betweenFiles);
    if (active) showLoading(true);
    else betweenFiles = timers.setTimeout(() => showLoading(false), BETWEEN_FILES_MS);
  };

  function get() {
    if (vm) return vm;
    if (status === 'unavailable') return null;
    if (!supported()) {
      status = 'unavailable';
      emit();
      return null;
    }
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
    vm.onDownloading = setDownloading;
    for (const event of VM_EVENTS) {
      vm[`on${event[0].toUpperCase()}${event.slice(1)}`] = (arg) => {
        for (const fn of events.get(event) ?? []) {
          try {
            fn(arg);
          } catch (err) {
            console.error(err);
          }
        }
      };
    }
    return vm;
  }

  // Files made in the guest outlive any one exercise page but not the tab.
  const onBeforeUnload = (event) => {
    if (!beforeUnloadNeeded(usage)) return;
    event.preventDefault();
    event.returnValue = ''; // older Safari and Firefox
  };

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
    /**
     * What subscribe()'s listeners get. loadingFiles: a program in Linux
     * waits for files that are not downloaded yet.
     */
    state() {
      const seconds = startedAt ? ((readyAt > startedAt ? readyAt : performance.now()) - startedAt) / 1000 : 0;
      return { status, loadedBytes, loadingFiles, seconds, bootSeconds: readyAt > startedAt ? seconds : null };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /**
     * Listen to one of the VM's shell and file events: shellOutput,
     * shellExit, fileChanged, foreground, pause, rebooted, unread (the
     * LinuxVM callbacks of the same names). Returns an unsubscribe function.
     */
    on(event, fn) {
      if (!events.has(event)) events.set(event, new Set());
      events.get(event).add(fn);
      return () => events.get(event).delete(fn);
    },
    /**
     * The learner used the terminal (typed into it or changed a file in the
     * guest): from now on leaving the tab asks first ("Leave site?"). The
     * listener stays for the tab's life, whatever page is shown.
     */
    markUsed() {
      if (usage.used) return;
      usage.used = true;
      win?.addEventListener('beforeunload', onBeforeUnload);
    },
    used: () => usage.used,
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
  // Screen readers can read the coarse state, not every timer tick. Only
  // failures are announced: the run itself announces "Running the tests."
  // and its result, so "running tests" and "ready" would be noise.
  const sr = h('span', { class: 'visually-hidden' });
  const alert = h('span', { class: 'visually-hidden', role: 'status' });
  const el = h('span', { class: 'vm-chip' }, dot, text, sr, alert);
  let timer = null;
  const render = () => {
    const st = ctrl.state();
    el.dataset.state = st.status === 'ready' && st.loadingFiles ? 'loading' : st.status;
    const label = vmStatusText(st.status, st);
    text.textContent = label;
    const coarse = { loading: 'Linux: downloading...', booting: 'Linux: booting...' }[st.status] ?? label;
    if (sr.textContent !== coarse) sr.textContent = coarse;
    const failure = st.status === 'crashed' || st.status === 'unavailable' ? label : '';
    if (alert.textContent !== failure) alert.textContent = failure;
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
