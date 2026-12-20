// Parse compiler output into Diagnostics and attach mentor hints.
//
// The website compiles with TinyCC, whose messages look like
//
//   copy_file.c:12: warning: implicit declaration of function 'open'
//   copy_file.c:20: error: ';' expected (got 'return')
//   In file included from test_copy_file.c:2:
//   copy_file.h:5: error: ...
//   tcc: error: unresolved reference to 'copy_file'
//
// Students also run `make test` locally with gcc or clang, which print
// "file:line:col: severity: message [-Wflag]" followed by the source line,
// a caret line and notes; the linker adds "undefined reference to" lines.
// Both formats are accepted.

import { explainDiagnostic } from './hints.js';
import { headerForIdentifier } from './headers.js';

// file:line[:col]: severity: message
const LOCATED_RE = /^(?!\s)(.+?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note|remark):\s*(.*)$/;
// tcc: error: message (no location: linker and driver errors)
const DRIVER_RE = /^(?:tcc|cc1|gcc|clang|cc|ld|[\w./-]*\/ld(?:\.\w+)?|[\w.-]*-ld(?:\.\w+)?):\s*(fatal error|error|warning):\s*(.*)$/;
// In file included from a.c:2:   /   (gcc continuation)  from b.h:1,
const INCLUDED_RE = /^In file included from (.+?):(\d+)(?::\d+)?[:,]\s*$/;
const INCLUDED_CONT_RE = /^\s+from (.+?):(\d+)(?::\d+)?[:,]\s*$/;
// test.c:(.text+0x1d): undefined reference to `copy_file'
const LINKER_RE = /^(?:\S*ld(?:\.\w+)?:\s+)?(.+?):\(\.[\w.$]+\+0x[0-9a-fA-F]+\):\s*(undefined reference to .*|multiple definition of .*)$/;
const LINKER_PREFIX_RE = /^\S*ld(?:\.\w+)?:\s/;
const IGNORED_RE = [
  /^@@/,                                         // runner markers (@@COMPILE, @@COMPILED 1)
  /^\s*\d*\s*\|/,                                // gcc/clang source excerpt " 4 |   code"
  /^\s*\+\+\+\s*\|/,                             // gcc fix-it " +++ |+#include <stdio.h>"
  /^\s*[~^][~^\s]*$/,                            // caret line
  /^.*: In (?:function|member function) .*:$/,   // gcc context
  /^.*: At (?:top level|global scope):$/,
  /^collect2: error: ld returned/,               // summarized by the real errors
  /^clang(?:-\d+)?: error: linker command failed/,
  /^cc1: (?:some )?warnings? being treated as errors/,
  /^make(?:\[\d+\])?: /,
  /^\d+ (?:warnings?|errors?)(?: and \d+ (?:warnings?|errors?))? generated\.$/,
];

const basename = (path) => String(path).split(/[\\/]/).pop();

const normalizeMessage = (s) => s
  .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
  .replace(/`([^`']*)'/g, "'$1'")                // ld quotes as `name'
  .trim();

// The headers a source file includes, and whether (and where) it defines
// _GNU_SOURCE: 'early' before the first #include, 'late' after it.
function includesOf(text) {
  const includes = [];
  let gnuSource = null;
  for (const line of text.split('\n')) {
    const inc = line.match(/^\s*#\s*include\s*[<"]([^>"]+)[>"]/);
    if (inc) includes.push(inc[1]);
    if (!gnuSource && /^\s*#\s*define\s+_GNU_SOURCE\b/.test(line)) gnuSource = includes.length ? 'late' : 'early';
  }
  return { includes, gnuSource };
}

// Details from the source line (and the whole file) that sharpen a hint.
function contextFor(message, sourceLine, sourceText) {
  const ctx = {};
  if (typeof sourceText === 'string') Object.assign(ctx, includesOf(sourceText));
  if (typeof sourceLine !== 'string') return ctx;
  const line = sourceLine.replace(/\/\/.*$/, '');
  const tag = line.match(/\bstruct\s+([A-Za-z_]\w*)\s+[A-Za-z_*]/);
  if (tag) ctx.structTag = tag[1];
  if (/^'[;,)]' expected|^expected '[;,)]'|^type defaults to int/.test(message)) {
    const first = line.match(/^\s*(?:(?:static|extern|const|volatile|unsigned|signed)\s+)*([A-Za-z_]\w*)\s*\**\s*[A-Za-z_]\w*/);
    if (first && (/_t$/.test(first[1]) || /^(DIR|FILE|bool)$/.test(first[1])) && headerForIdentifier(first[1])) {
      ctx.unknownType = first[1];
    }
  }
  return ctx;
}

/**
 * Parse compiler (and linker) output.
 *
 * @param {string} output  what the compiler printed (stdout and stderr together)
 * @param {object} [options]
 * @param {Object<string,string>} [options.sources]  file name -> source text,
 *   used to sharpen some hints (e.g. which `struct` is incomplete)
 * @returns {Array<{file: string|null, line: number|null, column: number|null,
 *   severity: 'error'|'warning', message: string, flag: string|null,
 *   includedFrom: string|null, notes: string[], hint: object|null}>}
 */
export function parseDiagnostics(output, options = {}) {
  if (typeof output !== 'string' || output === '') return [];
  const sources = (options && options.sources) || {};
  const sourceLines = {};
  const textOf = (file) => {
    if (!file) return undefined;
    const text = sources[basename(file)] ?? sources[file];
    return typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : undefined;
  };
  const lineOf = (file, n) => {
    if (!file || !n) return undefined;
    const key = basename(file);
    if (!(key in sourceLines)) {
      const text = textOf(file);
      sourceLines[key] = text !== undefined ? text.split('\n') : null;
    }
    return sourceLines[key] ? sourceLines[key][n - 1] : undefined;
  };

  const out = [];
  const seen = new Set();
  let includeChain = [];
  let pendingChain = false;
  let last = null;

  const push = (file, line, column, severity, rawMessage) => {
    let message = normalizeMessage(rawMessage);
    let flag = null;
    const f = message.match(/\s*\[(-W[\w=+-]+|-Werror[\w=,+-]*)\]\s*$/);
    if (f) {
      flag = f[1];
      message = message.slice(0, f.index).trim();
    }
    const includedFrom = pendingChain && includeChain.length ? includeChain[0] : null;
    pendingChain = false;
    includeChain = [];
    const key = `${file}|${line}|${severity}|${message}`;
    if (seen.has(key)) {
      last = null;
      return;
    }
    seen.add(key);
    const d = {
      file, line, column, severity, message, flag, includedFrom, notes: [],
      hint: explainDiagnostic(message, contextFor(message, lineOf(file, line), textOf(file))),
    };
    out.push(d);
    last = d;
  };

  const lines = output.replace(/\r\n?/g, '\n').split('\n');
  for (const raw of lines) {
    const text = raw.replace(/\s+$/, '');
    if (text === '') continue;

    // tcc prints one "In file included from" line per level, outermost
    // first; gcc prints the innermost first and continues with "from"
    // lines. includedFrom is the outermost one: the student's #include.
    let m = text.match(INCLUDED_RE);
    if (m) {
      const where = `${basename(m[1])}:${m[2]}`;
      if (pendingChain) includeChain.push(where);
      else includeChain = [where];
      pendingChain = true;
      continue;
    }
    m = text.match(INCLUDED_CONT_RE);
    if (m && pendingChain) {
      includeChain.unshift(`${basename(m[1])}:${m[2]}`);
      continue;
    }
    if (IGNORED_RE.some((re) => re.test(text))) continue;

    m = text.match(LINKER_RE);
    if (m) {
      push(basename(m[1]), null, null, 'error', m[2]);
      continue;
    }
    m = text.match(DRIVER_RE);
    if (m) {
      push(null, null, null, m[1] === 'warning' ? 'warning' : 'error', m[2]);
      continue;
    }
    if (LINKER_PREFIX_RE.test(text)) {
      // "/usr/bin/ld: /tmp/cc.o: in function `main':" and similar context.
      const rest = text.replace(LINKER_PREFIX_RE, '');
      if (/: in function /.test(rest)) continue;
      if (/^warning:\s/.test(rest)) {
        push(null, null, null, 'warning', rest.replace(/^warning:\s*/, ''));
      } else if (/error|cannot find|undefined|multiple definition/i.test(rest)) {
        push(null, null, null, 'error', rest.replace(/^error:\s*/, ''));
      }
      continue;
    }
    m = text.match(LOCATED_RE);
    if (m) {
      const severity = m[4];
      if (severity === 'note' || severity === 'remark') {
        if (last) last.notes.push(normalizeMessage(m[5]));
        pendingChain = false;
        includeChain = [];
        continue;
      }
      const file = basename(m[1]);
      push(file, Number(m[2]), m[3] ? Number(m[3]) : null, severity === 'warning' ? 'warning' : 'error', m[5]);
      continue;
    }
    // Anything else (a source excerpt tcc never prints, stray program
    // output) is not a diagnostic.
  }
  return out;
}
