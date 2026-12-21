// Editor preferences, kept in this browser.
//
//   getEditorSettings()        -> {vim: boolean, assist: boolean}
//   setEditorSettings({vim})   merge, save and notify
//   onEditorSettings(fn)       fn(settings) on every change; returns unsubscribe
//
// Storage: localStorage key `codeladder:editor`. `assist` turns the C
// language server (clangd) on or off; it is on by default.

const KEY = 'codeladder:editor';
const DEFAULTS = { vim: false, assist: true };
const listeners = new Set();

function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Parse a stored value; unknown or malformed fields fall back to the defaults. */
export function parseEditorSettings(raw) {
  let value = {};
  try {
    value = raw ? JSON.parse(raw) : {};
  } catch {
    value = {};
  }
  const out = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    if (typeof value?.[key] === 'boolean') out[key] = value[key];
  }
  return out;
}

let current = parseEditorSettings(storage()?.getItem(KEY));

export function getEditorSettings() {
  return { ...current };
}

export function setEditorSettings(patch) {
  current = parseEditorSettings(JSON.stringify({ ...current, ...patch }));
  try {
    storage()?.setItem(KEY, JSON.stringify(current));
  } catch {
    // storage full or blocked: the setting lasts for this visit
  }
  for (const fn of listeners) fn(getEditorSettings());
}

export function onEditorSettings(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Another tab changed the settings.
globalThis.addEventListener?.('storage', (event) => {
  if (event.key !== KEY) return;
  current = parseEditorSettings(event.newValue);
  for (const fn of listeners) fn(getEditorSettings());
});
