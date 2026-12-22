// Student progress, kept in the browser only.
//
// Storage: localStorage key `codeladder:v1`, value
//   {version: 1, exercises: {slug: {code, status, passedAt, runs, updatedAt}}}
// status is 'started' or 'passed'. passedAt is an ISO date or null.
// updatedAt (ISO, extension of the documented shape) is used when merging
// an imported file: the newer code wins.
//
// When localStorage is unavailable (private mode, blocked storage, quota)
// progress lives in memory for the session and `persistent` is false.
// A stored document this build cannot use is never silently replaced: a
// newer version's document is left alone, an unreadable one is copied to a
// backup key first (see problem() in createProgress).

export const STORAGE_KEY = 'codeladder:v1';
export const VERSION = 1;
export const MAX_CODE_LENGTH = 200_000;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const STATUSES = new Set(['started', 'passed']);

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function probeStorage(storage) {
  if (!storage) return false;
  try {
    const probe = '__codeladder_probe__';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function emptyData() {
  return { version: VERSION, exercises: {} };
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function validDate(v) {
  return typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));
}

/** Clean one exercise entry; returns null when it is not usable. */
export function sanitizeEntry(entry) {
  if (!isPlainObject(entry)) return null;
  const out = {};
  if (entry.code !== undefined && entry.code !== null) {
    if (typeof entry.code !== 'string' || entry.code.length > MAX_CODE_LENGTH) return null;
    out.code = entry.code;
  }
  if (!STATUSES.has(entry.status)) return null;
  out.status = entry.status;
  out.passedAt = entry.status === 'passed' && validDate(entry.passedAt) ? entry.passedAt : null;
  const runs = Number.isInteger(entry.runs) && entry.runs >= 0 ? entry.runs : 0;
  out.runs = Math.min(runs, 1_000_000);
  out.updatedAt = validDate(entry.updatedAt) ? entry.updatedAt : null;
  return out;
}

/**
 * Validate a parsed progress document. Throws an Error with a readable
 * message when the top level is wrong; drops individual bad entries and
 * reports how many were skipped.
 */
export function validateData(data) {
  if (!isPlainObject(data)) throw new Error("This isn't a CodeLadder progress file.");
  if (data.version !== VERSION) {
    throw new Error(data.version > VERSION
      ? 'This file comes from a newer version of CodeLadder. Reload the page and import it again.'
      : "This isn't a CodeLadder progress file.");
  }
  if (!isPlainObject(data.exercises)) throw new Error('The file has no list of exercises.');
  const exercises = {};
  let skipped = 0;
  for (const [slug, entry] of Object.entries(data.exercises)) {
    const clean = SLUG_RE.test(slug) ? sanitizeEntry(entry) : null;
    if (clean) exercises[slug] = clean;
    else skipped += 1;
  }
  return { data: { version: VERSION, exercises }, skipped };
}

function later(a, b) {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

function earlier(a, b) {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) <= Date.parse(b) ? a : b;
}

/** Merge one incoming entry into a local one (both already sanitized). */
export function mergeEntry(local, incoming) {
  if (!local) return { ...incoming };
  const status = local.status === 'passed' || incoming.status === 'passed' ? 'passed' : 'started';
  let passedAt = null;
  if (status === 'passed') {
    passedAt = earlier(
      local.status === 'passed' ? local.passedAt : null,
      incoming.status === 'passed' ? incoming.passedAt : null,
    );
  }
  let code = local.code;
  if (incoming.code !== undefined) {
    const incomingNewer =
      incoming.updatedAt && (!local.updatedAt || Date.parse(incoming.updatedAt) > Date.parse(local.updatedAt));
    if (code === undefined || code === '' || incomingNewer) code = incoming.code;
  }
  const out = {
    status,
    passedAt,
    runs: Math.max(local.runs || 0, incoming.runs || 0),
    updatedAt: later(local.updatedAt, incoming.updatedAt),
  };
  if (code !== undefined) out.code = code;
  return out;
}

/**
 * Merge the copy of an entry that another tab stored into this tab's copy
 * (both sanitized). Like mergeEntry, except that the code comes from the
 * copy changed most recently, so a reset in one tab is not undone by an
 * older copy of the code. Ties keep this tab's copy.
 */
export function syncEntry(mine, theirs) {
  if (!mine) return { ...theirs };
  if (!theirs) return mine;
  const merged = mergeEntry(mine, theirs);
  const theirsNewer =
    Boolean(theirs.updatedAt) && (!mine.updatedAt || Date.parse(theirs.updatedAt) > Date.parse(mine.updatedAt));
  const source = theirsNewer ? theirs : mine;
  if (source.code !== undefined) merged.code = source.code;
  else delete merged.code;
  return merged;
}

const own = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);

const ENTRY_FIELDS = ['code', 'status', 'passedAt', 'runs', 'updatedAt'];
const sameEntry = (a, b) => Boolean(a) && Boolean(b) && ENTRY_FIELDS.every((f) => a[f] === b[f]);

/**
 * Create a progress store.
 *   storage:     a localStorage-like object (default: globalThis.localStorage)
 *   key:         storage key
 *   debounceMs:  delay for saveCode() autosave
 *   now:         clock, for tests
 *
 * Several tabs can share one storage: every write first merges what the
 * other tabs stored (syncEntry), and sync() pulls their changes in (call it
 * on the window 'storage' event).
 *
 * problem() reports why progress may not be saved:
 *   null
 *   {kind: 'newer'}    the stored document comes from a newer version of the
 *                      app; it is never overwritten, changes stay in memory
 *   {kind: 'corrupt', backupKey}  the stored document could not be read; its
 *                      raw text was copied to backupKey (null if that failed)
 *                      and progress starts over
 *   {kind: 'unsaved'}  the last write failed (storage full or blocked)
 */
export function createProgress({
  storage = defaultStorage(),
  key = STORAGE_KEY,
  debounceMs = 500,
  now = () => new Date(),
} = {}) {
  const persistent = probeStorage(storage);
  const store = persistent ? storage : memoryStorage();
  const listeners = new Set();
  const pendingCode = new Map();
  let timer = null;
  let problem = null;
  let locked = false; // a newer app version owns the stored document

  /** {kind: 'missing'} | {kind: 'ok', data} | {kind: 'newer'} | {kind: 'corrupt', raw} */
  function readStored() {
    let raw = null;
    try {
      raw = store.getItem(key);
    } catch {
      raw = null;
    }
    if (!raw) return { kind: 'missing' };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { kind: 'corrupt', raw };
    }
    if (isPlainObject(parsed) && typeof parsed.version === 'number' && parsed.version > VERSION) {
      return { kind: 'newer' };
    }
    try {
      return { kind: 'ok', data: validateData(parsed).data };
    } catch {
      return { kind: 'corrupt', raw };
    }
  }

  /** Keep a copy of an unreadable stored document; returns its key or null. */
  function backup(raw) {
    const backupKey = `${key}:unreadable:${now().toISOString()}`;
    try {
      store.setItem(backupKey, raw);
      return backupKey;
    } catch {
      return null;
    }
  }

  function setProblem(next) {
    if (JSON.stringify(next) === JSON.stringify(problem)) return false;
    problem = next;
    return true;
  }

  let data = emptyData();
  {
    const first = readStored();
    if (first.kind === 'ok') data = first.data;
    else if (first.kind === 'newer') {
      locked = true;
      problem = { kind: 'newer' };
    } else if (first.kind === 'corrupt') {
      const backupKey = backup(first.raw);
      problem = { kind: 'corrupt', backupKey };
      if (backupKey) {
        try {
          store.removeItem(key);
        } catch {
          // the next write replaces it
        }
      }
    }
  }

  /** Merge another tab's stored entries into `data`; returns whether anything changed. */
  function mergeIn(stored) {
    let changed = false;
    for (const [slug, theirs] of Object.entries(stored.exercises)) {
      const mine = own(data.exercises, slug) ? data.exercises[slug] : null;
      const merged = syncEntry(mine, theirs);
      if (!sameEntry(mine, merged)) {
        data.exercises[slug] = merged;
        changed = true;
      }
    }
    return changed;
  }

  /** Read what is stored and merge it in. Returns {changed, problemChanged}. */
  function pull() {
    const stored = readStored();
    let changed = false;
    let problemChanged = false;
    if (stored.kind === 'ok') changed = mergeIn(stored.data);
    else if (stored.kind === 'newer' && !locked) {
      locked = true;
      problemChanged = setProblem({ kind: 'newer' });
    } else if (stored.kind === 'corrupt' && !locked) {
      // Someone stored something unreadable since we last looked: keep a copy.
      const backupKey = backup(stored.raw);
      problemChanged = setProblem({ kind: 'corrupt', backupKey });
    }
    return { changed, problemChanged };
  }

  /** Store `data`, after merging what other tabs stored. Returns whether it was saved. */
  function write() {
    const { changed, problemChanged } = pull();
    let ok = false;
    if (!locked) {
      try {
        store.setItem(key, JSON.stringify(data));
        ok = true;
      } catch {
        ok = false;
      }
    }
    let problemNow = problemChanged;
    if (!locked) {
      if (!ok) problemNow = setProblem({ kind: 'unsaved' }) || problemNow;
      else if (problem?.kind === 'unsaved') problemNow = setProblem(null) || problemNow;
    }
    if (changed || problemNow) emit(null);
    return ok;
  }

  function emit(slug) {
    for (const fn of listeners) {
      try {
        fn(slug, data);
      } catch (err) {
        console.error(err);
      }
    }
  }

  function entry(slug) {
    return own(data.exercises, slug) ? data.exercises[slug] : null;
  }

  function ensure(slug) {
    if (!SLUG_RE.test(slug)) throw new Error(`invalid exercise slug: ${slug}`);
    if (!own(data.exercises, slug)) {
      data.exercises[slug] = { status: 'started', passedAt: null, runs: 0, updatedAt: null };
    }
    return data.exercises[slug];
  }

  /** Write any pending code. Returns false when a write failed. */
  function flush() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pendingCode.size === 0) return true;
    const stamp = now().toISOString();
    const changed = [...pendingCode.keys()];
    for (const [slug, code] of pendingCode) {
      const e = ensure(slug);
      e.code = code;
      e.updatedAt = stamp;
    }
    pendingCode.clear();
    const ok = write();
    for (const slug of changed) emit(slug);
    return ok;
  }

  const api = {
    persistent,

    /** Why progress may not be saved, or null. See createProgress. */
    problem() {
      return problem ? { ...problem } : null;
    },

    /**
     * Pull in what other tabs stored (call on the window 'storage' event).
     * Notifies subscribers when something changed.
     */
    sync() {
      const { changed, problemChanged } = pull();
      if (changed || problemChanged) emit(null);
      return changed;
    },

    /** The entry for one exercise, or null. Includes unsaved code. */
    get(slug) {
      const e = entry(slug);
      if (pendingCode.has(slug)) return { ...(e ?? { status: 'started', passedAt: null, runs: 0 }), code: pendingCode.get(slug) };
      return e ? { ...e } : null;
    },

    /** 'passed' | 'started' | 'not-started' */
    status(slug) {
      const e = entry(slug);
      if (e) return e.status;
      return pendingCode.has(slug) ? 'started' : 'not-started';
    },

    /** Saved code (or undefined). */
    getCode(slug) {
      if (pendingCode.has(slug)) return pendingCode.get(slug);
      return entry(slug)?.code;
    },

    /** Debounced save of the student's code; marks the exercise started. */
    saveCode(slug, code) {
      if (typeof code !== 'string' || code.length > MAX_CODE_LENGTH) return;
      pendingCode.set(slug, code);
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(flush, debounceMs);
    },

    /** Write any pending code now (call on pagehide / before navigation). */
    flush,

    /** Forget saved code for an exercise (status and runs are kept). */
    clearCode(slug) {
      pendingCode.delete(slug);
      const e = entry(slug);
      if (e && 'code' in e) {
        delete e.code;
        e.updatedAt = now().toISOString();
        write();
        emit(slug);
      }
    },

    /** Record a test run. A passed exercise stays passed. problem() tells whether it was saved. */
    recordRun(slug, passed) {
      flush();
      const e = ensure(slug);
      e.runs = (e.runs || 0) + 1;
      if (passed && e.status !== 'passed') {
        e.status = 'passed';
        e.passedAt = now().toISOString();
      }
      write();
      emit(slug);
      return { ...e };
    },

    /** All entries, keyed by slug (a copy). */
    all() {
      flush();
      return JSON.parse(JSON.stringify(data.exercises));
    },

    /** Counts over a list of slugs. */
    summary(slugs) {
      let passed = 0;
      let started = 0;
      for (const slug of slugs) {
        const s = api.status(slug);
        if (s === 'passed') passed += 1;
        else if (s === 'started') started += 1;
      }
      return { passed, started, total: slugs.length };
    },

    /** The whole document as pretty JSON text. */
    exportJSON() {
      flush();
      return JSON.stringify(
        { version: VERSION, app: 'codeladder', exportedAt: now().toISOString(), exercises: data.exercises },
        null,
        2,
      );
    },

    /** Trigger a browser download of the exported JSON. */
    download(filename) {
      const doc = globalThis.document;
      if (!doc || typeof Blob === 'undefined') throw new Error('download needs a browser');
      const name = filename ?? `codeladder-progress-${now().toISOString().slice(0, 10)}.json`;
      const blob = new Blob([api.exportJSON()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = url;
      a.download = name;
      a.rel = 'noopener';
      doc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return name;
    },

    /**
     * Merge an exported file into the current progress. Returns
     * {added, updated, skipped, saved}; saved is false when the result
     * could not be stored (see problem()). Throws an Error with a readable message
     * when the text is not a valid progress file.
     */
    importJSON(text) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error("The file isn't valid JSON.");
      }
      const { data: incoming, skipped } = validateData(parsed);
      flush();
      let added = 0;
      let updated = 0;
      for (const [slug, inc] of Object.entries(incoming.exercises)) {
        const local = own(data.exercises, slug) ? data.exercises[slug] : undefined;
        const merged = mergeEntry(local, inc);
        if (!local) added += 1;
        else if (JSON.stringify(local) !== JSON.stringify(merged)) updated += 1;
        data.exercises[slug] = merged;
      }
      const saved = write();
      emit(null);
      return { added, updated, skipped, saved };
    },

    /** Subscribe to changes: fn(slug | null, data). Returns unsubscribe. */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return api;
}
