// Loading the build's exercise data (written by tools/build.mjs):
//   exercises/index.json           track, units, exercise metadata, test lists
//   exercises/<slug>/README.html   instructions, rendered at build time from the repo
//   exercises/<slug>/<files>       stub, header, tests, extra files
//   exercises/<slug>/demo/<name>   the lesson's demo programs
//   exercises/<slug>/Makefile      the download's Makefile, for the terminal's folder
//   harness/ladder.h
// URLs are relative to the page, so the site also works under a sub-path.

const cache = new Map();

function url(path) {
  return new URL(path, globalThis.document?.baseURI ?? globalThis.location?.href).href;
}

function fetchOnce(path, kind) {
  if (!cache.has(path)) {
    const p = fetch(url(path)).then(async (res) => {
      if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
      if (kind === 'json') return res.json();
      if (kind === 'bytes') return new Uint8Array(await res.arrayBuffer());
      return res.text();
    });
    p.catch(() => cache.delete(path));
    cache.set(path, p);
  }
  return cache.get(path);
}

/** {track, units: [{id, title, summary, exercises: [meta]}]} plus a slug map. */
export async function loadIndex() {
  const index = await fetchOnce('exercises/index.json', 'json');
  if (!index.bySlug) {
    index.bySlug = Object.create(null); // no inherited keys: #/ex/constructor is not an exercise
    for (const unit of index.units) for (const ex of unit.exercises) index.bySlug[ex.slug] = ex;
  }
  return index;
}

/** Exercises in the order of the lessons. */
export function orderedExercises(index) {
  return index.units.flatMap((u) => u.exercises);
}

export function nextExercise(index, slug) {
  const list = orderedExercises(index);
  const i = list.findIndex((e) => e.slug === slug);
  return i >= 0 && i + 1 < list.length ? list[i + 1] : null;
}

export function previousExercise(index, slug) {
  const list = orderedExercises(index);
  const i = list.findIndex((e) => e.slug === slug);
  return i > 0 ? list[i - 1] : null;
}

/**
 * Everything the exercise page and the runner need:
 *   {...meta, readmeHtml, stub, contents: {header, test, 'ladder.h', extras...}}
 * Returns null when the slug is not in the index.
 */
export async function loadExercise(slug) {
  const index = await loadIndex();
  const meta = index.bySlug[slug];
  if (!meta) return null;
  const base = `exercises/${slug}/`;
  const { solution, header, test } = meta.files;
  const [readmeHtml, stub, headerText, testText, harness, ...extras] = await Promise.all([
    fetchOnce(`${base}README.html`, 'text'),
    fetchOnce(`${base}${solution}`, 'text'),
    fetchOnce(`${base}${header}`, 'text'),
    fetchOnce(`${base}${test}`, 'text'),
    fetchOnce('harness/ladder.h', 'text'),
    ...meta.extra_files.map((name) => fetchOnce(`${base}${name}`, 'bytes')),
  ]);
  const contents = { [header]: headerText, [test]: testText, 'ladder.h': harness };
  meta.extra_files.forEach((name, i) => {
    contents[name] = extras[i];
  });
  return { ...meta, readmeHtml, stub, contents };
}

/** The lesson's demo programs, {name: text}, as listed in index.json (demos). */
export async function loadDemos(ex) {
  const names = ex.demos ?? [];
  const texts = await Promise.all(names.map((name) => fetchOnce(`exercises/${ex.slug}/demo/${name}`, 'text')));
  return Object.fromEntries(names.map((name, i) => [name, texts[i]]));
}

/** The terminal folder's files that loadExercise does not load: the demos and the Makefile. */
export async function loadFolderFiles(ex) {
  const [demos, makefile] = await Promise.all([loadDemos(ex), fetchOnce(`exercises/${ex.slug}/Makefile`, 'text')]);
  return { ...demos, Makefile: makefile };
}
