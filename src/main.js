// CodeLadder app entry: router, shared state, service worker.
import { createProgress } from './progress.js';
import { h } from './ui/dom.js';
import { renderExercise } from './ui/exercise.js';
import { parseRoute } from './ui/format.js';
import { renderHome } from './ui/home.js';
import { renderAbout, renderLocal, renderNotFound } from './ui/pages.js';
import { createVmController } from './ui/vm.js';

/* global __DEV__ */
const DEV = typeof __DEV__ !== 'undefined' && __DEV__;

const ctx = {
  progress: createProgress(),
  vm: createVmController(),
};

const main = document.getElementById('main');
let cleanup = null;
let renderToken = 0;

function setActiveNav(name) {
  for (const a of document.querySelectorAll('.site-nav a')) {
    if (a.dataset.route === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

async function route() {
  const token = ++renderToken;
  if (cleanup) {
    try {
      cleanup();
    } catch (err) {
      console.error(err);
    }
    cleanup = null;
  }
  const r = parseRoute(location.hash);
  setActiveNav(r.name === 'exercise' ? 'home' : r.name);
  document.body.dataset.route = r.name;
  const view = h('div', { class: 'view' });
  main.replaceChildren(view);
  try {
    let result;
    if (r.name === 'home') result = await renderHome(view, ctx);
    else if (r.name === 'exercise') result = await renderExercise(view, r.slug, ctx);
    else if (r.name === 'about') result = renderAbout(view, ctx);
    else if (r.name === 'local') result = await renderLocal(view, ctx);
    else result = renderNotFound(view);
    if (token !== renderToken) {
      // A newer navigation started while this one was loading.
      if (typeof result === 'function') result();
      return;
    }
    if (typeof result === 'function') cleanup = result;
  } catch (err) {
    console.error(err);
    if (token !== renderToken) return;
    view.replaceChildren(h('section', { class: 'page narrow' },
      h('h1', null, 'Something went wrong loading this page'),
      h('p', null, 'Check your connection and reload the page.'),
      h('pre', { class: 'muted small' }, String(err?.message ?? err))));
  }
  // Move focus to the new content for keyboard and screen reader users,
  // except on the first load.
  if (route.loaded) {
    const heading = main.querySelector('h1');
    if (heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus({ preventScroll: true });
    }
    window.scrollTo(0, 0);
  }
  route.loaded = true;
}

window.addEventListener('hashchange', route);
window.addEventListener('pagehide', () => ctx.progress.flush());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') ctx.progress.flush();
});
route();

if ('serviceWorker' in navigator) {
  if (DEV) {
    // Development builds change all the time: do not cache them.
    navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()));
  } else {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register(new URL('sw.js', document.baseURI)).catch((err) => {
        console.warn('service worker registration failed', err);
      });
    });
  }
}
