#!/usr/bin/env node
// Build the static site into dist/ (deployed by Cloudflare Pages).
//
//   node tools/build.mjs                  production build (strict)
//   node tools/build.mjs --dev            unminified, service worker disabled in the page
//   node tools/build.mjs --allow-missing  draft build that tolerates missing parts
//
// The build is strict by default: every exercise listed in
// exercises/units.json, every src/mentor module, src/vm/worker.js,
// vendor/linux/ and vendor/clangd/ must exist, and every bundled npm package must ship a
// license file. --allow-missing (or CODELADDER_ALLOW_MISSING=1) instead
// skips missing exercises, bundles no-op stand-ins for missing mentor
// modules and builds without the guest, the worker or the C language
// server, with a warning for each; --strict (or CODELADDER_STRICT=1) wins over both. A folder that
// exists but is malformed always fails the build.
//
// Output (see docs/ARCHITECTURE.md):
//   dist/index.html, dist/app.js, dist/styles.css, dist/vm-worker.js,
//   dist/lsp-worker.js (+ maps)       index.html gets the preloaded fonts' hashed names
//   dist/fonts/                       the woff2 files styles.css uses, content-hashed names
//   dist/sw.js                        service worker with build, Linux and clangd versions, font list,
//                                     the guest's files it caches in the background
//   dist/linux/                       copy of vendor/linux (the guest)
//   dist/clangd/                      clangd for the browser (vendor/clangd, image/clangd/):
//                                     clangd.js, clangd.wasm.gz, headers.json.gz, licenses
//   dist/harness/ladder.h
//   dist/exercises/index.json         track, units, exercise metadata, test lists
//   dist/exercises/<slug>/            README.md, README.html (four <section data-step>), stub, header,
//                                     tests, extra files, demo/<name> (each ```c name.c block),
//                                     Makefile (the download's, for the terminal's folder)
//   dist/dl/<slug>.tar.gz             deterministic download for `make test`
//   dist/THIRD_PARTY_LICENSES.txt     license texts of the npm packages in the bundles
//   everything in public/ (_headers, 404.html, the icons)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as esbuild from 'esbuild';
import { Marked } from 'marked';
import { classHighlighter, highlightCode } from '@lezer/highlight';
import { parser as cppParser } from '@lezer/cpp';
import { renderCall, renderConsole, renderFlow } from './diagrams.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SITE_URL = (process.env.CODELADDER_SITE_URL || 'https://codeladder.pages.dev').replace(/\/+$/, '');

// Whether a build tolerates missing exercises, mentor modules, the VM worker
// and vendor/linux/ unless told otherwise (see the top of this file). The
// track is complete, so production builds (Cloudflare Pages runs
// `npm run build`) must not silently lose any of them.
export const ALLOW_MISSING_DEFAULT = false;

// Fixed metadata for reproducible tarballs: 2025-01-01T00:00:00Z.
export const TAR_MTIME = 1735689600;

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FILE_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

export class BuildError extends Error {}

// ---------------------------------------------------------------------------
// C test files

/**
 * Decode the body of a C string literal (without the quotes) into a JS
 * string: simple, octal and hex escapes and universal character names.
 * Byte escapes are decoded as UTF-8 together with the literal's own text.
 */
export function decodeCString(body) {
  const bytes = [];
  const enc = new TextEncoder();
  const pushText = (t) => {
    for (const b of enc.encode(t)) bytes.push(b);
  };
  const simple = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '\\': 92, "'": 39, '"': 34, '?': 63 };
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (ch !== '\\') {
      const s = String.fromCodePoint(body.codePointAt(i));
      pushText(s);
      i += s.length;
      continue;
    }
    const next = body[i + 1];
    if (next === undefined) {
      pushText('\\');
      i += 1;
    } else if (next in simple) {
      bytes.push(simple[next]);
      i += 2;
    } else if (next === 'x') {
      let j = i + 2;
      while (j < body.length && /[0-9a-fA-F]/.test(body[j])) j += 1;
      const hex = body.slice(i + 2, j);
      if (hex) bytes.push(parseInt(hex, 16) & 0xff);
      i = j;
    } else if (/[0-7]/.test(next)) {
      let j = i + 1;
      while (j < body.length && j < i + 4 && /[0-7]/.test(body[j])) j += 1;
      bytes.push(parseInt(body.slice(i + 1, j), 8) & 0xff);
      i = j;
    } else if (next === 'u' || next === 'U') {
      const len = next === 'u' ? 4 : 8;
      const hex = body.slice(i + 2, i + 2 + len);
      if (hex.length === len && /^[0-9a-fA-F]+$/.test(hex)) {
        pushText(String.fromCodePoint(parseInt(hex, 16)));
        i += 2 + len;
      } else {
        pushText(next);
        i += 2;
      }
    } else {
      pushText(next);
      i += 2;
    }
  }
  return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
}

/** Remove C comments (keeping string literals intact). */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, (m) =>
    m.startsWith('/') ? m.replace(/[^\n]/g, ' ') : m,
  );
}

/**
 * [{id, description}] from the RUN_TEST(test_fn, "description") calls of a
 * test file. Adjacent string literals ("a" "b") are concatenated; calls in
 * comments and the macro definition itself are ignored.
 */
export function extractTests(source) {
  const tests = [];
  const re = /(^|[^\w#])RUN_TEST\(\s*([A-Za-z_]\w*)\s*,\s*((?:"(?:[^"\\\n]|\\.)*"\s*)+)\)/g;
  const code = stripComments(source);
  let m;
  while ((m = re.exec(code)) !== null) {
    const lineStart = code.lastIndexOf('\n', m.index) + 1;
    if (/^\s*#\s*define\b/.test(code.slice(lineStart, m.index + m[1].length))) continue;
    const literals = [...m[3].matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((x) => x[1]);
    tests.push({ id: m[2], description: decodeCString(literals.join('')) });
  }
  return tests;
}

// ---------------------------------------------------------------------------
// Markdown

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * The parts of the prototypes in C source that a line may break between, as
 * [from, to] offsets: the type and name up to "(", then each parameter with
 * its comma. Only whole prototypes on one line count.
 */
export function signatureParts(code) {
  const parts = [];
  for (const line of code.matchAll(/^[A-Za-z_][\w ]*[ *]\w+\(.*\);$/gm)) {
    let start = 0;
    let depth = 0;
    [...line[0]].forEach((c, i) => {
      if (c === '(') depth++;
      else if (c === ')') depth--;
      if (!(depth === 1 && ((c === '(' && start === 0) || c === ','))) return;
      parts.push([line.index + start, line.index + i + 1]);
      start = i + 1;
      while (line[0][start] === ' ') start++;
    });
    parts.push([line.index + start, line.index + line[0].length]);
  }
  return parts;
}

/**
 * Highlight C source into HTML spans with `tok-*` classes, each part of a
 * prototype in a `sig-part` span (src/styles/lesson.css).
 */
export function highlightC(code) {
  const opens = new Map();
  const closes = new Set();
  for (const [from, to] of signatureParts(code)) {
    opens.set(from, '<span class="sig-part">');
    closes.add(to);
  }
  const edges = [...opens.keys(), ...closes].sort((a, b) => a - b);
  let html = '';
  let pos = 0;
  highlightCode(
    code,
    cppParser.parse(code),
    classHighlighter,
    (text, classes) => {
      // Text without a class may run from one part into the next.
      const end = pos + text.length;
      while (pos < end) {
        const next = Math.min(end, edges.find((edge) => edge > pos) ?? end);
        const piece = escapeHtml(text.slice(text.length - (end - pos), text.length - (end - next)));
        html += opens.get(pos) ?? '';
        html += classes ? `<span class="${classes}">${piece}</span>` : piece;
        if (closes.has(next)) html += '</span>';
        pos = next;
      }
    },
    () => {
      html += '\n';
      pos += 1;
    },
  );
  return html;
}

const C_LANGS = new Set(['c', 'h']);

const marked = new Marked({
  gfm: true,
  renderer: {
    code({ text, lang }) {
      const [language = '', file] = (lang || '').trim().toLowerCase().split(/\s+/);
      if (language === 'call') return renderCall(text);
      if (language === 'flow') return renderFlow(text);
      if (language === 'console') return renderConsole(text);
      const body = C_LANGS.has(language) ? highlightC(text) : escapeHtml(text);
      const cls = language ? ` class="language-${escapeHtml(language)}"` : '';
      const pre = `<pre class="code-block"><code${cls}>${body}</code></pre>\n`;
      // ```c name.c: a whole program, shown with its file name.
      return file ? `<figure class="code-file"><figcaption>${escapeHtml(file)}</figcaption>${pre}</figure>\n` : pre;
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      if (/^\s*(javascript|data|vbscript):/i.test(href)) return text;
      const external = /^https?:\/\//i.test(href);
      const t = title ? ` title="${escapeHtml(title)}"` : '';
      const ext = external ? ' rel="noopener noreferrer" target="_blank"' : '';
      return `<a href="${escapeHtml(href)}"${t}${ext}>${text}</a>`;
    },
    // READMEs are repo content, but raw HTML in them is shown, not executed.
    html({ text }) {
      return escapeHtml(text);
    },
    image({ text }) {
      return escapeHtml(text);
    },
  },
});

/** Markdown -> HTML (trusted repo content; raw HTML is escaped). */
export function renderMarkdown(markdown) {
  return marked.parse(markdown);
}

/**
 * Split a lesson into the markdown of its steps. `head` is the title and the
 * hook (everything before the first `##` heading); Learn runs from there to
 * the first `## Demo` heading, Example to `## Your turn`, Exercise to the end.
 * A part whose heading is missing is empty. Headings inside code fences do
 * not count, and head + learn + example + exercise is the original text.
 */
export function splitLesson(markdown) {
  const lines = markdown.split('\n');
  let fence = null;
  let first = -1;
  let demo = -1;
  let turn = -1;
  lines.forEach((line, i) => {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && /^\s*$/.test(line.slice(f[0].length))) fence = null;
      return;
    }
    if (f) {
      fence = f[1];
      return;
    }
    if (!/^##(?!#)/.test(line)) return;
    if (first < 0) first = i;
    if (demo < 0 && /^## Demo(?![\p{L}\p{N}])/u.test(line)) demo = i;
    if (turn < 0 && /^## Your turn\s*$/.test(line)) turn = i;
  });
  // The headings count in order: Demo, then Your turn. A missing one leaves
  // its step empty and the step before it runs on.
  const end = lines.length;
  const exerciseAt = turn >= 0 ? turn : end;
  const exampleAt = demo >= 0 && demo < exerciseAt ? demo : exerciseAt;
  const learnAt = first >= 0 ? Math.min(first, exampleAt) : exampleAt;
  const part = (from, to) => (from >= to ? '' : lines.slice(from, to).join('\n') + (to < end ? '\n' : ''));
  return {
    head: part(0, learnAt),
    learn: part(learnAt, exampleAt),
    example: part(exampleAt, exerciseAt),
    exercise: part(exerciseAt, end),
  };
}

/** The lesson as HTML: one <section data-step> per step, in order. */
export function renderLesson(markdown) {
  const parts = splitLesson(markdown);
  return ['head', 'learn', 'example', 'exercise']
    .map((step) => `<section data-step="${step}">\n${renderMarkdown(parts[step])}</section>\n`)
    .join('');
}

/**
 * The demo programs of a lesson: every ```c name.c block, in README order,
 * as {name, source}. Throws on a name used twice or not a plain file name.
 */
export function extractDemos(markdown) {
  const demos = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type !== 'code') return;
    const [language = '', name] = (token.lang || '').trim().split(/\s+/);
    if (language.toLowerCase() !== 'c' || !name) return;
    if (!FILE_RE.test(name)) throw new Error(`demo "${name}" must be a plain file name`);
    if (demos.some((d) => d.name === name)) throw new Error(`demo ${name} is used twice`);
    demos.push({ name, source: `${token.text}\n` });
  });
  return demos;
}

// ---------------------------------------------------------------------------
// Exercises

function readJson(file, what) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new BuildError(`${what}: cannot read ${file}: ${err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new BuildError(`${what}: ${path.basename(file)} is not valid JSON: ${err.message}`);
  }
}

const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Load and validate exercises/units.json. Throws BuildError. */
export function loadUnits(root = ROOT) {
  const units = readJson(path.join(root, 'exercises', 'units.json'), 'units.json');
  const problems = [];
  if (typeof units !== 'object' || units === null) throw new BuildError('units.json: not an object');
  if (typeof units.track !== 'string' || !units.track) problems.push('lacks "track"');
  if (!Array.isArray(units.units) || units.units.length === 0) problems.push('lacks a non-empty "units" array');
  const seenUnits = new Set();
  const seenSlugs = new Set();
  for (const [i, unit] of (Array.isArray(units.units) ? units.units : []).entries()) {
    const where = `units[${i}]`;
    if (typeof unit?.id !== 'string' || !SLUG_RE.test(unit.id)) problems.push(`${where}: bad "id"`);
    else if (seenUnits.has(unit.id)) problems.push(`${where}: duplicate unit id "${unit.id}"`);
    else seenUnits.add(unit.id);
    if (typeof unit?.title !== 'string' || !unit.title) problems.push(`${where}: lacks "title"`);
    if (unit?.summary !== undefined && typeof unit.summary !== 'string') problems.push(`${where}: "summary" must be a string`);
    if (!isStringArray(unit?.exercises)) {
      problems.push(`${where}: "exercises" must be an array of slugs`);
      continue;
    }
    for (const slug of unit.exercises) {
      if (!SLUG_RE.test(slug)) problems.push(`${where}: bad exercise slug "${slug}"`);
      else if (seenSlugs.has(slug)) problems.push(`${where}: exercise "${slug}" is listed twice`);
      seenSlugs.add(slug);
    }
  }
  if (problems.length) throw new BuildError(`units.json is malformed:\n  ${problems.join('\n  ')}`);
  return units;
}

/** Validate one exercise folder. Returns the exercise record; throws BuildError. */
export function loadExercise(root, slug, unitId) {
  const dir = path.join(root, 'exercises', slug);
  const config = readJson(path.join(dir, '.meta', 'config.json'), `exercises/${slug}`);
  const problems = [];
  const need = (cond, msg) => {
    if (!cond) problems.push(msg);
  };
  need(config && typeof config === 'object', 'config.json is not an object');
  need(config.slug === slug, `"slug" is ${JSON.stringify(config.slug)}, expected "${slug}"`);
  need(typeof config.title === 'string' && config.title.trim(), 'lacks "title"');
  need(config.unit === unitId, `"unit" is ${JSON.stringify(config.unit)} but units.json lists it under "${unitId}"`);
  need(Number.isInteger(config.difficulty) && config.difficulty >= 1 && config.difficulty <= 3, '"difficulty" must be 1, 2 or 3');
  need(isStringArray(config.concepts), '"concepts" must be an array of strings');
  need(config.syscalls === undefined || isStringArray(config.syscalls), '"syscalls" must be an array of strings');
  need(config.built === undefined || (typeof config.built === 'string' && config.built.trim()), '"built" must be a sentence or two');
  const timeout = config.timeout_seconds ?? 10;
  need(typeof timeout === 'number' && timeout > 0 && timeout <= 600, '"timeout_seconds" must be a positive number');
  const files = config.files ?? {};
  for (const key of ['solution', 'header', 'test', 'example']) {
    if (typeof files[key] !== 'string' || !files[key]) {
      problems.push(`"files.${key}" is missing`);
    } else if (!fs.existsSync(path.join(dir, files[key]))) {
      problems.push(`files.${key}: ${files[key]} does not exist`);
    }
  }
  for (const key of ['solution', 'header', 'test']) {
    if (typeof files[key] === 'string' && !FILE_RE.test(files[key])) {
      problems.push(`files.${key} must be a plain file name in the exercise folder, got "${files[key]}"`);
    }
  }
  const extra = config.extra_files ?? [];
  if (!isStringArray(extra)) {
    problems.push('"extra_files" must be an array of paths');
  } else {
    const names = new Set([files.solution, files.header, files.test, 'ladder.h', 'run.sh', 'Makefile', 'README.md']);
    for (const rel of extra) {
      const parts = rel.split('/');
      if (path.isAbsolute(rel) || parts.includes('..') || parts.includes('.meta')) {
        problems.push(`extra file "${rel}" must be inside the exercise folder and not in .meta/`);
      } else if (!fs.existsSync(path.join(dir, rel)) || !fs.statSync(path.join(dir, rel)).isFile()) {
        problems.push(`extra file "${rel}" does not exist`);
      } else if (!FILE_RE.test(path.basename(rel)) || names.has(path.basename(rel))) {
        problems.push(`extra file "${rel}" has a bad or clashing name`);
      }
      names.add(path.basename(rel));
    }
  }
  need(fs.existsSync(path.join(dir, 'README.md')), 'README.md is missing');
  if (problems.length) throw new BuildError(`exercises/${slug} is malformed:\n  ${problems.join('\n  ')}`);

  const testSource = fs.readFileSync(path.join(dir, files.test), 'utf8');
  const tests = extractTests(testSource);
  if (tests.length === 0) throw new BuildError(`exercises/${slug}: no RUN_TEST(...) lines in ${files.test}`);
  const ids = new Set();
  for (const t of tests) {
    if (ids.has(t.id)) throw new BuildError(`exercises/${slug}: test ${t.id} is run twice`);
    ids.add(t.id);
  }

  const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  let demos;
  try {
    demos = extractDemos(readme);
  } catch (err) {
    throw new BuildError(`exercises/${slug}/README.md: ${err.message}`);
  }

  return {
    slug,
    dir,
    readme,
    demos,
    meta: {
      slug,
      title: config.title.trim(),
      unit: unitId,
      difficulty: config.difficulty,
      concepts: config.concepts,
      syscalls: config.syscalls ?? [],
      built: config.built?.trim() ?? '',
      files: { solution: files.solution, header: files.header, test: files.test },
      timeout_seconds: timeout,
      extra_files: extra.map((rel) => path.basename(rel)),
      demos: demos.map((d) => d.name),
      tests,
    },
    // [served name, source path] for every file students may see.
    sources: [
      [files.solution, path.join(dir, files.solution)],
      [files.header, path.join(dir, files.header)],
      [files.test, path.join(dir, files.test)],
      ...extra.map((rel) => [path.basename(rel), path.join(dir, rel)]),
    ],
  };
}

/**
 * Collect every exercise listed in units.json.
 * Returns {index, exercises: [record], warnings: [string]}.
 */
export function collectExercises(root = ROOT, { allowMissing = ALLOW_MISSING_DEFAULT } = {}) {
  const units = loadUnits(root);
  const warnings = [];
  const exercises = [];
  const index = { track: units.track, units: [] };
  const listed = new Set();
  for (const unit of units.units) {
    const out = { id: unit.id, title: unit.title, summary: unit.summary ?? '', exercises: [] };
    for (const slug of unit.exercises) {
      listed.add(slug);
      const dir = path.join(root, 'exercises', slug);
      const notYet = !fs.existsSync(dir)
        ? `exercises/${slug}/ does not exist`
        : !fs.existsSync(path.join(dir, '.meta', 'config.json'))
          ? `exercises/${slug}/.meta/config.json does not exist`
          : null;
      if (notYet) {
        if (!allowMissing) throw new BuildError(`units.json lists "${slug}" but ${notYet}`);
        warnings.push(`units.json lists "${slug}" but ${notYet} yet: skipped`);
        continue;
      }
      const ex = loadExercise(root, slug, unit.id);
      exercises.push(ex);
      out.exercises.push(ex.meta);
    }
    index.units.push(out);
  }
  const exDir = path.join(root, 'exercises');
  for (const entry of fs.readdirSync(exDir, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && !listed.has(entry.name)) {
      warnings.push(`exercises/${entry.name}/ is not listed in units.json: not published`);
    }
  }
  return { index, exercises, warnings };
}

// ---------------------------------------------------------------------------
// Deterministic ustar + gzip

function octal(value, width) {
  // width includes the terminating NUL
  const s = value.toString(8);
  if (s.length > width - 1) throw new Error(`tar: value ${value} too large for a ${width}-byte field`);
  return s.padStart(width - 1, '0') + '\0';
}

function splitName(name) {
  const bytes = Buffer.byteLength(name);
  if (bytes <= 100) return { name, prefix: '' };
  for (let i = name.length - 1; i > 0; i -= 1) {
    if (name[i] !== '/') continue;
    const prefix = name.slice(0, i);
    const rest = name.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(rest) <= 100 && rest) return { name: rest, prefix };
  }
  throw new Error(`tar: path too long: ${name}`);
}

function tarHeader({ name, size = 0, mode, type, mtime }) {
  const h = Buffer.alloc(512);
  const { name: n, prefix } = splitName(name);
  h.write(n, 0, 100, 'utf8');
  h.write(octal(mode, 8), 100, 8, 'ascii');
  h.write(octal(0, 8), 108, 8, 'ascii'); // uid
  h.write(octal(0, 8), 116, 8, 'ascii'); // gid
  h.write(octal(size, 12), 124, 12, 'ascii');
  h.write(octal(mtime, 12), 136, 12, 'ascii');
  h.fill(0x20, 148, 156); // checksum placeholder: spaces
  h.write(type, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  h.write('root', 265, 32, 'ascii');
  h.write('root', 297, 32, 'ascii');
  h.write(octal(0, 8), 329, 8, 'ascii');
  h.write(octal(0, 8), 337, 8, 'ascii');
  h.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return h;
}

/**
 * A ustar archive. entries: [{name, data?: Buffer|string, mode?, dir?: true}],
 * written in sorted name order with fixed owner (0/0) and mtime.
 */
export function createTar(entries, { mtime = TAR_MTIME } = {}) {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const blocks = [];
  for (const e of sorted) {
    if (e.dir) {
      const name = e.name.endsWith('/') ? e.name : `${e.name}/`;
      blocks.push(tarHeader({ name, mode: e.mode ?? 0o755, type: '5', mtime }));
      continue;
    }
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8');
    blocks.push(tarHeader({ name: e.name, size: data.length, mode: e.mode ?? 0o644, type: '0', mtime }));
    blocks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) blocks.push(Buffer.alloc(pad));
  }
  blocks.push(Buffer.alloc(1024));
  let out = Buffer.concat(blocks);
  const record = 10240;
  if (out.length % record) out = Buffer.concat([out, Buffer.alloc(record - (out.length % record))]);
  return out;
}

/** gzip with no file name and a zero timestamp, so output is reproducible. */
export function gzipDeterministic(buf) {
  const gz = zlib.gzipSync(buf, { level: 9 });
  // Bytes 4-7: MTIME (Node writes 0), byte 9: OS. Pin both anyway.
  gz.writeUInt32LE(0, 4);
  gz[9] = 3; // Unix
  return gz;
}

/**
 * Seconds each test may run before the harness calls it hung: half the
 * exercise's limit, at least 2 s. The same formula as perTestTimeout() in
 * src/runner/run.js (the website) and tools/check_exercises.py.
 */
export function perTestSeconds(meta) {
  const total = Number(meta?.timeout_seconds) || 10;
  return Math.max(2, Math.floor(total / 2));
}

export function makefileFor(meta) {
  const bin = meta.files.test.replace(/\.c$/, '');
  const extra = meta.extra_files.length ? ` ${meta.extra_files.join(' ')}` : '';
  return `# CodeLadder: ${meta.title}
#
#   make test       build and run the tests (the default)
#   make sanitize   the same, with AddressSanitizer and UndefinedBehaviorSanitizer
#   make clean      remove the compiled test programs

CC ?= cc
CFLAGS ?= -std=gnu11 -Wall -Wextra -g
# The website's C library (musl) declares the POSIX and Linux functions
# without any feature macro; this does the same for glibc, even when
# CFLAGS picks a strict standard such as -std=c11.
override CPPFLAGS += -D_GNU_SOURCE
LDLIBS = -pthread
# Seconds each test may run before it counts as hung (the website uses the same limit).
LADDER_TIMEOUT ?= ${perTestSeconds(meta)}
export LADDER_TIMEOUT

SOLUTION = ${meta.files.solution}
HEADER = ${meta.files.header}
TESTS = ${meta.files.test}
BIN = ${bin}
DEPS = $(TESTS) $(SOLUTION) $(HEADER) ladder.h${extra}

.PHONY: test sanitize clean

test: $(BIN)
\t./$(BIN)

$(BIN): $(DEPS)
\t$(CC) $(CPPFLAGS) $(CFLAGS) -o $@ $(TESTS) $(SOLUTION) $(LDLIBS)

sanitize: $(BIN)-sanitize
\t./$(BIN)-sanitize

$(BIN)-sanitize: $(DEPS)
\t$(CC) $(CPPFLAGS) $(CFLAGS) -fsanitize=address,undefined -fno-omit-frame-pointer -o $@ $(TESTS) $(SOLUTION) $(LDLIBS)

clean:
\trm -f $(BIN) $(BIN)-sanitize
`;
}

export function downloadReadme(readme, meta, siteUrl = SITE_URL) {
  const bin = meta.files.test.replace(/\.c$/, '');
  const first = meta.tests[0]?.id ?? 'test_name';
  // Links to other lessons (#/ex/...) point at the site in the download.
  const text = readme.replace(/\]\(#\//g, `](${siteUrl}/#/`).replace(/\s*$/, '');
  return `${text}

## Running the tests

You need a C compiler (\`gcc\` or \`clang\`) and \`make\`, on Linux or in WSL on Windows.

\`\`\`sh
make test
\`\`\`

This compiles your \`${meta.files.solution}\` together with the tests in \`${meta.files.test}\` and runs them. Each test runs in its own process, inside a fresh temporary directory. A failing test shows the line of the test file, what it expected and what your code did. Warnings about leaked file descriptors or child processes that were never waited for do not fail a test, but fix them anyway: they are real bugs.

- \`make sanitize\` runs the tests with AddressSanitizer and UndefinedBehaviorSanitizer, which catch memory errors the tests alone can miss.
- \`LADDER_ONLY=${first} ./${bin}\` runs only that test (after \`make\`); the summary then counts just that one, so run \`make test\` without \`LADDER_ONLY\` set before you call the exercise done.
- \`make clean\` removes the compiled test programs.

Edit only \`${meta.files.solution}\`. The header, the tests and \`ladder.h\` are the same files the website uses. The website compiles with TinyCC and musl, so if a solution passes in one place but not the other, look for undefined behavior (\`make sanitize\` helps).

You can also solve this exercise in your browser: ${siteUrl}/#/ex/${meta.slug}
`;
}

/** The download for one exercise, as a gzipped tarball (Buffer). */
export function buildTarball(ex, harness, siteUrl = SITE_URL) {
  const { slug, meta } = ex;
  const entries = [
    { name: `${slug}/`, dir: true },
    { name: `${slug}/README.md`, data: downloadReadme(ex.readme, meta, siteUrl) },
    { name: `${slug}/Makefile`, data: makefileFor(meta) },
    { name: `${slug}/ladder.h`, data: harness },
  ];
  for (const [name, src] of ex.sources) entries.push({ name: `${slug}/${name}`, data: fs.readFileSync(src) });
  return gzipDeterministic(createTar(entries));
}

/** Write dist/exercises/ and dist/dl/. Returns {count, warnings}. */
export function writeExercises(root, outDir, options = {}) {
  const { index, exercises, warnings } = collectExercises(root, options);
  const harness = fs.readFileSync(path.join(root, 'harness', 'ladder.h'));
  const exOut = path.join(outDir, 'exercises');
  const dlOut = path.join(outDir, 'dl');
  fs.rmSync(exOut, { recursive: true, force: true });
  fs.rmSync(dlOut, { recursive: true, force: true });
  fs.mkdirSync(exOut, { recursive: true });
  fs.mkdirSync(dlOut, { recursive: true });
  fs.writeFileSync(path.join(exOut, 'index.json'), `${JSON.stringify(index, null, 1)}\n`);
  for (const ex of exercises) {
    const dir = path.join(exOut, ex.slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'README.md'), ex.readme);
    fs.writeFileSync(path.join(dir, 'README.html'), renderLesson(ex.readme));
    if (ex.demos.length) fs.mkdirSync(path.join(dir, 'demo'));
    for (const { name, source } of ex.demos) fs.writeFileSync(path.join(dir, 'demo', name), source);
    for (const [name, src] of ex.sources) fs.copyFileSync(src, path.join(dir, name));
    fs.writeFileSync(path.join(dir, 'Makefile'), makefileFor(ex.meta));
    fs.writeFileSync(path.join(dlOut, `${ex.slug}.tar.gz`), buildTarball(ex, harness, options.siteUrl));
  }
  return { count: exercises.length, warnings };
}

// ---------------------------------------------------------------------------
// Static files and versions

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

/** Short content hash of a directory tree (names and bytes). */
export function hashTree(dir, skip = () => false) {
  const hash = crypto.createHash('sha256');
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      const rel = path.relative(dir, p).split(path.sep).join('/');
      if (skip(rel)) continue;
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else {
        hash.update(`${rel}\0${st.size}\0`);
        hash.update(fs.readFileSync(p));
      }
    }
  };
  walk(dir);
  return hash.digest('hex').slice(0, 16);
}

/**
 * The guest's files, from the file list of its root file system (TinyEMU's
 * format, vendor/linux/rootfs/files/1): path -> file id. A symbolic link
 * has the id of the file it leads to.
 */
export function guestFiles(list) {
  const files = new Map();
  const links = new Map();
  const dirs = [''];
  for (const line of list.slice(list.indexOf('\n\n') + 2).trimEnd().split('\n')) {
    if (line === '.') {
      dirs.pop();
      continue;
    }
    const m = /^(\d{6}) \d+ \d+ (?:\d+ )?[\d.]+ (\S+)(?: (\S+))?$/.exec(line);
    if (!m) throw new BuildError(`vendor/linux/rootfs: cannot read the file list's line ${JSON.stringify(line)}`);
    const name = `${dirs.at(-1)}${m[2]}`;
    if (m[1].startsWith('04')) dirs.push(`${name}/`);
    else if (m[1].startsWith('12')) links.set(name, m[3]);
    else if (m[3]) files.set(name, parseInt(m[3], 16));
  }
  for (const [name] of links) {
    let to = name;
    for (let hops = 0; links.has(to) && hops < 8; hops += 1) {
      to = path.posix.resolve(`/${path.posix.dirname(to)}`, links.get(to)).slice(1);
    }
    if (files.has(to)) files.set(name, files.get(to));
  }
  return files;
}

/**
 * What the service worker caches of the guest in the background, as
 * [first, last] file ids: everything but the manual pages, and of those
 * the ones the lessons name. (There are 1,900; any other page is cached
 * once it was read.)
 */
export function linuxFill(files, exercises) {
  const ids = new Set([1]); // the file list
  for (const [name, id] of files) if (!/^usr\/share\/man\/man\w+\//.test(name)) ids.add(id);
  for (const { slug, readme } of exercises) {
    for (const [text, section, name] of readme.matchAll(/`man (\d\w*) ([\w.-]+)`/g)) {
      const id = files.get(`usr/share/man/man${section}/${name}.${section}.gz`);
      if (!id) throw new BuildError(`exercises/${slug}/README.md names ${text}, which the guest in vendor/linux does not have`);
      ids.add(id);
    }
  }
  const ranges = [];
  for (const id of [...ids].sort((a, b) => a - b)) {
    if (ranges.at(-1)?.[1] === id - 1) ranges.at(-1)[1] = id;
    else ranges.push([id, id]);
  }
  return ranges;
}

function writeServiceWorker(root, outDir, { linuxVersion, linuxFiles, clangdVersion, fonts }) {
  const buildId = hashTree(outDir, (rel) => rel === 'sw.js' || rel.endsWith('.map') || rel === 'linux' || rel === 'clangd');
  const src = fs.readFileSync(path.join(root, 'src', 'sw.js'), 'utf8');
  const out = src
    .replaceAll('__BUILD_ID__', buildId)
    .replaceAll('__LINUX_VERSION__', linuxVersion)
    .replaceAll('__CLANGD_VERSION__', clangdVersion)
    .replace("'__LINUX_FILES__'", linuxFiles.map((range) => `[${range.join(', ')}]`).join(', '))
    .replace("'__FONTS__'", fonts.map((f) => `'/${f}'`).join(', '));
  fs.writeFileSync(path.join(outDir, 'sw.js'), out);
  return buildId;
}

/** Every file under dir, as {relative path: text}, sorted. */
function readTextTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) out[path.relative(dir, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8');
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

/**
 * dist/clangd/ from vendor/clangd/: the language server and its license
 * files as they are, and the headers it parses against in one gzipped
 * JSON file ({usr: {path: text}, resource: {path: text}}) that the
 * language server's worker writes into clangd's in-memory file system.
 */
function writeClangd(vendorClangd, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const name of ['clangd.js', 'clangd.wasm.gz', 'LICENSE.TXT', 'SOURCES.md']) {
    fs.copyFileSync(path.join(vendorClangd, name), path.join(dest, name));
  }
  const headers = { usr: readTextTree(path.join(vendorClangd, 'musl')), resource: readTextTree(path.join(vendorClangd, 'include')) };
  if (!headers.usr['unistd.h'] || !headers.resource['stddef.h']) {
    throw new BuildError('vendor/clangd/ lacks musl/unistd.h or include/stddef.h: rerun image/clangd/build.sh vendor');
  }
  fs.writeFileSync(path.join(dest, 'headers.json.gz'), zlib.gzipSync(JSON.stringify(headers), { level: 9 }));
}

// ---------------------------------------------------------------------------
// Build

// Stand-ins for mentor modules that do not exist yet (they are written in
// parallel). Only used when missing modules are tolerated; the build warns.
const MENTOR_STANDINS = {
  'diagnostics.js': 'export function parseDiagnostics() { return []; }\n',
  'hints.js': [
    'export function explainErrno() { return null; }',
    'export function explainSignal() { return null; }',
    'export function explainWarning() { return null; }',
    'export function explainTimeout() { return null; }',
    'export function explainDiagnostic() { return null; }',
  ].join('\n'),
  'lint.js': 'export function lint() { return []; }\n',
};

function missingMentorPlugin(root, warn) {
  return {
    name: 'missing-mentor',
    setup(build) {
      build.onResolve({ filter: /^\.\.\/mentor\/[\w.-]+\.js$/ }, (args) => {
        const file = path.resolve(args.resolveDir, args.path);
        const name = path.basename(file);
        if (fs.existsSync(file) || !MENTOR_STANDINS[name]) return undefined;
        warn(`src/mentor/${name} does not exist yet: bundled a no-op stand-in`);
        return { path: name, namespace: 'mentor-standin' };
      });
      build.onLoad({ filter: /.*/, namespace: 'mentor-standin' }, (args) => ({
        contents: MENTOR_STANDINS[args.path],
        loader: 'js',
      }));
    },
  };
}

// ---------------------------------------------------------------------------
// Third-party licenses

const LICENSE_FILE_RE = /^(licen[cs]e|copying|copyright|notice)(\.(md|txt|markdown))?$/i;

/** The directory of the npm package that holds `file`, or null. */
function packageDirOf(file) {
  let dir = path.dirname(file);
  while (dir.includes(`${path.sep}node_modules${path.sep}`)) {
    const pj = path.join(dir, 'package.json');
    if (fs.existsSync(pj)) {
      try {
        if (JSON.parse(fs.readFileSync(pj, 'utf8')).name) return dir;
      } catch {
        // not the package root (or a broken file): keep looking
      }
    }
    dir = path.dirname(dir);
  }
  return null;
}

/**
 * The npm packages bundled into the given esbuild metafile inputs:
 * [{name, version, license, homepage, files: [[file name, text]]}],
 * sorted by name. `cwd` is the directory the input paths are relative to.
 */
export function bundledPackages(inputs, cwd = process.cwd()) {
  const dirs = new Set();
  for (const input of inputs) {
    const dir = packageDirOf(path.resolve(cwd, input));
    if (dir) dirs.add(dir);
  }
  const packages = [];
  for (const dir of dirs) {
    const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const files = fs.readdirSync(dir)
      .filter((f) => LICENSE_FILE_RE.test(f) && fs.statSync(path.join(dir, f)).isFile())
      .sort()
      .map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]);
    const repo = typeof pj.repository === 'string' ? pj.repository : pj.repository?.url;
    packages.push({
      name: pj.name,
      version: pj.version ?? '',
      license: typeof pj.license === 'string' ? pj.license : pj.license?.type ?? 'unknown',
      homepage: pj.homepage || (repo ? repo.replace(/^git\+/, '').replace(/\.git$/, '') : ''),
      files,
    });
  }
  return packages.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// The font files index.html preloads: the text and code faces in their
// latin subset, which every page uses.
const PRELOADED_FONTS = {
  __FONT_TEXT__: /^fonts\/atkinson-hyperlegible-next-latin-wght-normal-[\w-]+\.woff2$/,
  __FONT_MONO__: /^fonts\/atkinson-hyperlegible-mono-latin-wght-normal-[\w-]+\.woff2$/,
};

/** index.html with the hashed names of the preloaded fonts filled in. */
export function indexHtml(html, fonts) {
  let out = html;
  for (const [placeholder, re] of Object.entries(PRELOADED_FONTS)) {
    const file = fonts.find((f) => re.test(f));
    if (!file) throw new BuildError(`the stylesheet uses no font file matching ${re}, which index.html preloads`);
    out = out.replaceAll(placeholder, file);
  }
  return out;
}

/** dist/THIRD_PARTY_LICENSES.txt from bundledPackages(). */
export function thirdPartyLicenses(packages) {
  const rule = '-'.repeat(72);
  let out = `Third-party software in CodeLadder's scripts, stylesheet and fonts

CodeLadder itself is MIT-licensed. Its scripts (app.js, vm-worker.js,
lsp-worker.js) and its stylesheet (styles.css, with the fonts in
fonts/) include the npm packages below, each under its own license,
reproduced here. styles.css includes the stylesheet of @xterm/xterm;
fonts/ holds the Atkinson Hyperlegible Next and Atkinson Hyperlegible
Mono typefaces from the @fontsource-variable packages, under the SIL Open
Font License 1.1. The Linux guest the site runs (linux/) lists its
components, their licenses and their source in linux/SOURCES.md, with the
license texts in linux/licenses/. The editor's C language server
(clangd/) is LLVM's clangd, under the Apache License 2.0 with LLVM
Exceptions: see clangd/SOURCES.md and clangd/LICENSE.TXT.

${packages.map((p) => `- ${p.name} ${p.version} (${p.license})`).join('\n')}
`;
  for (const p of packages) {
    out += `\n${rule}\n${p.name} ${p.version}\nLicense: ${p.license}${p.homepage ? `\n${p.homepage}` : ''}\n`;
    for (const [name, text] of p.files) out += `\n--- ${name}\n\n${text.replace(/\s*$/, '')}\n`;
  }
  return out;
}

const log = {
  info: (msg) => console.log(msg),
  warn: (msg) => console.warn(`warning: ${msg}`),
};

export async function buildAll({
  root = ROOT,
  outDir = path.join(root, 'dist'),
  dev = false,
  allowMissing = ALLOW_MISSING_DEFAULT,
  siteUrl = SITE_URL,
  quiet = false,
} = {}) {
  const started = Date.now();
  const say = quiet ? { info() {}, warn() {} } : log;

  // Validate the exercises first, so a broken exercise fails fast.
  const { exercises } = collectExercises(root, { allowMissing });

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const vendorLinux = path.join(root, 'vendor', 'linux');
  const workerSrc = path.join(root, 'src', 'vm', 'worker.js');
  const hasLinux = fs.existsSync(vendorLinux);
  const hasWorker = fs.existsSync(workerSrc);
  if (!allowMissing && !hasLinux) throw new BuildError('vendor/linux/ does not exist: the site could not boot Linux');
  if (!allowMissing && !hasWorker) throw new BuildError('src/vm/worker.js does not exist: the site could not run Linux');

  const linuxVersion = hasLinux ? hashTree(vendorLinux) : 'none';
  const linuxFiles = hasLinux
    ? linuxFill(guestFiles(fs.readFileSync(path.join(vendorLinux, 'rootfs', 'files', '1'.padStart(16, '0')), 'utf8')), exercises)
    : [];
  if (hasLinux) copyDir(vendorLinux, path.join(outDir, 'linux'));
  else say.warn('vendor/linux/ does not exist: the site will build, but cannot boot Linux');

  const vendorClangd = path.join(root, 'vendor', 'clangd');
  const hasClangd = fs.existsSync(path.join(vendorClangd, 'clangd.wasm.gz'));
  if (!allowMissing && !hasClangd) throw new BuildError('vendor/clangd/ does not exist: run image/clangd/build.sh');
  const clangdVersion = hasClangd ? hashTree(vendorClangd) : 'none';
  if (hasClangd) writeClangd(vendorClangd, path.join(outDir, 'clangd'));
  else say.warn('vendor/clangd/ does not exist: the editor will work without the C language server');

  const entries = [
    { in: path.join(root, 'src', 'main.js'), out: 'app' },
    { in: path.join(root, 'src', 'lsp', 'worker.js'), out: 'lsp-worker' },
  ];
  if (hasWorker) entries.push({ in: workerSrc, out: 'vm-worker' });
  else say.warn('src/vm/worker.js does not exist yet: dist/vm-worker.js was not built');

  const warned = new Set();
  const define = {
    __DEV__: JSON.stringify(dev),
    __LINUX_VERSION__: JSON.stringify(linuxVersion),
    __CLANGD_VERSION__: JSON.stringify(clangdVersion),
    __SITE_URL__: JSON.stringify(siteUrl),
  };
  const bundled = await esbuild.build({
    entryPoints: entries,
    outdir: outDir,
    bundle: true,
    format: 'esm',
    minify: !dev,
    sourcemap: true,
    target: ['es2022'],
    platform: 'browser',
    legalComments: 'linked',
    metafile: true,
    logLevel: quiet ? 'silent' : 'warning',
    define,
    plugins: allowMissing ? [missingMentorPlugin(root, (m) => warned.add(m))] : [],
  });
  for (const m of warned) say.warn(m);
  // The bundled npm packages carry no license comments for legalComments
  // to collect, so their license files are gathered below, from the
  // metafiles of both builds.
  // The stylesheet bundles xterm's rules and the fonts' @font-face rules;
  // each font file it uses is written to fonts/ under a content-hashed name.
  const styles = await esbuild.build({
    entryPoints: [{ in: path.join(root, 'src', 'styles.css'), out: 'styles' }],
    outdir: outDir,
    bundle: true,
    minify: !dev,
    sourcemap: true,
    loader: { '.woff2': 'file' },
    assetNames: 'fonts/[name]-[hash]',
    metafile: true,
    logLevel: quiet ? 'silent' : 'warning',
  });
  const fonts = Object.keys(styles.metafile.outputs)
    .map((f) => path.relative(outDir, path.resolve(f)).split(path.sep).join('/'))
    .filter((f) => f.startsWith('fonts/'))
    .sort();
  const packages = bundledPackages([...Object.keys(bundled.metafile.inputs), ...Object.keys(styles.metafile.inputs)]);
  const unlicensed = packages.filter((p) => p.files.length === 0).map((p) => p.name);
  if (unlicensed.length) {
    const msg = `no license file found in the bundled package(s) ${unlicensed.join(', ')}`;
    if (!allowMissing) throw new BuildError(msg);
    say.warn(msg);
  }
  fs.writeFileSync(path.join(outDir, 'THIRD_PARTY_LICENSES.txt'), thirdPartyLicenses(packages));

  fs.writeFileSync(path.join(outDir, 'index.html'), indexHtml(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), fonts));
  if (fs.existsSync(path.join(root, 'public'))) copyDir(path.join(root, 'public'), outDir);
  const headers = path.join(outDir, '_headers');
  if (fs.existsSync(headers)) fs.writeFileSync(headers, fs.readFileSync(headers, 'utf8').replace('__LINUX_VERSION__', linuxVersion));
  fs.mkdirSync(path.join(outDir, 'harness'), { recursive: true });
  fs.copyFileSync(path.join(root, 'harness', 'ladder.h'), path.join(outDir, 'harness', 'ladder.h'));

  const { count, warnings } = writeExercises(root, outDir, { allowMissing, siteUrl });
  for (const w of warnings) say.warn(w);

  const buildId = writeServiceWorker(root, outDir, { linuxVersion, linuxFiles, clangdVersion, fonts });
  say.info(
    `built ${count} exercises into ${path.relative(process.cwd(), outDir) || '.'} ` +
      `(build ${buildId}, linux ${linuxVersion}, clangd ${clangdVersion}) in ${Date.now() - started} ms`,
  );
  return { buildId, linuxVersion, count, warnings };
}

/** allowMissing for the command line (see the top of this file). */
export function allowMissingFrom(flags, env = process.env) {
  if (flags.has('--strict') || env.CODELADDER_STRICT === '1' || env.CODELADDER_ALLOW_MISSING === '0') return false;
  if (flags.has('--allow-missing') || env.CODELADDER_ALLOW_MISSING === '1') return true;
  return ALLOW_MISSING_DEFAULT;
}

async function main(argv) {
  const known = new Set(['--dev', '--strict', '--allow-missing']);
  const unknown = argv.filter((a) => !known.has(a));
  if (unknown.length) throw new BuildError(`unknown argument ${unknown.join(' ')} (known: ${[...known].join(', ')})`);
  const flags = new Set(argv);
  await buildAll({ dev: flags.has('--dev'), allowMissing: allowMissingFrom(flags) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((err) => {
    if (err instanceof BuildError) console.error(`build failed: ${err.message}`);
    else if (Array.isArray(err?.errors)) console.error('build failed: see the esbuild errors above');
    else console.error(err);
    process.exit(1);
  });
}
