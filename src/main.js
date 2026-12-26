// CodeLadder app entry: router, shared state, service worker.
import { STORAGE_KEY, createProgress } from './progress.js';
import { announce, h } from './ui/dom.js';
import { renderExercise } from './ui/exercise.js';
import { inPageAnchor, parseRoute, storageProblemText } from './ui/format.js';
import { renderHome } from './ui/home.js';
import { renderAbout, renderLocal, renderNotFound } from './ui/pages.js';
import { hashChangeDecision, nextIndex } from './ui/router.js';
import { createVmController } from './ui/vm.js';

/* global __DEV__ */
const DEV = typeof __DEV__ !== 'undefined' && __DEV__;

const ctx = {
  progress: createProgress(),
  vm: createVmController(),
};

const main = document.getElementById('main');
const headerSlot = document.getElementById('header-slot');
let cleanup = null;
let renderToken = 0;
// The page shown, if it has a terminal (home, or an exercise with its
// showStep: {name, slug, leaveQuestion}), and the hash and history entry it
// is shown at: a step change keeps the page, leaving it may ask first, and
// cancelling returns to that entry (src/ui/router.js).
let shownPage = null;
let shownHash = location.hash;

const INDEX_KEY = 'codeladderIndex';
/** The index the router gave the current history entry, or undefined. */
function entryIndex() {
  const index = history.state?.[INDEX_KEY];
  return Number.isInteger(index) ? index : undefined;
}
function markEntry(index) {
  const state = history.state && typeof history.state === 'object' ? history.state : {};
  history.replaceState({ ...state, [INDEX_KEY]: index }, '');
}

// Where the reader was on each entry's page when they left it, for Back and
// Forward: how far down the window and an exercise's own column were, and
// the link they left by. The tab keeps them through a reload, which a phone
// does by itself to a tab left in the background for a while.
const PLACES_KEY = 'codeladder:places';
const places = keptPlaces();
let shownIndex = entryIndex() ?? openedIndex();
markEntry(shownIndex);

/**
 * The index of the entry the page opened at, which has none. Chrome gives a
 * tab it dropped in the background back like this: it's the entry shown
 * last. A new visit's entries follow the ones the tab showed before.
 */
function openedIndex() {
  const last = places.get('shown') ?? -1;
  const type = performance.getEntriesByType('navigation')[0]?.type;
  if (type === 'reload' || type === 'back_forward') return Math.max(last, 0);
  places.delete(last + 1); // of an entry this one replaced
  return last + 1;
}

function keptPlaces() {
  try {
    return new Map(JSON.parse(sessionStorage.getItem(PLACES_KEY)));
  } catch {
    return new Map(); // storage is blocked
  }
}

function keepPlaces() {
  notePlace(window.scrollY);
  places.set('shown', shownIndex);
  try {
    sessionStorage.setItem(PLACES_KEY, JSON.stringify([...places]));
  } catch {
    // storage is full or blocked: after a reload, pages open at their top
  }
}

const lessonColumn = () => main.querySelector('.ex-lesson');
const links = () => [...document.querySelectorAll('a[href]')];

function notePlace(top) {
  // Still loading, or it didn't load: an earlier place holds.
  if (!main.querySelector('h1:not([data-failed])')) return;
  const all = links();
  const link = all.indexOf(document.activeElement);
  places.set(shownIndex, { top, column: lessonColumn()?.scrollTop ?? 0, link, href: all[link]?.href });
}

/** The page is shown from its top; take the reader back to their place. */
function returnTo({ top, column, link, href }) {
  window.scrollTo(0, top);
  lessonColumn()?.scrollTo(0, column);
  const left = links()[link];
  if (left?.href === href) left?.focus({ preventScroll: true });
}

function setActiveNav(name) {
  for (const a of document.querySelectorAll('.site-nav a')) {
    if (a.dataset.route === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

/**
 * A lesson's address always names its step ('#/ex/<slug>' is Learn), so
 * Back, Forward and the step links agree.
 */
function nameStep(r) {
  if (r.name === 'exercise') history.replaceState(history.state, '', `#/ex/${r.slug}/${r.step}`);
}

async function route(place) {
  const token = ++renderToken;
  shownPage = null;
  if (cleanup) {
    try {
      cleanup();
    } catch (err) {
      console.error(err);
    }
    cleanup = null;
  }
  // A page opened at an in-page anchor such as #main shows the lessons.
  const anchor = inPageAnchor(location.hash);
  const r = anchor !== null && document.getElementById(anchor) ? { name: 'home' } : parseRoute(location.hash);
  nameStep(r);
  shownHash = location.hash;
  setActiveNav(r.name === 'exercise' ? 'home' : r.name);
  document.body.dataset.route = r.name;
  // Only the exercise page fills the header's slot (index.html).
  headerSlot.replaceChildren();
  const view = h('div', { class: 'view' });
  main.replaceChildren(view);
  try {
    let result;
    if (r.name === 'home') result = await renderHome(view, ctx);
    else if (r.name === 'exercise') result = await renderExercise(view, r.slug, ctx, r.step);
    else if (r.name === 'about') result = renderAbout(view, ctx);
    else if (r.name === 'local') result = await renderLocal(view, ctx);
    else result = renderNotFound(view);
    // The pages with a terminal return themselves.
    const page = result && typeof result === 'object' ? result : null;
    const dispose = page ? page.dispose : result;
    if (token !== renderToken) {
      // A newer navigation started while this one was loading.
      if (typeof dispose === 'function') dispose();
      return;
    }
    shownPage = page;
    if (typeof dispose === 'function') cleanup = dispose;
  } catch (err) {
    console.error(err);
    if (token !== renderToken) return;
    document.body.dataset.route = 'not-found'; // the bar with the site's name and links
    headerSlot.replaceChildren();
    view.replaceChildren(h('section', { class: 'page narrow' },
      h('h1', { dataset: { failed: '' } }, "This page didn't load"),
      h('p', null, 'Check your connection, then reload the page.'),
      h('pre', { class: 'error-detail' }, String(err?.message ?? err))));
  }
  // Move focus to the new content for keyboard and screen reader users,
  // except on the first load.
  if (token > 1) focusTitle();
  if (place) returnTo(place);
}

function focusTitle() {
  const heading = main.querySelector('h1');
  if (heading) {
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  }
  window.scrollTo(0, 0);
}

/** Move focus to an element on the current page (skip link, README anchors). */
function focusAnchor(id) {
  const target = document.getElementById(id);
  if (!target) return false;
  if (!target.matches('a[href], button, input, select, textarea, [tabindex]')) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start' });
  return true;
}

// Links like the "Skip to content" link (#main) point into the page. The
// router owns the hash, so they must not change it: that would replace the
// page with "Page not found".
document.addEventListener('click', (event) => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
  if (!link) return;
  const id = inPageAnchor(link.dataset.section ?? link.getAttribute('href'));
  if (id !== null && focusAnchor(id)) event.preventDefault();
});

// For Back and Forward the browser scrolls between popstate and hashchange.
// Several quick presses may all send popstate first: the reader's place is
// the first one's.
let scrolled = null;
window.addEventListener('popstate', () => {
  if (location.hash === shownHash) { // no hashchange will follow
    // Firefox drops an entry's state when its own address is followed again.
    if (entryIndex() === undefined) markEntry(shownIndex);
    if (entryIndex() === shownIndex) return;
    setTimeout(navigated); // another entry of the same address
  }
  scrolled ??= window.scrollY;
});
window.addEventListener('hashchange', navigated);

function navigated() {
  const top = scrolled ?? window.scrollY;
  scrolled = null;
  // A hash like #main typed or restored from history: scroll, do not route.
  const id = inPageAnchor(location.hash);
  if (id !== null && focusAnchor(id)) return;
  const r = parseRoute(location.hash);
  const index = entryIndex();
  const decision = hashChangeDecision({
    route: r,
    hash: location.hash,
    index,
    shownHash,
    shownIndex,
    page: shownPage,
    // Leaving the page ends its shell: a program still running there
    // (vi, a demo waiting for input) asks first.
    confirmLeave: () => {
      const question = shownPage.leaveQuestion();
      return !question || window.confirm(question);
    },
  });
  if (decision.action === 'none') return;
  if (decision.action === 'undo') {
    // Back to the entry the page is shown at; its hashchange is 'none'.
    history.go(decision.delta);
    return;
  }
  notePlace(top);
  const place = places.get(index); // none for a new entry: it opens at its top
  shownIndex = nextIndex(index, shownIndex);
  if (index === undefined) {
    markEntry(shownIndex);
    places.delete(shownIndex); // of an entry the new one replaced
  }
  if (decision.action === 'step') {
    nameStep(r);
    if (r.name === 'exercise') shownPage.showStep(r.step);
    else focusTitle(); // home again: its terminal runs on
    if (place) returnTo(place);
    shownHash = location.hash;
    return;
  }
  route(place);
}

// ---- progress shared with other tabs, and storage problems ----
window.addEventListener('storage', (event) => {
  if (event.key === null || event.key === STORAGE_KEY) ctx.progress.sync();
});

const banner = document.getElementById('storage-banner');
let bannerText = null;
let dismissed = null;
function updateBanner({ quiet = false } = {}) {
  if (!banner) return;
  const text = storageProblemText(ctx.progress.problem());
  if (text === bannerText) return;
  bannerText = text;
  if (!text || text === dismissed) {
    banner.hidden = true;
    banner.replaceChildren();
    return;
  }
  banner.replaceChildren(
    h('p', null, text),
    h('button', {
      type: 'button',
      class: 'button button-small',
      onclick: () => {
        dismissed = text;
        banner.hidden = true;
        main.focus({ preventScroll: true });
      },
    }, 'Dismiss'));
  banner.hidden = false;
  // A problem that appears while the student works is announced; one found
  // at startup is simply shown above the page.
  if (!quiet) announce(text);
}
ctx.progress.subscribe(() => updateBanner());
updateBanner({ quiet: true });
function keepAll() {
  ctx.progress.flush();
  keepPlaces();
}
window.addEventListener('pagehide', keepAll);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') keepAll();
});
route(places.get(shownIndex)); // after a reload, where the reader was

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
    // A page shell cached by an older service worker may lack the headers
    // that make the page cross-origin isolated (the C assistant needs them).
    // When the new worker takes over, reload once to get the current shell.
    if (globalThis.crossOriginIsolated === false && navigator.serviceWorker.controller) {
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        const key = 'codeladder:isolation-reload';
        try {
          if (sessionStorage.getItem(key)) return;
          sessionStorage.setItem(key, '1');
        } catch {
          return; // no way to make sure this happens only once
        }
        ctx.progress.flush();
        location.reload();
      });
    }
  }
}
