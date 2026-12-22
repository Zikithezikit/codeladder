// The router's decision on a hashchange (src/main.js), kept apart from the
// DOM so it can be tested. Every history entry the app shows carries its
// index in history.state (a new entry, from a link or a typed address,
// has none until the router gives it one), so a navigation the learner
// cancels can be undone exactly: Back is undone by going forward again,
// Forward by going back, a new entry by going back to the one before it.

/**
 * What to do on a hashchange.
 *
 *   route:       parseRoute() of the new address
 *   hash:        the new address's hash;  index: its entry's index, or
 *                undefined for a new entry
 *   shownHash, shownIndex: the address and entry the page is shown at
 *   page:        the page shown, if it has a terminal ({name, slug}: home
 *                or an exercise), or null
 *   confirmLeave(): asked only when leaving that page; false cancels
 *
 * Returns {action}: 'none' (back where the page is shown: the router's
 * own undo), 'step' (another address of the same page, such as another
 * step of the exercise: keep the page), 'route' (render the new address),
 * or 'undo' with delta, the history.go() that returns to the entry the
 * page is shown at.
 */
export function hashChangeDecision({ route, hash, index, shownHash, shownIndex, page, confirmLeave = () => true }) {
  if (index !== undefined && index === shownIndex && hash === shownHash) return { action: 'none' };
  if (page && route.name === page.name && route.slug === page.slug) return { action: 'step' };
  if (page && !confirmLeave()) {
    return { action: 'undo', delta: index === undefined ? -1 : shownIndex - index };
  }
  return { action: 'route' };
}

/** The index of the entry a new address that was let through is shown at. */
export function nextIndex(index, shownIndex) {
  return index === undefined ? shownIndex + 1 : index;
}
