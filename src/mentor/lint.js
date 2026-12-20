// A small static checker for Linux system-programming mistakes in C.
//
// It works on a token stream, not on raw text: comments, string literals and
// preprocessor lines can never trigger a rule by accident. On top of the
// tokens it recovers just enough structure (matching brackets, function
// definitions, simple declarations, statements, call sites) for the rules.
//
// Precision matters more than recall: a false warning on correct code
// teaches the wrong thing, so every rule fires only on patterns that are
// almost always a mistake, and stays silent when the code does something it
// cannot follow (a pointer handed to a helper, a descriptor stored in a
// struct...). Explanations live in rules.js.

import { RULES, describeFinding } from './rules.js';

// ------------------------------------------------------------- tokenizer

const PUNCTUATORS = [
  '>>=', '<<=', '...',
  '->', '++', '--', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||',
  '*=', '/=', '%=', '+=', '-=', '&=', '^=', '|=', '##',
];
const SINGLE_PUNCT = new Set('{}[]()<>;:,.?!~+-*/%&|^=#');

const isIdentStart = (c) => /[A-Za-z_]/.test(c) || c.charCodeAt(0) >= 0x80;
const isIdentChar = (c) => /[A-Za-z0-9_]/.test(c) || c.charCodeAt(0) >= 0x80;
const isDigit = (c) => c >= '0' && c <= '9';

/**
 * Split C source into tokens: {type, value, line, col, start, end}.
 * type is one of ident, number, string, char, punct, comment, pp, other.
 * line and col are 1-based; start/end are offsets into the source.
 */
export function tokenize(src) {
  const tokens = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  let atLineStart = true;
  const n = src.length;

  const push = (type, start, end, startLine, startCol) => {
    tokens.push({ type, value: src.slice(start, end), line: startLine, col: startCol, start, end });
  };
  // Advance over [i, end) keeping track of newlines.
  const advanceTo = (end) => {
    for (; i < end; i++) {
      if (src[i] === '\n') {
        line++;
        lineStart = i + 1;
      }
    }
  };

  while (i < n) {
    const c = src[i];
    if (c === '\n') {
      line++;
      i++;
      lineStart = i;
      atLineStart = true;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') {
      i++;
      continue;
    }
    // Line continuation outside a directive.
    if (c === '\\' && (src[i + 1] === '\n' || (src[i + 1] === '\r' && src[i + 2] === '\n'))) {
      advanceTo(i + (src[i + 1] === '\n' ? 2 : 3));
      continue;
    }

    const start = i;
    const startLine = line;
    const startCol = i - lineStart + 1;

    if (c === '/' && src[i + 1] === '/') {
      let end = src.indexOf('\n', i);
      if (end < 0) end = n;
      i = end;
      push('comment', start, end, startLine, startCol);
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      let end = src.indexOf('*/', i + 2);
      end = end < 0 ? n : end + 2;
      advanceTo(end);
      push('comment', start, end, startLine, startCol);
      continue;
    }
    if (c === '#' && atLineStart) {
      // A preprocessor directive runs to the end of the line, including
      // backslash continuations.
      let j = i;
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\' && src[j + 1] === '\n') j += 2;
        else if (src[j] === '\\' && src[j + 1] === '\r' && src[j + 2] === '\n') j += 3;
        else j++;
      }
      advanceTo(j);
      push('pp', start, j, startLine, startCol);
      continue;
    }
    atLineStart = false;

    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') {
        j += src[j] === '\\' ? 2 : 1;
      }
      if (src[j] === c) j++;
      i = Math.min(j, n);
      push(c === '"' ? 'string' : 'char', start, i, startLine, startCol);
      continue;
    }
    if (isDigit(c) || (c === '.' && isDigit(src[i + 1] || ''))) {
      let j = i + 1;
      while (j < n) {
        const d = src[j];
        if (isIdentChar(d) || d === '.') j++;
        else if ((d === '+' || d === '-') && (/[pP]/.test(src[j - 1]) ||
                 (/[eE]/.test(src[j - 1]) && !/^0[xX]/.test(src.slice(i, j))))) j++;
        else break;
      }
      i = j;
      push('number', start, i, startLine, startCol);
      continue;
    }
    if (isIdentStart(c)) {
      let j = i + 1;
      while (j < n && isIdentChar(src[j])) j++;
      // String and character prefixes: L"..", u8"..", u'..'
      if ((src[j] === '"' || src[j] === "'") && /^(L|u|U|u8)$/.test(src.slice(i, j))) {
        const q = src[j];
        let k = j + 1;
        while (k < n && src[k] !== q && src[k] !== '\n') k += src[k] === '\\' ? 2 : 1;
        if (src[k] === q) k++;
        i = Math.min(k, n);
        push(q === '"' ? 'string' : 'char', start, i, startLine, startCol);
        continue;
      }
      i = j;
      push('ident', start, i, startLine, startCol);
      continue;
    }
    const three = src.slice(i, i + 3);
    const two = src.slice(i, i + 2);
    if (PUNCTUATORS.includes(three)) {
      i += 3;
      push('punct', start, i, startLine, startCol);
      continue;
    }
    if (PUNCTUATORS.includes(two)) {
      i += 2;
      push('punct', start, i, startLine, startCol);
      continue;
    }
    i++;
    push(SINGLE_PUNCT.has(c) ? 'punct' : 'other', start, i, startLine, startCol);
  }
  return tokens;
}

// ------------------------------------------------------------- vocabulary

const KEYWORDS = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum',
  'extern', 'float', 'for', 'goto', 'if', 'inline', 'int', 'long', 'register', 'restrict', 'return',
  'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef', 'union', 'unsigned', 'void',
  'volatile', 'while', '_Bool', '_Noreturn', '_Static_assert', '_Alignas', '_Alignof', '_Atomic',
]);
const STORAGE = new Set(['static', 'extern', 'register', 'auto', 'typedef', 'inline', '_Noreturn', '_Thread_local', '__thread']);
const QUALIFIERS = new Set(['const', 'volatile', 'restrict', '_Atomic']);
const BASIC_TYPES = new Set([
  'void', 'char', 'short', 'int', 'long', 'float', 'double', 'signed', 'unsigned', '_Bool', 'bool',
]);
const KNOWN_TYPE_NAMES = new Set(['size_t', 'ssize_t', 'ptrdiff_t', 'FILE', 'DIR', 'bool']);
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);

// ------------------------------------------------------------- structure

class Model {
  constructor(source, all) {
    this.source = source;
    this.toks = all.filter((t) => t.type !== 'comment' && t.type !== 'pp');
    this.comments = all.filter((t) => t.type === 'comment');
    this.directives = all.filter((t) => t.type === 'pp');
    this.match = matchBrackets(this.toks);
    this.typedefs = new Set();
    this.functions = [];
    this.globals = [];
    this.statements = [];
    this.stmtStartByEnd = new Map();
    this.findStructure();
    this.findStatements();
  }

  /** Is there a preprocessor line between tokens a and b (e.g. #else)? */
  directiveBetween(a, b) {
    const from = this.toks[a].end;
    const to = this.toks[b].start;
    return this.directives.some((d) => d.start >= from && d.end <= to);
  }

  v(i) {
    const t = this.toks[i];
    return t ? t.value : undefined;
  }

  isIdent(i) {
    const t = this.toks[i];
    return !!t && t.type === 'ident' && !KEYWORDS.has(t.value);
  }

  isTypeName(value) {
    return BASIC_TYPES.has(value) || KNOWN_TYPE_NAMES.has(value) || this.typedefs.has(value) ||
      (/_t$/.test(value) && value.length > 2);
  }

  looksLikeType(i, lenient) {
    const v = this.v(i);
    const next = this.v(i + 1);
    const nextIdent = this.isIdent(i + 1);
    if (this.isTypeName(v)) return nextIdent || next === '*' || QUALIFIERS.has(next);
    if (lenient === 'any') return nextIdent || next === '*';
    if (lenient === 'ident') return nextIdent;
    return false;
  }

  /** Index after the bracket group opening at i (or i + 1 when unmatched). */
  skip(i) {
    const m = this.match[i];
    return m > i ? m + 1 : i + 1;
  }

  /**
   * Parse a declaration starting at token i, stopping before `limit`.
   * Returns {decls, end} where end is the index of the terminating token, or
   * null when the tokens at i do not start a declaration.
   *
   * Types declared in the exercise header are unknown here, so `lenient`
   * says when an unknown identifier may still be taken as a type name:
   * 'ident' when the next token is an identifier ("Point p;" can only be a
   * declaration), 'any' also before '*' (safe at top level and in parameter
   * lists, where expressions cannot appear).
   */
  parseDeclaration(i, limit = this.toks.length, lenient = 'none') {
    const spec = [];
    const quals = new Set();
    let isStatic = false;
    let isTypedef = false;
    let isExtern = false;
    let hasBase = false;
    while (i < limit) {
      const t = this.toks[i];
      const v = t.value;
      if (STORAGE.has(v)) {
        if (v === 'static') isStatic = true;
        if (v === 'typedef') isTypedef = true;
        if (v === 'extern') isExtern = true;
        i++;
      } else if (QUALIFIERS.has(v)) {
        quals.add(v);
        i++;
      } else if (v === 'struct' || v === 'union' || v === 'enum') {
        spec.push(v);
        hasBase = true;
        i++;
        if (this.isIdent(i)) spec.push(this.v(i++));
        if (this.v(i) === '{') i = this.skip(i);
      } else if (BASIC_TYPES.has(v)) {
        spec.push(v);
        hasBase = true;
        i++;
      } else if (t.type === 'ident' && !KEYWORDS.has(v) && !hasBase && this.looksLikeType(i, lenient)) {
        spec.push(v);
        hasBase = true;
        i++;
      } else {
        break;
      }
    }
    if (!hasBase) return null;

    const decls = [];
    while (i < limit) {
      let stars = 0;
      while (i < limit && (this.v(i) === '*' || QUALIFIERS.has(this.v(i)))) {
        if (this.v(i) === '*') stars++;
        i++;
      }
      if (this.v(i) === '(') {
        // Function pointer or other complex declarator: skip the rest.
        while (i < limit && this.v(i) !== ';' && this.v(i) !== '{') {
          i = this.v(i) === '(' || this.v(i) === '[' ? this.skip(i) : i + 1;
        }
        return { decls, end: i };
      }
      if (!this.isIdent(i)) return decls.length ? { decls, end: i } : (spec.length ? { decls, end: i } : null);
      const nameIdx = i++;
      const dims = [];
      while (this.v(i) === '[') {
        const close = this.match[i];
        dims.push(close > i ? this.toks.slice(i + 1, close).map((t) => t.value).join(' ') : '');
        i = this.skip(i);
      }
      let isFunc = false;
      let paramsOpen = -1;
      if (this.v(i) === '(') {
        isFunc = true;
        paramsOpen = i;
        i = this.skip(i);
      }
      let initStart = -1;
      let initEnd = -1;
      if (this.v(i) === '=') {
        initStart = i + 1;
        i++;
        while (i < limit && this.v(i) !== ',' && this.v(i) !== ';') {
          i = '([{'.includes(this.v(i)) ? this.skip(i) : i + 1;
        }
        initEnd = i;
      }
      decls.push({
        name: this.v(nameIdx), nameIdx, spec, quals, stars, isArray: dims.length > 0, dims,
        isFunc, paramsOpen, isStatic, isTypedef, isExtern,
        hasInit: initStart >= 0, initStart, initEnd,
      });
      if (this.v(i) === ',') {
        i++;
        continue;
      }
      break;
    }
    return { decls, end: i };
  }

  findStructure() {
    const toks = this.toks;
    // Pass 1: typedef names, so later declarations can use them.
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].value !== 'typedef') continue;
      const d = this.parseDeclaration(i);
      if (d) for (const x of d.decls) this.typedefs.add(x.name);
    }
    // Pass 2: top level: function definitions and global declarations.
    let i = 0;
    while (i < toks.length) {
      const v = toks[i].value;
      if (v === ';') {
        i++;
        continue;
      }
      if (v === '{' || v === '(' || v === '[') {
        i = this.skip(i);
        continue;
      }
      const d = this.parseDeclaration(i, this.toks.length, 'any');
      if (d && d.decls.length === 1 && d.decls[0].isFunc && this.v(d.end) === '{') {
        const decl = d.decls[0];
        const bodyOpen = d.end;
        const bodyClose = this.match[bodyOpen] > bodyOpen ? this.match[bodyOpen] : toks.length - 1;
        this.addFunction(decl, bodyOpen, bodyClose);
        i = bodyClose + 1;
        continue;
      }
      if (d && d.decls.length) {
        for (const x of d.decls) if (!x.isFunc && !x.isTypedef) this.globals.push(x);
        i = Math.max(d.end, i + 1);
        continue;
      }
      i++;
    }
  }

  addFunction(decl, bodyOpen, bodyClose) {
    const paramsClose = this.match[decl.paramsOpen];
    const params = [];
    let start = decl.paramsOpen + 1;
    for (let k = start; k <= paramsClose; k++) {
      const v = this.v(k);
      if (v === '(' || v === '[') {
        k = this.skip(k) - 1;
        continue;
      }
      if (v === ',' || k === paramsClose) {
        const p = this.parseDeclaration(start, k, 'any');
        if (p) for (const x of p.decls) params.push({ ...x, isParam: true });
        start = k + 1;
      }
    }
    const fn = {
      name: decl.name, nameIdx: decl.nameIdx, retSpec: decl.spec, retStars: decl.stars,
      paramsOpen: decl.paramsOpen, paramsClose, bodyOpen, bodyClose, params, locals: [],
    };
    // Local declarations: at statement starts inside the body, including the
    // first clause of a for header.
    for (let k = bodyOpen + 1; k < bodyClose; k++) {
      const prev = this.v(k - 1);
      const atStart = prev === '{' || prev === '}' || prev === ';' ||
        (prev === '(' && this.v(k - 2) === 'for');
      if (!atStart) continue;
      const d = this.parseDeclaration(k, bodyClose, 'ident');
      if (!d || !d.decls.length) continue;
      for (const x of d.decls) if (!x.isFunc && !x.isTypedef) fn.locals.push({ ...x, stmtEnd: d.end });
    }
    this.functions.push(fn);
  }

  functionAt(i) {
    return this.functions.find((f) => i > f.bodyOpen && i < f.bodyClose) || null;
  }

  /** All declarations named `name` visible in fn (params, locals, globals). */
  declsNamed(fn, name) {
    const own = fn ? [...fn.params, ...fn.locals].filter((d) => d.name === name) : [];
    return own.length ? own : this.globals.filter((d) => d.name === name);
  }

  /**
   * Statements ending in `;` outside parentheses, with leading labels and
   * if/while/for/switch/else/do headers stripped: {start, end}.
   */
  findStatements() {
    const toks = this.toks;
    const parenDepth = new Array(toks.length).fill(0);
    let depth = 0;
    for (let i = 0; i < toks.length; i++) {
      const v = toks[i].value;
      if (v === ')' && depth > 0) depth--;
      parenDepth[i] = depth;
      if (v === '(') depth++;
    }
    this.parenDepth = parenDepth;
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].value !== ';' || parenDepth[i] > 0) continue;
      let j = i - 1;
      while (j >= 0) {
        const v = toks[j].value;
        if (v === ';' || v === '{') break;
        if (v === ')' || v === ']') {
          const m = this.match[j];
          j = m >= 0 && m < j ? m - 1 : j - 1;
          continue;
        }
        if (v === '}') {
          const m = this.match[j];
          // An initializer or compound literal belongs to this statement;
          // a block after if/while/for/switch (...) ends the previous one.
          if (m >= 0 && m < j) {
            const before = this.v(m - 1);
            let literal = ['=', ',', '(', 'return'].includes(before);
            if (before === ')') {
              const po = this.match[m - 1];
              literal = po >= 0 && !['if', 'while', 'for', 'switch'].includes(this.v(po - 1)) &&
                !this.isIdent(po - 1);
            }
            if (literal) {
              j = m - 1;
              continue;
            }
          }
          break;
        }
        j--;
      }
      const start = this.stripHeaders(j + 1, i);
      this.statements.push({ start, end: i });
      this.stmtStartByEnd.set(i, start);
    }
  }

  stripHeaders(s, end) {
    for (;;) {
      const v = this.v(s);
      if (s >= end) return s;
      if (v === 'else' || v === 'do') {
        s++;
      } else if ((v === 'if' || v === 'while' || v === 'for' || v === 'switch') && this.v(s + 1) === '(') {
        s = this.skip(s + 1);
      } else if (v === 'case') {
        let k = s + 1;
        while (k < end && this.v(k) !== ':') k = '([{'.includes(this.v(k)) ? this.skip(k) : k + 1;
        s = k + 1;
      } else if ((v === 'default' || this.isIdent(s)) && this.v(s + 1) === ':') {
        s += 2;
      } else {
        return s;
      }
    }
  }

  /** Tokens of a top-level range (start..end exclusive), skipping nested groups. */
  *topLevel(start, end) {
    for (let k = start; k < end; k++) {
      yield k;
      const v = this.v(k);
      if (v === '(' || v === '[' || v === '{') {
        const m = this.match[k];
        if (m > k && m < end) k = m;
      }
    }
  }

  /** Clauses of a for header: [[s, e], [s, e], [s, e]] (end exclusive), or null. */
  forClauses(open) {
    const close = this.match[open];
    if (!(close > open)) return null;
    const semis = [];
    for (const k of this.topLevel(open + 1, close)) if (this.v(k) === ';') semis.push(k);
    if (semis.length !== 2) return null;
    return [[open + 1, semis[0]], [semis[0] + 1, semis[1]], [semis[1] + 1, close]];
  }

  /** Range [start, end] of the statement or block that follows index i. */
  bodyAfter(i) {
    if (this.v(i) === '{') return [i, this.match[i] > i ? this.match[i] : this.toks.length - 1];
    let k = i;
    while (k < this.toks.length && this.v(k) !== ';') {
      k = '([{'.includes(this.v(k)) ? this.skip(k) : k + 1;
    }
    return [i, k];
  }
}

function matchBrackets(toks) {
  const match = new Array(toks.length).fill(-1);
  const stack = [];
  const pairs = { ')': '(', ']': '[', '}': '{' };
  for (let i = 0; i < toks.length; i++) {
    const v = toks[i].value;
    if (toks[i].type !== 'punct') continue;
    if (v === '(' || v === '[' || v === '{') {
      stack.push(i);
    } else if (pairs[v]) {
      // Pop until the right kind of opener (tolerates unbalanced code).
      for (let s = stack.length - 1; s >= 0; s--) {
        if (toks[stack[s]].value === pairs[v]) {
          const open = stack[s];
          stack.length = s;
          match[open] = i;
          match[i] = open;
          break;
        }
      }
    }
  }
  return match;
}


// ------------------------------------------------------------- helpers

const isZero = (v) => /^0+[uUlL]*$/.test(v || '') || /^0[xX]0+$/.test(v || '');
const isIntLiteral = (v) => /^(?:0[xX][0-9a-fA-F]+|[0-9]+)[uUlL]*$/.test(v || '');
const intValue = (v) => {
  const s = v.replace(/[uUlL]+$/, '');
  return /^0[xX]/.test(s) ? parseInt(s, 16) : /^0[0-7]+$/.test(s) ? parseInt(s, 8) : parseInt(s, 10);
};

const EXEC_FUNCTIONS = new Set(['execv', 'execve', 'execvp', 'execvpe', 'execl', 'execlp', 'execle', 'fexecve']);
const TERMINATORS = new Set(['_exit', '_Exit', 'exit', 'abort', 'pthread_exit', 'quick_exit']);
const WAIT_FUNCTIONS = new Set(['wait', 'waitpid', 'wait3', 'wait4', 'waitid']);
const MUST_CHECK = new Set([
  'open', 'openat', 'creat', 'read', 'pread', 'recv', 'recvfrom', 'pipe', 'pipe2', 'fork',
  'socket', 'socketpair', 'accept', 'accept4', 'bind', 'listen', 'connect', 'mmap', 'malloc',
  'calloc', 'realloc', 'strdup', 'opendir', 'fdopendir', 'fopen', 'fdopen', 'dup',
  'pthread_create', 'shm_open', 'eventfd', 'timerfd_create', 'epoll_create', 'epoll_create1',
]);
const WRITE_LIKE = new Set(['write', 'send', 'sendto', 'pwrite']);
const READ_LIKE = new Set(['read', 'recv', 'pread']);
// Not async-signal-safe (man 7 signal-safety) and commonly called by mistake.
const SIGNAL_UNSAFE = new Set([
  'printf', 'fprintf', 'sprintf', 'snprintf', 'vprintf', 'vfprintf', 'vsnprintf', 'dprintf',
  'puts', 'fputs', 'putchar', 'fputc', 'putc', 'fflush', 'fopen', 'fclose', 'fwrite', 'fread',
  'fgets', 'perror', 'malloc', 'calloc', 'realloc', 'free', 'strdup', 'exit', 'strerror',
  'syslog', 'pthread_mutex_lock', 'pthread_mutex_unlock', 'pthread_cond_signal',
  'pthread_cond_broadcast', 'pthread_cond_wait', 'atexit', 'getenv', 'setenv', 'localtime',
]);
// Functions that read a string up to its '\0'.
const STRING_CONSUMERS = new Set([
  'strlen', 'strcmp', 'strcpy', 'strcat', 'strchr', 'strrchr', 'strstr', 'strdup', 'atoi',
  'atol', 'atoll', 'atof', 'strtol', 'strtoul', 'strtoll', 'strtoull', 'strtod', 'sscanf',
  'puts', 'fputs', 'strspn', 'strcspn', 'strtok', 'strcasecmp',
]);
const SIZED_BUFFER_CALLS = new Set([
  'read', 'write', 'pread', 'pwrite', 'recv', 'send', 'memset', 'memcpy', 'memmove', 'memcmp',
  'fgets', 'snprintf', 'strncpy', 'strncat', 'readlink', 'getcwd', 'recvfrom', 'sendto',
  'fread', 'fwrite', 'strncmp', 'memchr', 'vsnprintf', 'getline',
]);
const FD_SOURCES = new Set(['open', 'openat', 'creat', 'socket', 'accept', 'accept4', 'dup']);
// Calls that use a descriptor without taking ownership of it.
const FD_BORROWERS = new Set([
  'read', 'write', 'pread', 'pwrite', 'lseek', 'fstat', 'fsync', 'fdatasync', 'ftruncate',
  'fchmod', 'fchown', 'fcntl', 'ioctl', 'send', 'recv', 'sendto', 'recvfrom', 'sendmsg',
  'recvmsg', 'bind', 'listen', 'connect', 'accept', 'accept4', 'getsockname', 'getpeername',
  'setsockopt', 'getsockopt', 'shutdown', 'dup', 'dup2', 'dup3', 'mmap', 'isatty', 'flock',
  'sendfile', 'posix_fadvise', 'fallocate', 'dprintf', 'readv', 'writev',
]);
const DIR_BORROWERS = new Set(['readdir', 'readdir_r', 'dirfd', 'rewinddir', 'telldir', 'seekdir']);
const FILE_BORROWERS = new Set([
  'fprintf', 'fputs', 'fgets', 'fread', 'fwrite', 'fscanf', 'fflush', 'fseek', 'ftell', 'feof',
  'ferror', 'getc', 'fgetc', 'putc', 'fputc', 'fileno', 'getline', 'getdelim', 'rewind',
  'setvbuf', 'setbuf', 'clearerr', 'vfprintf', 'ungetc', 'fseeko', 'ftello',
]);
const STDOUT_WRITERS = new Set(['printf', 'puts', 'putchar', 'vprintf']);
const STREAM_WRITERS = new Set(['fprintf', 'fputs', 'fputc', 'putc', 'fwrite', 'vfprintf']);
// Cleanup calls on an error path that can change errno. (Printing the error
// first, with perror or fprintf, is a different style: the error has been
// reported, so errno no longer matters.)
const CLOBBERS_ERRNO = new Set([
  'close', 'closedir', 'fclose', 'unlink', 'rmdir', 'remove', 'munmap', 'kill', 'waitpid', 'wait',
]);
const NULL_POINTERS = (toks) => {
  const s = toks.join(' ');
  return /^(?:NULL|0|0L|nullptr|\( (?:const )?(?:char|void) \* (?:const )?\) (?:NULL|0)|\( \( void \* \) 0 \))$/.test(s);
};

/** Model plus the call sites and per-function lookups the rules share. */
function analyze(m) {
  const calls = [];
  for (const fn of m.functions) {
    for (let i = fn.bodyOpen + 1; i < fn.bodyClose; i++) {
      const t = m.toks[i];
      if (t.type !== 'ident' || KEYWORDS.has(t.value) || m.v(i + 1) !== '(') continue;
      const prev = m.v(i - 1);
      if (prev === '.' || prev === '->') continue;
      const open = i + 1;
      const close = m.match[open];
      if (!(close > open)) continue;
      calls.push({ name: t.value, idx: i, open, close, args: splitArgs(m, open, close), fn });
    }
  }
  m.calls = calls;
  // Statement containing each token: statements sorted by end.
  m.stmts = [...m.statements].sort((a, b) => a.end - b.end);
  return m;
}

function splitArgs(m, open, close) {
  const args = [];
  let start = open + 1;
  if (start === close) return args;
  for (const k of m.topLevel(open + 1, close)) {
    if (m.v(k) === ',') {
      args.push([start, k]);
      start = k + 1;
    }
  }
  args.push([start, close]);
  return args;
}

const argText = (m, [s, e]) => m.toks.slice(s, e).map((t) => t.value);
const argIs = (m, range, name) => range && range[1] - range[0] === 1 && m.v(range[0]) === name;
/** Is the parenthesized group opening at s a cast such as `(pid_t)` or `(void *)`? */
function isCast(m, s) {
  if (m.v(s) !== '(' || !(m.match[s] > s)) return false;
  const inner = m.toks.slice(s + 1, m.match[s]);
  return inner.length > 0 && inner.every((t) => t.type === 'ident' || t.value === '*') &&
    inner.some((t) => t.value === '*' || BASIC_TYPES.has(t.value) || /_t$/.test(t.value) ||
      t.value === 'struct' || m.typedefs.has(t.value));
}
/** Index of the first token after a cast at s (s itself when there is none). */
const castEnd = (m, s) => (isCast(m, s) ? m.match[s] + 1 : s);

/** Argument tokens without a leading cast "(type *)". */
function stripCast(m, [s, e]) {
  if (isCast(m, s) && m.match[s] < e - 1) return [m.match[s] + 1, e];
  return [s, e];
}

/** Name of the variable a call's result is assigned to (`x = call(...)`, `T x = call(...)`), or null. */
function assignedTo(m, callIdx) {
  let k = callIdx - 1;
  // A cast in front of the call: x = (struct counter *) mmap(...)
  if (m.v(k) === ')' && m.match[k] >= 0 && m.match[k] < k) {
    const inner = m.toks.slice(m.match[k] + 1, k);
    if (inner.length && inner.every((t) => t.type === 'ident' || t.value === '*')) k = m.match[k] - 1;
  }
  if (m.v(k) !== '=' || !m.isIdent(k - 1)) return null;
  const before = m.v(k - 2);
  if (before === '.' || before === '->' || before === ']') return null;
  return { name: m.v(k - 1), idx: k - 1 };
}

/** Is the call the whole statement, its result thrown away (and not cast to void)? */
function isDiscarded(m, call) {
  if (m.v(call.close + 1) !== ';') return false;
  const prev = m.v(call.idx - 1);
  if (prev === ')' ) {
    // (void)call(...) is an explicit discard; if/while/for (...) call(...); is a statement.
    const open = m.match[call.idx - 1];
    if (open >= 0 && m.v(open + 1) === 'void' && m.v(open + 2) === ')') return false;
    return ['if', 'while', 'for'].includes(m.v(open - 1));
  }
  // After a label or `case X:` the call starts the statement; after the ':'
  // of a ?: it is the last operand of an expression whose value is used.
  if (prev === ':') return m.stmtStartByEnd.get(call.close + 1) === call.idx;
  return prev === ';' || prev === '{' || prev === '}' || prev === 'else' || prev === 'do';
}

/** Occurrences of identifier `name` in [from, to), not as a struct field. */
function uses(m, name, from, to) {
  const out = [];
  for (let k = from; k < to; k++) {
    if (m.toks[k].type === 'ident' && m.v(k) === name && m.v(k - 1) !== '.' && m.v(k - 1) !== '->') out.push(k);
  }
  return out;
}

/**
 * The comparison an occurrence of a variable takes part in, normalized so
 * the variable is on the left: {op, value} with value a string such as
 * '-1', '0', 'NULL' ('!' for `!x`), or null. With `end`, the expression is
 * the token range [k, end] (a call) instead of one variable.
 */
function comparisonAt(m, k, end = k) {
  let s = k;
  let e = end;
  // (x = call(...)) == -1
  if (end === k && m.v(k + 1) === '=' && m.v(k - 1) === '(' && m.match[k - 1] > k) {
    s = k - 1;
    e = m.match[k - 1];
  }
  const OPS = ['==', '!=', '<', '<=', '>', '>='];
  const FLIP = { '==': '==', '!=': '!=', '<': '>', '<=': '>=', '>': '<', '>=': '<=' };
  const after = m.v(e + 1);
  if (OPS.includes(after)) {
    // Skip a cast in front of the value: (pid_t)-1, (void *)0, (ssize_t)-1
    const v = castEnd(m, e + 2);
    let val = m.v(v);
    if (val === '-' && isIntLiteral(m.v(v + 1))) val = '-' + m.v(v + 1);
    return { op: after, value: val };
  }
  const before = m.v(s - 1);
  if (OPS.includes(before)) {
    let val = m.v(s - 2);
    if (isIntLiteral(val) && m.v(s - 3) === '-') val = '-' + val;
    return { op: FLIP[before], value: val };
  }
  if (before === '!') return { op: '!', value: null };
  return null;
}

/** Ranges of loop bodies (and headers) in fn: [[start, end]]. */
function loopRanges(m, fn) {
  const out = [];
  for (let i = fn.bodyOpen + 1; i < fn.bodyClose; i++) {
    const v = m.v(i);
    if ((v === 'for' || v === 'while') && m.v(i + 1) === '(') {
      const close = m.match[i + 1];
      if (!(close > i)) continue;
      // The while of do { } while (...); has no body of its own.
      if (v === 'while' && m.v(i - 1) === '}' && m.v(m.match[i - 1] - 1) === 'do') continue;
      const [, end] = m.bodyAfter(close + 1);
      out.push([i, end]);
    } else if (v === 'do') {
      const [, end] = m.bodyAfter(i + 1);
      let stop = end + 1;
      if (m.v(stop) === 'while' && m.v(stop + 1) === '(') stop = m.match[stop + 1];
      out.push([i, stop]);
    }
  }
  return out;
}
const inside = (ranges, i) => ranges.some(([s, e]) => i > s && i <= e);

/** Variables assigned the result of fork() in fn. */
function forkVars(m, fn) {
  const names = new Set();
  for (const c of m.calls) {
    if (c.fn !== fn || c.name !== 'fork') continue;
    const a = assignedTo(m, c.idx);
    if (a) names.add(a.name);
  }
  return names;
}

/** Token ranges [start, end] of the code that only the child runs. */
function childBlocks(m, fn) {
  const vars = forkVars(m, fn);
  const blocks = [];
  const isForkExpr = (s, e) => {
    // fork()  |  (x = fork())  |  x  (x a fork variable)
    const toks = m.toks.slice(s, e).map((t) => t.value);
    if (toks.length === 1 && vars.has(toks[0])) return true;
    if (toks.join(' ') === 'fork ( )' || /^[A-Za-z_]\w* = fork \( \)$/.test(toks.join(' '))) return true;
    if (toks[0] === '(' && m.match[s] === e - 1) {
      const inner = toks.slice(1, -1).join(' ');
      return /^[A-Za-z_]\w* = fork \( \)$/.test(inner);
    }
    return false;
  };
  // Was fork failure (-1) handled before token i? Then `pid > 0` means "not the child".
  const failureHandledBefore = (i) => [...vars].some((name) => uses(m, name, fn.bodyOpen + 1, i).some((k) => {
    const cmp = comparisonAt(m, k);
    return cmp && (cmp.value === '-1' || (cmp.op === '<' && isZero(cmp.value)));
  }));
  for (let i = fn.bodyOpen + 1; i < fn.bodyClose; i++) {
    const v = m.v(i);
    if (v === 'if' && m.v(i + 1) === '(') {
      const open = i + 1;
      const close = m.match[open];
      if (!(close > open)) continue;
      // child: if (pid == 0) / if (!pid) {child}
      // parent: if (pid) / if (pid != 0) / if (pid > 0) {parent} else {child}
      let child = false;
      let parent = false;
      const top = [...m.topLevel(open + 1, close)];
      const cmps = top.filter((k) => ['==', '!=', '>', '<'].includes(m.v(k)));
      if (top.some((k) => ['&&', '||', '?', ','].includes(m.v(k)))) {
        // not a plain test of the fork result
      } else if (cmps.length === 1) {
        const k = cmps[0];
        const op = m.v(k);
        // Normalize to <forkexpr> op 0.
        let norm = null;
        if (isZero(m.v(k + 1)) && k + 2 === close && isForkExpr(open + 1, k)) norm = op;
        else if (isZero(m.v(k - 1)) && k - 1 === open + 1 && isForkExpr(k + 1, close)) norm = { '>': '<', '<': '>' }[op] || op;
        if (norm === '==') child = true;
        if (norm === '!=') parent = true;
        if (norm === '>' && failureHandledBefore(i)) parent = true;
      } else if (cmps.length === 0) {
        if (m.v(open + 1) === '!' && top.length >= 2 && isForkExpr(open + 2, close)) child = true;
        else if (isForkExpr(open + 1, close)) parent = true;
      }
      const [s, e] = m.bodyAfter(close + 1);
      if (child) {
        blocks.push([s, e]);
      } else if (parent) {
        if (m.v(e + 1) === 'else') {
          // A plain else is the child; an else-if chain is examined on its own.
          if (m.v(e + 2) !== 'if') blocks.push(m.bodyAfter(e + 2));
        } else if (m.v(i - 1) !== 'else' && alwaysLeaves(m, s, e)) {
          // if (pid) { ...; return ...; }  followed by the child's code
          const blockEnd = enclosingBlockEnd(m, fn, i);
          if (blockEnd > e + 1) blocks.push([e + 1, blockEnd - 1]);
        }
      }
    } else if (v === 'switch' && m.v(i + 1) === '(') {
      const open = i + 1;
      const close = m.match[open];
      if (!(close > open) || !isForkExpr(open + 1, close) || m.v(close + 1) !== '{') continue;
      const bOpen = close + 1;
      const bClose = m.match[bOpen];
      if (!(bClose > bOpen)) continue;
      const labels = [];
      for (const k of m.topLevel(bOpen + 1, bClose)) {
        if (m.v(k) === 'case' || (m.v(k) === 'default' && m.v(k + 1) === ':')) labels.push(k);
      }
      for (let l = 0; l < labels.length; l++) {
        const k = labels[l];
        if (m.v(k) === 'case' && isZero(m.v(k + 1)) && m.v(k + 2) === ':') {
          blocks.push([k + 3, l + 1 < labels.length ? labels[l + 1] - 1 : bClose - 1]);
        }
      }
    }
  }
  return blocks;
}

/** Does the statement or block [s, e] always end in a return or a call that ends the process? */
function alwaysLeaves(m, s, e) {
  const last = m.v(s) === '{' ? e - 1 : e;
  if (m.v(last) !== ';') return false;
  const start = m.stmtStartByEnd.get(last);
  if (start === undefined || start < s) return false;
  if (m.v(start) === 'return') return true;
  const name = m.v(start);
  return m.isIdent(start) && m.v(start + 1) === '(' && (TERMINATORS.has(name) || terminatesProcess(m, name));
}

/** Index of the `}` that closes the innermost block around token i in fn. */
function enclosingBlockEnd(m, fn, i) {
  for (let k = i - 1; k > fn.bodyOpen; k--) {
    const v = m.v(k);
    if (v === '}' && m.match[k] >= 0 && m.match[k] < k) k = m.match[k];
    else if (v === '{') return m.match[k] > k ? m.match[k] : fn.bodyClose;
  }
  return fn.bodyClose;
}

/** Names of functions installed as signal handlers. */
function signalHandlers(m) {
  const names = new Set();
  const take = (k) => {
    let j = k;
    if (m.v(j) === '&') j++;
    if (m.isIdent(j) && !['SIG_IGN', 'SIG_DFL', 'SIG_ERR', 'NULL'].includes(m.v(j))) names.add(m.v(j));
  };
  m.toks.forEach((t, i) => {
    if ((t.value === 'sa_handler' || t.value === 'sa_sigaction') && m.v(i + 1) === '=') take(i + 2);
  });
  for (const c of m.calls) {
    if ((c.name === 'signal' || c.name === 'sigset') && c.args.length === 2) {
      const [s, e] = c.args[1];
      if (e - s === 1 || (e - s === 2 && m.v(s) === '&')) take(s);
    }
  }
  return names;
}

/** The innermost call that has token k inside one of its arguments, or null. */
function callAround(m, k) {
  let best = null;
  for (const c of m.calls) {
    if (c.open < k && k < c.close && (!best || c.open > best.open)) best = c;
  }
  return best;
}
/** The argument range of `call` that contains token k. */
const argAround = (call, k) => call.args.find((r) => r[0] <= k && k < r[1]) || null;

const functionNamed = (m, name) => m.functions.find((f) => f.name === name) || null;
const callsIn = (m, fn) => m.calls.filter((c) => c.fn === fn);
const localDecl = (m, fn, name) => [...fn.locals, ...fn.params].find((d) => d.name === name) || null;
const declOf = (m, fn, name) => localDecl(m, fn, name) || m.globals.find((d) => d.name === name) || null;

// ------------------------------------------------------------- rules

const CHECKS = [];
const rule = (fn) => CHECKS.push(fn);

// exit-in-child and exec-without-exit
rule((m, report) => {
  for (const fn of m.functions) {
    for (const [s, e] of childBlocks(m, fn)) {
      const inBlock = m.calls.filter((c) => c.idx >= s && c.idx <= e);
      for (const c of inBlock) if (c.name === 'exit') report('exit-in-child', c.idx, { name: 'exit' });
      const execs = inBlock.filter((c) => EXEC_FUNCTIONS.has(c.name));
      if (!execs.length) continue;
      const lastExec = execs[execs.length - 1];
      const ends = inBlock.some((c) => c.idx > lastExec.close && (TERMINATORS.has(c.name) || terminatesProcess(m, c.name)));
      if (!ends) report('exec-without-exit', lastExec.idx, { name: lastExec.name });
    }
  }
});

/** Does the user-defined function `name` always end in a call that terminates (or look like it)? */
function terminatesProcess(m, name) {
  if (/(?:^|_)(?:die|fatal|panic|bail)(?:_|$)|exit/i.test(name)) return true;
  const f = functionNamed(m, name);
  if (!f) return false;
  return m.calls.some((c) => c.fn === f && TERMINATORS.has(c.name));
}

// unchecked-result and write-result-ignored
rule((m, report) => {
  const handlers = signalHandlers(m);
  for (const c of m.calls) {
    if (!isDiscarded(m, c)) continue;
    if (MUST_CHECK.has(c.name)) report('unchecked-result', c.idx, { name: c.name });
    else if (WRITE_LIKE.has(c.name) && !handlers.has(c.fn.name)) report('write-result-ignored', c.idx, { name: c.name });
  }
});

// single-read: a read() into a local array that is not inside any loop.
rule((m, report) => {
  for (const fn of m.functions) {
    const loops = loopRanges(m, fn);
    const reads = callsIn(m, fn).filter((c) => READ_LIKE.has(c.name) && !isDiscarded(m, c));
    for (const c of reads) {
      if (inside(loops, c.idx)) continue;
      // Reading a single byte or one fixed-size value is fine.
      const count = c.args[2];
      if (!count) continue;
      const ct = argText(m, count).join(' ');
      if (ct === '1' || /^sizeof \(? ?(?:char|int|long|uint\d+_t|int\d+_t|unsigned char|pid_t) ?\)?$/.test(ct)) continue;
      // Only reads into a local array: reading into a caller's buffer is the
      // caller's business, and &value reads one fixed-size variable.
      const buf = c.args[1];
      if (!buf || buf[1] - buf[0] !== 1) continue;
      const d = localDecl(m, fn, m.v(buf[0]));
      if (!d || !d.isArray || d.isParam) continue;
      // Compared with what was asked for: the short read is handled.
      const after = m.v(c.close + 1);
      if (['!=', '==', '<'].includes(after) && !['-', '0'].includes(m.v(c.close + 2))) continue;
      report('single-read', c.idx, { name: c.name });
      break;
    }
  }
});

// unsafe-call-in-handler and handler-flag-type
rule((m, report) => {
  for (const name of signalHandlers(m)) {
    const fn = functionNamed(m, name);
    if (!fn) continue;
    for (const c of callsIn(m, fn)) {
      if (SIGNAL_UNSAFE.has(c.name)) report('unsafe-call-in-handler', c.idx, { name: c.name, handler: name });
    }
    const seen = new Set();
    for (let k = fn.bodyOpen + 1; k < fn.bodyClose; k++) {
      if (!m.isIdent(k) || m.v(k - 1) === '.' || m.v(k - 1) === '->') continue;
      const v = m.v(k);
      const next = m.v(k + 1);
      const prev = m.v(k - 1);
      const written = ASSIGN_OPS.has(next) || next === '++' || next === '--' || prev === '++' || prev === '--';
      if (!written || seen.has(v) || localDecl(m, fn, v)) continue;
      const g = m.globals.find((d) => d.name === v);
      if (!g || g.isArray || g.stars > 0 || g.isFunc) continue;
      seen.add(v);
      const atomic = g.quals.has('_Atomic') || g.spec.some((w) => /^atomic_/.test(w));
      if (atomic) continue;
      if (!g.quals.has('volatile')) report('handler-flag-type', k, { name: v, handler: name });
      else if (!g.spec.includes('sig_atomic_t')) report('handler-flag-not-sig-atomic', k, { name: v, handler: name });
    }
  }
});

// signal-function
rule((m, report) => {
  for (const c of m.calls) {
    if (c.name !== 'signal' || c.args.length !== 2) continue;
    const [s, e] = c.args[1];
    const j = m.v(s) === '&' ? s + 1 : s;
    if (j + 1 === e && m.isIdent(j) && !['SIG_IGN', 'SIG_DFL', 'SIG_ERR'].includes(m.v(j))) {
      report('signal-function', c.idx, {});
    }
  }
});

// open-creat-mode
rule((m, report) => {
  for (const c of m.calls) {
    const flagArg = c.name === 'open' ? 1 : c.name === 'openat' ? 2 : -1;
    if (flagArg < 0 || c.args.length !== flagArg + 1) continue;
    const flags = argText(m, c.args[flagArg]);
    if (flags.includes('O_CREAT') || flags.includes('O_TMPFILE')) report('open-creat-mode', c.idx, { name: c.name });
  }
});

/** Does fn mention `sizeof name - ...` (a size that leaves room for a terminator)? */
function sizeofMinus(m, fn, name) {
  for (let k = fn.bodyOpen + 1; k < fn.bodyClose; k++) {
    if (m.v(k) !== 'sizeof') continue;
    if (m.v(k + 1) === name && m.v(k + 2) === '-') return true;
    if (m.v(k + 1) === '(' && m.v(k + 2) === name && m.v(k + 3) === ')' && m.v(k + 4) === '-') return true;
  }
  return false;
}

/** Is the variable at token k compared with `sizeof name` (n == sizeof buf, sizeof buf <= n, ...)? */
function comparedWithSizeof(m, k, name) {
  const OPS = ['==', '!=', '<', '<=', '>', '>='];
  const isSizeof = (s) => m.v(s) === 'sizeof' &&
    (m.v(s + 1) === name || (m.v(s + 1) === '(' && m.v(s + 2) === name && m.v(s + 3) === ')'));
  if (OPS.includes(m.v(k + 1)) && isSizeof(castEnd(m, k + 2))) return true;
  if (!OPS.includes(m.v(k - 1))) return false;
  // sizeof buf == n   /   sizeof (buf) == n   /   (ssize_t)sizeof buf == n
  for (const back of [3, 5]) {
    const s = k - back;
    if (isSizeof(s) && (back === 3 ? m.v(s + 1) === name : m.v(s + 3) === ')')) return true;
  }
  return false;
}

// read-buffer-unterminated and read-terminator-overflow
rule((m, report) => {
  for (const fn of m.functions) {
    const fnCalls = callsIn(m, fn);
    for (const c of fnCalls) {
      if (!READ_LIKE.has(c.name) || c.args.length < 3) continue;
      const bufName = c.args[1][1] - c.args[1][0] === 1 ? m.v(c.args[1][0]) : null;
      if (!bufName) continue;
      const d = localDecl(m, fn, bufName);
      if (!d || !d.isArray || d.isParam || d.stars > 0 || !d.spec.includes('char')) continue;
      const count = argText(m, c.args[2]).join(' ');
      const fullSize = count === `sizeof ${bufName}` || count === `sizeof ( ${bufName} )`;

      // Terminator written at buf[n] when n may equal sizeof buf.
      const res = assignedTo(m, c.idx);
      if (fullSize && res && !sizeofMinus(m, fn, bufName)) {
        for (const k of uses(m, bufName, c.close, fn.bodyClose)) {
          if (m.v(k + 1) === '[' && m.v(k + 2) === res.name && m.v(k + 3) === ']' && m.v(k + 4) === '=') {
            // `if (n == sizeof buf) ...` before the store: a full buffer is handled.
            const guarded = uses(m, res.name, c.close + 1, k).some((j) => comparedWithSizeof(m, j, bufName));
            if (!guarded) report('read-terminator-overflow', k, { name: bufName, count: res.name });
            break;
          }
        }
      }

      if (d.hasInit) continue;
      // Every use of buf must be the read, a sizeof, or a string consumer.
      const all = uses(m, bufName, fn.bodyOpen + 1, fn.bodyClose).filter((k) => k !== d.nameIdx);
      let consumer = null;
      let other = false;
      for (const k of all) {
        if (k === c.args[1][0]) continue;
        if (m.v(k - 1) === 'sizeof' || (m.v(k - 1) === '(' && m.v(k - 2) === 'sizeof')) continue;
        const call = callAround(m, k);
        if (call && STRING_CONSUMERS.has(call.name) && k > c.idx) {
          consumer = consumer || { k, name: call.name };
          continue;
        }
        other = true;
        break;
      }
      if (consumer && !other) report('read-buffer-unterminated', consumer.k, { name: bufName, call: c.name, use: consumer.name });
    }
  }
});

// sizeof-pointer
rule((m, report) => {
  for (const c of m.calls) {
    if (!SIZED_BUFFER_CALLS.has(c.name)) continue;
    for (const a of c.args) {
      const t = argText(m, a);
      let name = null;
      if (t.length === 2 && t[0] === 'sizeof' && /^[A-Za-z_]/.test(t[1])) name = t[1];
      else if (t.length === 4 && t[0] === 'sizeof' && t[1] === '(' && t[3] === ')') name = t[2];
      if (!name) continue;
      const d = declOf(m, c.fn, name);
      if (!d || d.isFunc) continue;
      const pointer = (d.stars > 0 && !d.isArray) || (d.isArray && d.isParam);
      if (!pointer) continue;
      if (!c.args.some((b) => argIs(m, b, name))) continue;
      report('sizeof-pointer', a[0], { name, call: c.name });
    }
  }
});

// fork-without-wait and fork-unchecked
rule((m, report) => {
  const forks = m.calls.filter((c) => c.name === 'fork');
  if (!forks.length) return;
  const waits = m.calls.some((c) => WAIT_FUNCTIONS.has(c.name));
  const ignoresChld = m.toks.some((t, i) => t.value === 'SA_NOCLDWAIT' ||
    (t.value === 'SIGCHLD' && m.v(i + 1) === ',' && m.v(i + 2) === 'SIG_IGN'));
  let reportedWait = false;
  for (const c of forks) {
    const a = assignedTo(m, c.idx);
    // Does the pid leave this function (returned or stored), so the caller waits?
    let escapes = false;
    let checksFailure = false;
    let checksChild = false;
    if (a) {
      for (const k of uses(m, a.name, c.fn.bodyOpen + 1, c.fn.bodyClose)) {
        const prev = m.v(k - 1);
        const next = m.v(k + 1);
        if (prev === 'return' || (prev === '(' && m.v(k - 2) === 'return')) escapes = true;
        if (prev === '=' && k !== a.idx) escapes = true;
        if (prev === '(' && m.v(k - 2) === 'switch') checksFailure = true;
        if (next === '=' && m.v(k - 1) !== '(' && k !== a.idx) escapes = true; // reassigned: stay quiet
        const cmp = comparisonAt(m, k);
        if (cmp) {
          if (['-1'].includes(cmp.value) || (['<', '<=', '>', '>=', '!='].includes(cmp.op) && isZero(cmp.value)) ||
              (cmp.op === '<=' && isZero(cmp.value))) checksFailure = true;
          if ((cmp.op === '==' && isZero(cmp.value)) || cmp.op === '!') checksChild = true;
        }
        const call = callAround(m, k);
        if (call && !WAIT_FUNCTIONS.has(call.name) && call.name !== 'kill' && call.name !== 'printf' &&
            call.name !== 'fprintf' && call.name !== 'snprintf') escapes = true;
      }
    }
    if (!waits && !ignoresChld && !escapes && !reportedWait) {
      report('fork-without-wait', c.idx, {});
      reportedWait = true;
    }
    if (a && checksChild && !checksFailure && !escapes) report('fork-unchecked', c.idx, { name: a.name });
  }
});

// pipe-end-not-closed: an end that no process closes, or that only the
// child closes while the parent keeps its copy.
rule((m, report) => {
  for (const fn of m.functions) {
    const fnCalls = callsIn(m, fn);
    if (!fnCalls.some((c) => c.name === 'fork')) continue;
    const children = childBlocks(m, fn);
    const inChild = (k) => children.some(([s, e]) => k >= s && k <= e);
    for (const c of fnCalls) {
      if ((c.name !== 'pipe' && c.name !== 'pipe2') || !c.args.length) continue;
      if (c.args[0][1] - c.args[0][0] !== 1) continue;
      const name = m.v(c.args[0][0]);
      const d = localDecl(m, fn, name);
      if (!d || !d.isArray || d.isParam) continue;
      const closedIn = { child: new Set(), parent: new Set() };
      // Ends given away: to a helper that may close them (`xclose(fds[0])`,
      // `fdopen(fds[0], "r")`) or returned to the caller.
      const handedOff = new Set();
      let unclear = false;
      for (const k of uses(m, name, fn.bodyOpen + 1, fn.bodyClose)) {
        if (k === d.nameIdx || k === c.args[0][0]) continue;
        if (m.v(k + 1) !== '[') {
          if (m.v(k - 1) !== 'sizeof') unclear = true; // passed whole to a helper, or aliased
          continue;
        }
        const idx = m.v(k + 2);
        const literal = m.v(k + 3) === ']' && (idx === '0' || idx === '1');
        const call = callAround(m, k);
        const arg = call && argAround(call, k);
        if (arg && arg[0] === k && arg[1] === k + 4) {
          if (!literal) unclear = true;
          else if (call.name === 'close') closedIn[inChild(k) ? 'child' : 'parent'].add(idx);
          else if (!FD_BORROWERS.has(call.name)) handedOff.add(idx);
        } else if (!literal) {
          unclear = true;
        } else if (m.v(k - 1) === '=' || (m.v(k + 4) === '=' && m.v(k + 5) !== '=')) {
          // int rd = fds[0];  or fds[0] = ...: the end lives on under another name.
          unclear = true;
        } else if (m.v(k - 1) === 'return') {
          handedOff.add(idx);
        }
      }
      if (unclear) continue;
      const both = (ends) => (ends.length === 2 ? 'both' : ends[0]);
      const never = ['0', '1'].filter((e) => !closedIn.child.has(e) && !closedIn.parent.has(e) && !handedOff.has(e));
      if (never.length) {
        report('pipe-end-not-closed', c.idx, { name, end: both(never) });
        continue;
      }
      if (inChild(c.idx)) continue;
      const parentKeeps = ['0', '1'].filter((e) => closedIn.child.has(e) && !closedIn.parent.has(e) && !handedOff.has(e));
      if (parentKeeps.length) report('pipe-end-not-closed', c.idx, { name, end: both(parentKeeps), who: 'parent' });
    }
  }
});

// raw-wait-status, manual-status-decode, wexitstatus-unguarded
rule((m, report) => {
  for (const fn of m.functions) {
    const fnCalls = callsIn(m, fn);
    const statusVars = new Set();
    for (const c of fnCalls) {
      const arg = c.name === 'waitpid' || c.name === 'wait4' ? c.args[1] : c.name === 'wait' || c.name === 'wait3' ? c.args[0] : null;
      if (arg && arg[1] - arg[0] === 2 && m.v(arg[0]) === '&' && m.isIdent(arg[0] + 1)) statusVars.add(m.v(arg[0] + 1));
    }
    for (const name of statusVars) {
      let decoded = false;
      // Does the variable hold a raw wait status here? Only after it was
      // passed to a wait call, and no longer once something else is stored
      // in it (`status = WEXITSTATUS(status);`).
      let raw = false;
      for (const k of uses(m, name, fn.bodyOpen + 1, fn.bodyClose)) {
        if (m.v(k - 1) === '&') {
          const call = callAround(m, k);
          if (call && WAIT_FUNCTIONS.has(call.name)) raw = true;
          continue;
        }
        if (ASSIGN_OPS.has(m.v(k + 1))) {
          raw = false;
          continue;
        }
        if (!raw) continue;
        const cmp = comparisonAt(m, k);
        const inMacro = m.v(k - 1) === '(' && m.isIdent(k - 2); // WEXITSTATUS(x) == 1
        if (cmp && (cmp.op === '==' || cmp.op === '!=') && isIntLiteral(cmp.value) && !isZero(cmp.value) && !inMacro) {
          report('raw-wait-status', k, { name, value: cmp.value });
        }
        const next = m.v(k + 1);
        if (!decoded && ((next === '>>' && m.v(k + 2) === '8') || (next === '/' && m.v(k + 2) === '256') ||
            (next === '&' && ['0xff', '0xFF', '0x7f', '0x7F', '255', '127', '0177', '0377'].includes(m.v(k + 2))))) {
          report('manual-status-decode', k, { name });
          decoded = true;
        }
      }
    }
    const macros = fnCalls.map((c) => c.name);
    if (!macros.includes('WIFEXITED') && !macros.includes('WIFSIGNALED')) {
      const w = fnCalls.find((c) => c.name === 'WEXITSTATUS');
      if (w) report('wexitstatus-unguarded', w.idx, { name: w.args[0] ? argText(m, w.args[0]).join('') : 'status' });
    }
  }
});

// errno-clobbered: if (... == -1) { close(x); return -1; } with no errno handling
rule((m, report) => {
  for (const fn of m.functions) {
    for (let i = fn.bodyOpen + 1; i < fn.bodyClose; i++) {
      if (m.v(i) !== 'if' || m.v(i + 1) !== '(') continue;
      const close = m.match[i + 1];
      if (!(close > i) || m.v(close + 1) !== '{') continue;
      const cond = argText(m, [i + 2, close]).join(' ');
      if (!/== - 1|< 0\b|== NULL|== MAP_FAILED/.test(cond)) continue;
      const bOpen = close + 1;
      const bClose = m.match[bOpen];
      if (!(bClose > bOpen)) continue;
      const body = m.toks.slice(bOpen + 1, bClose).map((t) => t.value);
      // The block must end with return -1 / return NULL.
      const ret = body.lastIndexOf('return');
      const tail = body.slice(ret).join(' ');
      if (ret < 0 || !/^return \(?(?:- 1|NULL)\)? ;$/.test(tail.replace(/\( \w+ \) /, ''))) continue;
      if (body.includes('errno') || /errno/.test(cond)) continue;
      const c = m.calls.find((x) => x.idx > bOpen && x.idx < bClose && CLOBBERS_ERRNO.has(x.name));
      if (c) report('errno-clobbered', c.idx, { name: c.name });
    }
  }
});

// assignment-in-condition and assign-compare-precedence
rule((m, report) => {
  m.toks.forEach((t, i) => {
    let range = null;
    if ((t.value === 'if' || t.value === 'while') && m.v(i + 1) === '(') {
      const close = m.match[i + 1];
      if (close > i) range = [i + 2, close];
    } else if (t.value === 'for' && m.v(i + 1) === '(') {
      const c = m.forClauses(i + 1);
      if (c) range = c[1];
    }
    if (!range) return;
    const top = [...m.topLevel(range[0], range[1])];
    if (top.some((k) => m.v(k) === ',')) return;
    const eqs = top.filter((k) => m.v(k) === '=');
    if (!eqs.length) return;
    const k = eqs[0];
    const cmp = top.find((j) => j > k && ['==', '!=', '<', '>', '<=', '>='].includes(m.v(j)));
    const name = m.isIdent(k - 1) ? m.v(k - 1) : undefined;
    if (cmp !== undefined) {
      report('assign-compare-precedence', k, { name, op: m.v(cmp) });
    } else if (k - 1 === range[0] && m.isIdent(k - 1) &&
               !top.some((j) => ['&&', '||'].includes(m.v(j)))) {
      // "while (n = read(...))" style truth tests of a fresh value are a
      // common idiom only when parenthesized; plain ones are reported.
      report('assignment-in-condition', k, { name, keyword: t.value });
    }
  });
});

// thread-arg-loop-var, thread-not-joined, exit-in-thread, pthread-error-check
rule((m, report) => {
  const creates = m.calls.filter((c) => c.name === 'pthread_create');
  for (const c of creates) {
    if (c.args.length !== 4) continue;
    const arg = stripCast(m, c.args[3]);
    if (arg[1] - arg[0] !== 2 || m.v(arg[0]) !== '&') continue;
    const name = m.v(arg[0] + 1);
    // Enclosing for loops whose counter is `name`.
    for (let f = c.fn.bodyOpen + 1; f < c.idx; f++) {
      if (m.v(f) !== 'for' || m.v(f + 1) !== '(') continue;
      const clauses = m.forClauses(f + 1);
      if (!clauses) continue;
      const [, end] = m.bodyAfter(m.match[f + 1] + 1);
      if (c.idx > end) continue;
      const counters = new Set();
      for (const [s, e] of [clauses[0], clauses[2]]) {
        for (let k = s; k < e; k++) {
          if (m.isIdent(k) && (ASSIGN_OPS.has(m.v(k + 1)) || ['++', '--'].includes(m.v(k + 1)) || ['++', '--'].includes(m.v(k - 1)))) counters.add(m.v(k));
        }
      }
      if (counters.has(name)) {
        report('thread-arg-loop-var', arg[0], { name });
        break;
      }
    }
  }
  if (creates.length) {
    const joined = m.calls.some((c) => c.name === 'pthread_join' || c.name === 'pthread_detach') ||
      m.toks.some((t) => t.value === 'PTHREAD_CREATE_DETACHED');
    if (!joined) report('thread-not-joined', creates[0].idx, {});
    const threadFns = new Set();
    for (const c of creates) {
      if (c.args.length !== 4) continue;
      const [s, e] = stripCast(m, c.args[2]);
      const j = m.v(s) === '&' ? s + 1 : s;
      if (j + 1 === e && m.isIdent(j)) threadFns.add(m.v(j));
    }
    for (const name of threadFns) {
      const fn = functionNamed(m, name);
      if (!fn) continue;
      for (const c of callsIn(m, fn)) if (c.name === 'exit') report('exit-in-thread', c.idx, { handler: name });
    }
  }
  for (const c of m.calls) {
    if (!/^pthread_/.test(c.name) || ['pthread_self', 'pthread_equal', 'pthread_exit'].includes(c.name)) continue;
    const after = m.v(c.close + 1);
    const val = m.v(c.close + 2) === '-' ? '-' + m.v(c.close + 3) : m.v(c.close + 2);
    if (((after === '==' || after === '!=') && val === '-1') || (after === '<' && isZero(val))) {
      report('pthread-error-check', c.idx, { name: c.name });
    }
  }
});

/**
 * Token ranges [start, end] of the branches that run when `lock` (a
 * pthread_mutex_lock call) failed, where the mutex is not held:
 * `if (pthread_mutex_lock(&l) != 0) ...` and `err = pthread_mutex_lock(&l); if (err) ...`.
 */
function lockFailureBranches(m, fn, lock, limit) {
  // The expression that carries the result: the call itself, or (err = call).
  let s = lock.idx;
  let e = lock.close;
  if (m.v(s - 1) === '=' && m.isIdent(s - 2) && m.v(s - 3) === '(' && m.match[s - 3] === e + 1) {
    s -= 3;
    e += 1;
  }
  const res = assignedTo(m, lock.idx);
  // The variable holds the lock's result until it is assigned again.
  const resEnd = res
    ? (uses(m, res.name, lock.close + 1, limit).find((k) => ASSIGN_OPS.has(m.v(k + 1))) ?? limit)
    : -1;
  // Is the condition [a, b] a test that the expression [x, y] is non-zero?
  const nonZeroTest = (a, b, x, y) =>
    (x === a && y === b) ||
    (x === a && m.v(y + 1) === '!=' && isZero(m.v(y + 2)) && y + 2 === b) ||
    (isZero(m.v(a)) && m.v(a + 1) === '!=' && x === a + 2 && y === b);
  const out = [];
  for (let i = fn.bodyOpen + 1; i < limit; i++) {
    if (m.v(i) !== 'if' || m.v(i + 1) !== '(') continue;
    const open = i + 1;
    const close = m.match[open];
    if (!(close > open)) continue;
    let failure = nonZeroTest(open + 1, close - 1, s, e);
    if (!failure && res && i > lock.close && i < resEnd) {
      failure = uses(m, res.name, open + 1, close).some((k) => nonZeroTest(open + 1, close - 1, k, k));
    }
    if (failure) out.push(m.bodyAfter(close + 1));
  }
  return out;
}

// mutex-return-while-locked
rule((m, report) => {
  for (const fn of m.functions) {
    const fnCalls = callsIn(m, fn);
    for (const lock of fnCalls) {
      if (lock.name !== 'pthread_mutex_lock' || !lock.args.length) continue;
      const target = argText(m, lock.args[0]).join('');
      const unlock = fnCalls.find((c) => c.idx > lock.idx && c.name === 'pthread_mutex_unlock' &&
        c.args.length && argText(m, c.args[0]).join('') === target);
      if (!unlock) continue;
      const failed = lockFailureBranches(m, fn, lock, unlock.idx);
      for (let k = lock.close + 1; k < unlock.idx; k++) {
        if (m.v(k) === 'return' && !failed.some(([s, e]) => k >= s && k <= e)) {
          report('mutex-return-while-locked', k, { name: target });
          break;
        }
      }
    }
  }
});

const BYTE_ORDER_RE = /^(?:htons|htonl|ntohs|ntohl|bswap_\d+|__builtin_bswap\d+)$/;

/** Does variable `d` get its value from htons() and friends (`uint16_t p = htons(port);`)? */
function holdsConverted(m, fn, d) {
  const converts = (s, e) => m.toks.slice(s, e).some((t) => BYTE_ORDER_RE.test(t.value));
  if (d.hasInit && converts(d.initStart, d.initEnd)) return true;
  for (const k of uses(m, d.name, fn.bodyOpen + 1, fn.bodyClose)) {
    if (m.v(k + 1) !== '=') continue;
    let e = k + 2;
    while (e < fn.bodyClose && m.v(e) !== ';' && m.v(e) !== ',') e = '([{'.includes(m.v(e)) ? m.skip(e) : e + 1;
    if (converts(k + 2, e)) return true;
  }
  return false;
}

// port-byte-order
rule((m, report) => {
  m.toks.forEach((t, i) => {
    if (!['sin_port', 's_addr'].includes(t.value) || m.v(i + 1) !== '=' || !['.', '->'].includes(m.v(i - 1))) return;
    let e = i + 2;
    while (e < m.toks.length && m.v(e) !== ';' && m.v(e) !== ',') e = '([{'.includes(m.v(e)) ? m.skip(e) : e + 1;
    const rhs = m.toks.slice(i + 2, e).map((x) => x.value);
    if (!rhs.length || rhs.some((v) => /^(?:htons|htonl|ntohs|ntohl|inet_addr|bswap_\d+|__builtin_bswap\d+)$/.test(v))) return;
    const fn = m.functionAt(i);
    let bad = false;
    if (rhs.length === 1 && isIntLiteral(rhs[0]) && intValue(rhs[0]) !== 0) bad = true;
    if (t.value === 's_addr' && rhs.length === 1 && rhs[0] === 'INADDR_LOOPBACK') bad = true;
    if (t.value === 'sin_port' && rhs.length === 1 && m.isIdent(i + 2) && fn) {
      const d = declOf(m, fn, rhs[0]);
      if (d && d.stars === 0 && !d.isArray && !d.spec.includes('in_port_t') &&
          d.spec.some((w) => ['int', 'short', 'unsigned', 'uint16_t', 'long', 'uint32_t'].includes(w)) &&
          !holdsConverted(m, fn, d)) bad = true;
    }
    if (bad) report('port-byte-order', i + 2, { field: t.value, conv: t.value === 'sin_port' ? 'htons' : 'htonl' });
  });
});

// fd-zero-is-valid
rule((m, report) => {
  for (const c of m.calls) {
    if (!FD_SOURCES.has(c.name)) continue;
    const a = assignedTo(m, c.idx);
    if (!a) continue;
    const reported = new Set();
    for (const k of uses(m, a.name, a.idx, c.fn.bodyClose)) {
      // Stop at the next assignment of the variable.
      if (k > c.idx && m.v(k + 1) === '=' && m.v(k - 1) !== '(') break;
      const cmp = comparisonAt(m, k);
      if (!cmp) continue;
      const bad = (cmp.op === '!') || (isZero(cmp.value) && ['==', '<=', '>'].includes(cmp.op));
      if (bad && !reported.has(a.name)) {
        report('fd-zero-is-valid', k, { name: a.name, call: c.name });
        reported.add(a.name);
      }
    }
  }
});

// unsigned-syscall-result
rule((m, report) => {
  for (const c of m.calls) {
    if (!READ_LIKE.has(c.name) && !WRITE_LIKE.has(c.name) && !['recvfrom', 'readlink'].includes(c.name)) continue;
    const a = assignedTo(m, c.idx);
    if (!a || m.v(c.idx - 1) !== '=') continue; // a cast means the student chose the type
    const d = declOf(m, c.fn, a.name);
    if (!d || d.stars > 0 || d.isArray) continue;
    const unsigned = d.spec.includes('size_t') || d.spec.includes('unsigned') || /^uint\d+_t$/.test(d.spec[d.spec.length - 1] || '');
    if (unsigned && !d.spec.includes('ssize_t')) report('unsigned-syscall-result', a.idx, { name: a.name, call: c.name });
  }
});

// mmap-null-check
rule((m, report) => {
  for (const c of m.calls) {
    if (c.name !== 'mmap') continue;
    const a = assignedTo(m, c.idx);
    if (!a) continue;
    const fnToks = m.toks.slice(c.fn.bodyOpen, c.fn.bodyClose);
    if (fnToks.some((t) => t.value === 'MAP_FAILED')) continue;
    for (const k of uses(m, a.name, c.close, c.fn.bodyClose)) {
      const cmp = comparisonAt(m, k);
      if (cmp && (cmp.op === '!' || ((cmp.op === '==' || cmp.op === '!=') && (cmp.value === 'NULL' || isZero(cmp.value))))) {
        report('mmap-null-check', k, { name: a.name });
        break;
      }
    }
  }
});

// execl-missing-null
rule((m, report) => {
  for (const c of m.calls) {
    if (!['execl', 'execlp', 'execle'].includes(c.name) || c.args.length < 2) continue;
    const last = c.args[c.args.length - (c.name === 'execle' ? 2 : 1)];
    if (!last || NULL_POINTERS(argText(m, last))) continue;
    if (c.name === 'execle' && c.args.length < 3) continue;
    report('execl-missing-null', c.idx, { name: c.name });
  }
});

// uninitialized-buffer-pointer
rule((m, report) => {
  const DEST = {
    read: 1, recv: 1, pread: 1, recvfrom: 1, fgets: 0, memcpy: 0, memmove: 0, strcpy: 0, strncpy: 0,
    sprintf: 0, snprintf: 0, memset: 0, strcat: 0, getcwd: 0, readlink: 1, fread: 0,
  };
  for (const fn of m.functions) {
    for (const d of fn.locals) {
      if (d.stars !== 1 || d.isArray || d.hasInit || d.isStatic) continue;
      if (!d.spec.some((w) => w === 'char' || w === 'void' || w === 'uint8_t')) continue;
      const occ = uses(m, d.name, d.stmtEnd, fn.bodyClose);
      if (!occ.length) continue;
      const k = occ[0];
      const call = callAround(m, k);
      const dest = call && DEST[call.name] !== undefined ? call.args[DEST[call.name]] : null;
      if (dest && dest[0] === k) {
        report('uninitialized-buffer-pointer', k, { name: d.name, call: call.name });
      }
    }
  }
});

// sigaction-uninitialized and sigaction-mask-uninitialized
rule((m, report) => {
  for (const fn of m.functions) {
    for (const d of fn.locals) {
      if (d.spec[0] !== 'struct' || d.spec[1] !== 'sigaction' || d.stars || d.isArray || d.hasInit || d.isStatic) continue;
      const used = callsIn(m, fn).find((c) => c.name === 'sigaction' && c.args[1] &&
        argText(m, c.args[1]).join(' ') === `& ${d.name}`);
      if (!used) continue;
      const occ = uses(m, d.name, d.stmtEnd, fn.bodyClose);
      let zeroed = false;
      let flags = false;
      let mask = false;
      for (const k of occ) {
        const call = callAround(m, k);
        if (call && ['memset', 'bzero', 'explicit_bzero'].includes(call.name)) zeroed = true;
        // sigaction(sig, &new, &old) fills old: it can be passed back later.
        if (call && call.name === 'sigaction' && call.args[2] && call.args[2][0] <= k && k < call.args[2][1] && k < used.idx) zeroed = true;
        if (m.v(k + 1) === '=' ) zeroed = true; // sa = other;
        if (m.v(k + 1) === '.' && m.v(k + 2) === 'sa_flags' && ASSIGN_OPS.has(m.v(k + 3))) flags = true;
        if (m.v(k + 1) === '.' && m.v(k + 2) === 'sa_mask') {
          if (call && ['sigemptyset', 'sigfillset'].includes(call.name)) mask = true;
          if (m.v(k + 3) === '=') mask = true;
        }
        if (call && call !== used && !['memset', 'bzero', 'sigemptyset', 'sigfillset', 'sigaddset', 'sigdelset', 'sigaction'].includes(call.name) &&
            argText(m, call.args.find((r) => r[0] <= k && k < r[1])).join(' ') === `& ${d.name}`) zeroed = true; // a helper fills it
      }
      if (zeroed) continue;
      if (!flags) report('sigaction-uninitialized', used.idx, { name: d.name });
      else if (!mask) report('sigaction-mask-uninitialized', used.idx, { name: d.name });
    }
  }
});

// accept-len-uninitialized
rule((m, report) => {
  const LEN_ARG = { accept: 2, accept4: 2, recvfrom: 5, getsockname: 2, getpeername: 2, getsockopt: 4 };
  for (const fn of m.functions) {
    for (const d of fn.locals) {
      if (d.stars || d.isArray || d.hasInit || d.isStatic) continue;
      const occ = uses(m, d.name, d.stmtEnd, fn.bodyClose);
      if (!occ.length) continue;
      const k = occ[0];
      if (m.v(k - 1) !== '&') continue;
      const call = m.calls.find((x) => LEN_ARG[x.name] !== undefined && x.args[LEN_ARG[x.name]] &&
        x.args[LEN_ARG[x.name]][0] === k - 1 && x.args[LEN_ARG[x.name]][1] === k + 1);
      if (call) report('accept-len-uninitialized', k, { name: d.name, call: call.name });
    }
  }
});

// stdio-before-fork
rule((m, report) => {
  for (const fn of m.functions) {
    const fnCalls = callsIn(m, fn);
    const fork = fnCalls.find((c) => c.name === 'fork');
    if (!fork) continue;
    const before = fnCalls.filter((c) => c.idx < fork.idx);
    const prints = before.some((c) => STDOUT_WRITERS.has(c.name) ||
      (STREAM_WRITERS.has(c.name) && c.args.some((a) => argIs(m, a, 'stdout'))));
    const flushed = before.some((c) => c.name === 'fflush' || c.name === 'setvbuf' || c.name === 'setbuf');
    if (prints && !flushed) report('stdio-before-fork', fork.idx, {});
  }
});

// resource-leak: a descriptor, DIR or FILE that is opened and never closed,
// returned or handed over in the same function.
rule((m, report) => {
  const KINDS = [
    { sources: FD_SOURCES, close: 'close', borrowers: FD_BORROWERS },
    { sources: new Set(['opendir', 'fdopendir']), close: 'closedir', borrowers: DIR_BORROWERS },
    { sources: new Set(['fopen', 'fdopen']), close: 'fclose', borrowers: FILE_BORROWERS },
  ];
  for (const c of m.calls) {
    const kind = KINDS.find((k) => k.sources.has(c.name));
    if (!kind) continue;
    const a = assignedTo(m, c.idx);
    if (!a) continue;
    const d = localDecl(m, c.fn, a.name);
    if (!d || d.isParam || d.isStatic) continue; // globals and out-parameters outlive the call
    // A process that ends (child code, _exit after the open) closes everything.
    if (childBlocks(m, c.fn).some(([s, e]) => c.idx >= s && c.idx <= e)) continue;
    if (m.calls.some((x) => x.fn === c.fn && x.idx > c.idx && TERMINATORS.has(x.name))) continue;
    let owned = true;
    for (const k of uses(m, a.name, c.fn.bodyOpen + 1, c.fn.bodyClose)) {
      if (k === a.idx || k === d.nameIdx) continue;
      const prev = m.v(k - 1);
      const next = m.v(k + 1);
      if (prev === 'return' || (prev === '(' && m.v(k - 2) === 'return')) { owned = false; break; }
      const call = callAround(m, k);
      if (call) {
        if (call.name === kind.close || !kind.borrowers.has(call.name)) {
          if (!(['sizeof'].includes(call.name))) { owned = false; break; }
        }
        continue;
      }
      if (comparisonAt(m, k)) continue;
      if (next === '=' && prev !== '(') continue; // reassigned (e.g. fd = -1 after closing elsewhere)
      if (prev === '=' || prev === ',' || prev === '{' || prev === '?' || prev === ':' || prev === '&') { owned = false; break; }
      if (next === ')' || next === ';' || next === '&&' || next === '||' || next === '?') continue;
      owned = false;
      break;
    }
    if (owned) report('resource-leak', c.idx, { name: a.name, call: c.name, close: kind.close });
  }
});

// exit-status-range
rule((m, report) => {
  for (const c of m.calls) {
    if (!['exit', '_exit', '_Exit'].includes(c.name) || c.args.length !== 1) continue;
    const t = argText(m, c.args[0]);
    let value = null;
    if (t.length === 2 && t[0] === '-' && isIntLiteral(t[1]) && intValue(t[1]) !== 0) value = '-' + t[1];
    if (t.length === 1 && isIntLiteral(t[0]) && intValue(t[0]) > 255) value = t[0];
    if (value !== null) report('exit-status-range', c.idx, { value });
  }
});

/** Is the count argument a constant or the size of one variable (`1`, `sizeof value`, `sizeof(int)`)? */
function fixedCount(m, fn, range) {
  const t = argText(m, range);
  if (t.length === 1 && isIntLiteral(t[0])) return true;
  if (t[0] !== 'sizeof') return false;
  const d = declOf(m, fn, t[1] === '(' ? t[2] : t[1]);
  return !d || !d.isArray;
}

// partial-write-ignored: a write() outside a loop whose result is only
// checked for -1, so a short write passes as success.
rule((m, report) => {
  const handlers = signalHandlers(m);
  const failureTest = (cmp) => !!cmp && ((['==', '!='].includes(cmp.op) && cmp.value === '-1') ||
    (['<', '>='].includes(cmp.op) && isZero(cmp.value)));
  for (const fn of m.functions) {
    if (handlers.has(fn.name)) continue;
    const loops = loopRanges(m, fn);
    for (const c of callsIn(m, fn)) {
      if (!WRITE_LIKE.has(c.name) || c.args.length < 3 || inside(loops, c.idx) || fixedCount(m, fn, c.args[2])) continue;
      // if (write(fd, buf, len) == -1)
      if (failureTest(comparisonAt(m, c.idx, c.close))) {
        report('partial-write-ignored', c.idx, { name: c.name });
        continue;
      }
      // ssize_t n = write(...); if (n < 0) ...   (and n is never used as a count)
      const a = assignedTo(m, c.idx);
      if (!a) continue;
      let failureChecks = 0;
      let usedAsCount = false;
      for (const k of uses(m, a.name, a.idx, fn.bodyClose)) {
        if (k > c.close && ASSIGN_OPS.has(m.v(k + 1))) break;
        const cmp = comparisonAt(m, k);
        if (failureTest(cmp)) failureChecks++;
        else if (k > c.close) usedAsCount = true;
      }
      if (failureChecks && !usedAsCount) report('partial-write-ignored', c.idx, { name: c.name });
    }
  }
});

// read-loop-error-ignored: while ((n = read(...)) > 0) with no -1 check afterwards
rule((m, report) => {
  for (const c of m.calls) {
    if (!READ_LIKE.has(c.name)) continue;
    const a = assignedTo(m, c.idx);
    if (!a || m.v(a.idx - 1) !== '(' || m.v(a.idx - 2) !== '(' || m.v(a.idx - 3) !== 'while') continue;
    const cmp = comparisonAt(m, a.idx);
    if (!cmp || cmp.op !== '>' || !isZero(cmp.value)) continue;
    const whileIdx = a.idx - 3;
    const [, loopEnd] = m.bodyAfter(m.match[whileIdx + 1] + 1);
    const checked = uses(m, a.name, c.fn.bodyOpen + 1, c.fn.bodyClose).some((k) => {
      if (k > loopEnd && m.v(k + 1) !== '=') return true; // examined (or returned) after the loop
      const x = comparisonAt(m, k);
      return x && k !== a.idx && (x.value === '-1' || (x.op === '<' && isZero(x.value)) || (x.op === '!=' && isZero(x.value)) ||
        (x.op === '==' && isZero(x.value)) || (x.op === '<=' && isZero(x.value)) || (x.op === '>=' && isZero(x.value)));
    });
    if (!checked) report('read-loop-error-ignored', a.idx, { name: a.name, call: c.name });
  }
});

// ------------------------------------------------------------- entry point

/**
 * Lint one C source file for Linux API mistakes.
 * @param {string} source
 * @param {object} [options]
 * @param {boolean} [options.throwOnError]  let rule errors through (for tests)
 * @returns {Array<{rule: string, line: number, column: number,
 *   severity: 'warning'|'info', title: string, explanation: string, fix: string}>}
 */
export function lint(source, options = {}) {
  if (typeof source !== 'string' || source.trim() === '') return [];
  let model;
  try {
    model = analyze(new Model(source, tokenize(source)));
  } catch (err) {
    if (options.throwOnError) throw err;
    return [];
  }
  const findings = [];
  const seen = new Set();
  const report = (ruleId, tokIdx, ctx = {}) => {
    const tok = model.toks[tokIdx];
    if (!tok) return;
    const key = `${ruleId}:${tok.line}:${tok.col}:${ctx.end ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    const clean = Object.fromEntries(Object.entries(ctx).filter(([, v]) => v !== undefined));
    findings.push({
      rule: ruleId,
      line: tok.line,
      column: tok.col,
      severity: RULES[ruleId].severity,
      ...describeFinding(ruleId, clean),
    });
  };
  for (const check of CHECKS) {
    try {
      check(model, report);
    } catch (err) {
      // A rule that trips over unusual code stays silent rather than
      // breaking the other rules.
      if (options.throwOnError) throw err;
    }
  }
  findings.sort((a, b) => a.line - b.line || a.column - b.column || a.rule.localeCompare(b.rule));
  return findings;
}

/** Ids of all lint rules. */
export const RULE_IDS = Object.keys(RULES);
