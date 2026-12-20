import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

import { lint, tokenize, RULE_IDS } from '../src/mentor/lint.js';
import { RULES } from '../src/mentor/rules.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const run = (src) => lint(src, { throwOnError: true });
const find = (src, id) => run(src).filter((f) => f.rule === id);
const fired = new Set();

function fires(id, src, line) {
  const hits = find(src, id);
  assert.ok(hits.length > 0, `${id} should fire on:\n${src}\ngot: ${JSON.stringify(run(src).map((f) => f.rule))}`);
  if (line !== undefined) assert.equal(hits[0].line, line, `${id} line`);
  fired.add(id);
  return hits[0];
}
function quiet(id, src) {
  const hits = find(src, id);
  assert.equal(hits.length, 0, `${id} should not fire on:\n${src}\ngot: ${JSON.stringify(hits.map((h) => [h.line, h.column]))}`);
}
const fn = (body, head = 'int f(int fd, char *path)') => `${head} {\n${body}\n}\n`;

describe('tokenizer', () => {
  test('separates comments, strings, chars, directives and punctuators', () => {
    const toks = tokenize('#include <stdio.h>\nint x = 1; // read(fd)\nchar c = \'"\'; /* fork() */ s = "a\\"b";\nx >>= 2;');
    const types = toks.map((t) => t.type);
    assert.equal(types[0], 'pp');
    assert.equal(toks.filter((t) => t.type === 'comment').length, 2);
    assert.equal(toks.find((t) => t.type === 'string').value, '"a\\"b"');
    assert.equal(toks.find((t) => t.type === 'char').value, "'\"'");
    assert.ok(toks.some((t) => t.value === '>>='));
  });

  test('tracks lines and columns (1-based)', () => {
    const a2 = tokenize('int a;\n  a = 1;').filter((t) => t.value === 'a')[1];
    assert.equal(a2.line, 2);
    assert.equal(a2.col, 3);
  });

  test('directives with continuation lines are one token', () => {
    const toks = tokenize('#define CHECK(x) \\\n  if ((x) == -1) return -1\nint y;');
    assert.equal(toks[0].type, 'pp');
    assert.equal(toks[1].value, 'int');
    assert.equal(toks[1].line, 3);
  });

  test('code in comments, strings and macros never triggers a rule', () => {
    const src = '#define BAD() read(fd, buf, 10)\n' +
      fn('/* read(fd, buf, 10); fork(); */\n  const char *s = "exit(1); pipe(p);";\n  (void)s;\n  return 0;');
    assert.deepEqual(run(src), []);
  });
});

describe('general', () => {
  test('empty and broken input does not throw', () => {
    assert.deepEqual(lint(''), []);
    assert.deepEqual(lint('   '), []);
    assert.deepEqual(lint(undefined), []);
    assert.deepEqual(lint(null), []);
    for (const src of ['int f( { if ( ] ) } } ;; "unterminated\n', 'switch (x) { case', 'for (;;',
      'int f(void) { pid_t p = fork(); if (p == 0) { execvp(', 'int f(void) { pthread_create(',
      'int f(void) { read(', '}}}}', 'int main(void) { return 0; }', '#include <stdio.h>\n']) {
      assert.doesNotThrow(() => run(src), src);
    }
  });

  test('findings carry the contract fields', () => {
    const [f] = run(fn('  int fd2;\n  if ((fd2 = open(path, O_WRONLY | O_CREAT)) == -1) return -1;\n  return close(fd2);'));
    assert.deepEqual(Object.keys(f).sort(), ['column', 'explanation', 'fix', 'line', 'rule', 'severity', 'title']);
    assert.equal(f.rule, 'open-creat-mode');
    assert.equal(f.line, 3);
    assert.equal(f.column, 14);
    assert.equal(f.severity, 'warning');
    for (const key of ['title', 'explanation', 'fix']) assert.ok(f[key].length > 10, key);
  });

  test('every rule has text, a valid severity and ASCII American English', () => {
    assert.deepEqual([...RULE_IDS].sort(), Object.keys(RULES).sort());
    for (const id of RULE_IDS) {
      const r = RULES[id];
      assert.ok(['warning', 'info'].includes(r.severity), id);
      for (const key of ['title', 'explanation', 'fix']) {
        const text = typeof r[key] === 'function' ? r[key]({}) : r[key];
        assert.equal(typeof text, 'string', `${id}.${key}`);
        assert.match(text, /^[\x20-\x7e]+$/, `${id}.${key} non-ASCII`);
        assert.equal((text.match(/`/g) || []).length % 2, 0, `${id}.${key} unbalanced backticks`);
        assert.doesNotMatch(text, /behaviour|colour|initialis|recognis/i, `${id}.${key} spelling`);
      }
    }
  });

  test('findings are sorted by position', () => {
    const fs = run(fn('  read(fd, path, 4);\n  fork();\n  pipe(0);\n  return 0;'));
    const pos = fs.map((f) => f.line * 1000 + f.column);
    assert.deepEqual(pos, [...pos].sort((a, b) => a - b));
  });
});

describe('processes', () => {
  test('exit-in-child', () => {
    fires('exit-in-child', fn('  pid_t pid = fork();\n  if (pid == 0) {\n    exit(1);\n  }\n  return waitpid(pid, 0, 0);'), 4);
    fires('exit-in-child', fn('  if (fork() == 0)\n    exit(0);\n  return wait(0);'));
    fires('exit-in-child', fn('  pid_t pid;\n  if ((pid = fork()) == 0) { exit(2); }\n  return waitpid(pid, 0, 0);'));
    fires('exit-in-child', fn('  pid_t c = fork();\n  if (!c) exit(3);\n  return waitpid(c, 0, 0);'));
    fires('exit-in-child', fn('  pid_t pid;\n  switch (pid = fork()) {\n  case -1: return -1;\n  case 0: exit(1);\n  default: break;\n  }\n  return waitpid(pid, 0, 0);'));
    fires('exit-in-child', fn('  pid_t pid = fork();\n  if (0 == pid) { exit(1); }\n  return waitpid(pid, 0, 0);'));
    quiet('exit-in-child', fn('  pid_t pid = fork();\n  if (pid == 0) {\n    _exit(1);\n  }\n  return waitpid(pid, 0, 0);'));
    quiet('exit-in-child', fn('  pid_t pid = fork();\n  if (pid == -1) exit(1);\n  if (pid == 0) _exit(0);\n  return waitpid(pid, 0, 0);'));
    quiet('exit-in-child', fn('  pid_t pid = fork();\n  if (pid > 0) { waitpid(pid, 0, 0); exit(0); }\n  _exit(0);'));
    quiet('exit-in-child', fn('  if (fd < 0) exit(1);\n  return 0;'));
    // The child in the else branch of a parent test.
    fires('exit-in-child', fn('  pid_t pid = fork();\n  if (pid < 0) return -1;\n  if (pid > 0) {\n    return waitpid(pid, 0, 0);\n  } else {\n    execvp(path, &path);\n    exit(1);\n  }', 'int f(char *path)'), 8);
    fires('exit-in-child', fn('  pid_t pid = fork();\n  if (pid != 0) { waitpid(pid, 0, 0); return 0; }\n  else exit(1);'));
    fires('exit-in-child', fn('  pid_t pid = fork();\n  if (pid) {\n    waitpid(pid, 0, 0);\n    return 0;\n  }\n  exit(1);'), 7);
    // `pid > 0` covers the child only once -1 was handled; an else-if chain is not the child.
    quiet('exit-in-child', fn('  pid_t pid = fork();\n  if (pid > 0) { waitpid(pid, 0, 0); } else { perror("fork"); exit(1); }\n  return 0;'));
    quiet('exit-in-child', fn('  pid_t pid = fork();\n  if (pid > 0) { waitpid(pid, 0, 0); }\n  else if (pid == 0) { _exit(0); }\n  else { perror("fork"); exit(1); }\n  return 0;'));
    quiet('exit-in-child', fn('  pid_t pid = fork();\n  if (pid == -1) return -1;\n  if (pid) { waitpid(pid, 0, 0); }\n  exit(1);'));
  });

  test('exec-without-exit', () => {
    fires('exec-without-exit', fn('  pid_t pid = fork();\n  if (pid == 0) {\n    execvp(path, &path);\n  }\n  return waitpid(pid, 0, 0);', 'int f(char *path)'), 4);
    fires('exec-without-exit', fn('  pid_t pid = fork();\n  if (pid == 0) {\n    execl("/bin/ls", "ls", NULL);\n    perror("execl");\n    return -1;\n  }\n  return waitpid(pid, 0, 0);'));
    fires('exec-without-exit', fn('  if (fork() == 0) execlp("ls", "ls", (char *)NULL);\n  return wait(0);'));
    quiet('exec-without-exit', fn('  pid_t pid = fork();\n  if (pid == 0) {\n    execvp(path, &path);\n    _exit(127);\n  }\n  return waitpid(pid, 0, 0);'));
    quiet('exec-without-exit', fn('  pid_t pid = fork();\n  if (pid == 0) {\n    if (execvp(path, &path) == -1) { perror("exec"); _exit(127); }\n  }\n  return waitpid(pid, 0, 0);'));
    quiet('exec-without-exit', fn('  pid_t pid = fork();\n  if (pid == 0) {\n    execvp(path, &path);\n    abort();\n  }\n  return waitpid(pid, 0, 0);'));
    quiet('exec-without-exit', 'static void die(const char *m) { perror(m); _exit(127); }\n' +
      fn('  pid_t pid = fork();\n  if (pid == 0) {\n    execvp(path, &path);\n    die("exec");\n  }\n  return waitpid(pid, 0, 0);'));
    quiet('exec-without-exit', 'static void child_fail(void) { _exit(127); }\n' +
      fn('  pid_t pid = fork();\n  if (pid == 0) {\n    execvp(path, &path);\n    child_fail();\n  }\n  return waitpid(pid, 0, 0);'));
    // The child is the code after a parent branch that returns.
    fires('exec-without-exit', fn('  pid_t pid = fork();\n  if (pid == -1) return -1;\n  if (pid) {\n    return waitpid(pid, 0, 0);\n  }\n  execvp(path, &path);\n  return -1;', 'int f(char *path)'), 7);
    fires('exec-without-exit', fn('  pid_t pid = fork();\n  if (pid == -1) return -1;\n  if (pid > 0) return pid;\n  execvp(path, &path);\n  return -1;', 'int f(char *path)'));
    fires('exec-without-exit', fn('  pid_t pid = fork();\n  if (pid == -1) return -1;\n  if (pid > 0) {\n    waitpid(pid, 0, 0);\n  } else {\n    execvp(path, &path);\n    perror("exec");\n  }\n  return 0;', 'int f(char *path)'));
    quiet('exec-without-exit', fn('  pid_t pid = fork();\n  if (pid == -1) return -1;\n  if (pid) {\n    return waitpid(pid, 0, 0);\n  }\n  execvp(path, &path);\n  _exit(127);', 'int f(char *path)'));
    // exec outside a recognizable child branch: no guessing.
    quiet('exec-without-exit', fn('  execvp(path, &path);\n  return -1;'));
  });

  test('unchecked-result', () => {
    fires('unchecked-result', fn('  char buf[16];\n  read(fd, buf, sizeof buf);\n  return buf[0];'), 3);
    fires('unchecked-result', fn('  fork();\n  return 0;'));
    fires('unchecked-result', fn('  int p[2];\n  pipe(p);\n  return p[0];'));
    fires('unchecked-result', fn('  pthread_t t;\n  pthread_create(&t, NULL, worker, NULL);\n  return pthread_join(t, NULL);'));
    fires('unchecked-result', fn('  if (fd > 2)\n    open(path, O_RDONLY);\n  return 0;'));
    fires('unchecked-result', fn('  else_label: connect(fd, 0, 0);\n  return 0;'));
    const f = fires('unchecked-result', fn('  fork();\n  return 0;'));
    assert.match(f.explanation, /returns twice/);
    // mmap() fails with MAP_FAILED, not -1 or NULL.
    const mm = fires('unchecked-result', fn('  mmap(path, 4096, PROT_READ, MAP_SHARED | MAP_FIXED, fd, 0);\n  return 0;'));
    assert.match(mm.explanation, /MAP_FAILED/);
    assert.match(mm.fix, /== MAP_FAILED/);
    assert.doesNotMatch(mm.fix + mm.explanation, /== -1|-1, or NULL/);
    quiet('unchecked-result', fn('  char buf[16];\n  if (read(fd, buf, sizeof buf) == -1) return -1;\n  return 0;'));
    quiet('unchecked-result', fn('  char c;\n  (void)read(fd, &c, 1);\n  return 0;'));
    quiet('unchecked-result', fn('  close(fd);\n  unlink(path);\n  waitpid(-1, NULL, 0);\n  return 0;'));
    quiet('unchecked-result', fn('  ssize_t n = read(fd, path, 4);\n  return (int)n;'));
    // The last operand of ?: is used, not discarded (only a label or case ends with ':').
    quiet('unchecked-result', fn('  int fd2 = (fd & O_CREAT) ? open(path, fd, 0644) : open(path, fd);\n  return fd2;'));
    quiet('unchecked-result', fn('  return fd == 0 ? (errno = ETIMEDOUT, -1) : (int)read(fd, path, 4);'));
    quiet('unchecked-result', fn('  char small[256];\n  char *buf = fd + 1 <= (int)sizeof small ? small : malloc(fd + 1);\n  if (!buf) return -1;\n  return 0;'));
    quiet('unchecked-result', fn('  char scratch[16];\n  ssize_t n = fd < 4 ? read(fd, path, 4)\n                     : read(fd, scratch, sizeof scratch);\n  return (int)n;'));
    fires('unchecked-result', fn('  switch (fd) {\n  case 1: read(fd, path, 4); break;\n  default: fork();\n  }\n  return 0;'), 3);
    fires('unchecked-result', fn('  switch (fd) {\n  default: fork();\n  }\n  return 0;'), 3);
  });

  test('fork-without-wait', () => {
    fires('fork-without-wait', fn('  pid_t pid = fork();\n  if (pid == -1) return -1;\n  if (pid == 0) _exit(0);\n  return 0;'), 2);
    fires('fork-without-wait', fn('  if (fork() == 0) _exit(0);\n  return 0;'));
    quiet('fork-without-wait', fn('  pid_t pid = fork();\n  if (pid == 0) _exit(0);\n  return pid;'));
    quiet('fork-without-wait', fn('  pid_t pid = fork();\n  if (pid == -1) return -1;\n  if (pid == 0) _exit(0);\n  return waitpid(pid, NULL, 0) == -1 ? -1 : 0;'));
    quiet('fork-without-wait', fn('  pid_t pid = fork();\n  if (pid == 0) _exit(0);\n  pids[0] = pid;\n  return 0;'));
    quiet('fork-without-wait', fn('  pid_t pid = fork();\n  if (pid == 0) _exit(0);\n  *out = pid;\n  return 0;'));
    quiet('fork-without-wait', 'static void reap(pid_t p) { waitpid(p, NULL, 0); }\n' +
      fn('  pid_t pid = fork();\n  if (pid == 0) _exit(0);\n  reap(pid);\n  return 0;'));
    quiet('fork-without-wait', fn('  signal(SIGCHLD, SIG_IGN);\n  if (fork() == 0) _exit(0);\n  return 0;'));
  });

  test('fork-unchecked', () => {
    fires('fork-unchecked', fn('  int st;\n  pid_t pid = fork();\n  if (pid == 0) _exit(0);\n  waitpid(pid, &st, 0);\n  return st;'), 3);
    quiet('fork-unchecked', fn('  int st;\n  pid_t pid = fork();\n  if (pid == -1) return -1;\n  if (pid == 0) _exit(0);\n  waitpid(pid, &st, 0);\n  return st;'));
    quiet('fork-unchecked', fn('  int st;\n  pid_t pid = fork();\n  if (pid < 0) return -1;\n  if (pid == 0) _exit(0);\n  waitpid(pid, &st, 0);\n  return st;'));
    quiet('fork-unchecked', fn('  int st;\n  pid_t pid = fork();\n  if (pid == 0) _exit(0);\n  else if (pid > 0) waitpid(pid, &st, 0);\n  return 0;'));
    quiet('fork-unchecked', fn('  pid_t pid;\n  switch (pid = fork()) {\n  case -1: return -1;\n  case 0: _exit(0);\n  }\n  return waitpid(pid, 0, 0);'));
    quiet('fork-unchecked', fn('  pid_t pid = fork();\n  if (pid == 0) _exit(0);\n  return pid; /* -1 reaches the caller */'));
    quiet('fork-unchecked', fn('  int st;\n  pid_t pid = fork();\n  if (pid == (pid_t)-1) return -1;\n  if (pid == 0) _exit(0);\n  waitpid(pid, &st, 0);\n  return st;'));
    quiet('fork-unchecked', fn('  int st;\n  pid_t pid = fork();\n  if ((pid_t)-1 == pid) return -1;\n  if (pid == 0) _exit(0);\n  waitpid(pid, &st, 0);\n  return st;'));
  });

  test('stdio-before-fork', () => {
    const f = fires('stdio-before-fork', fn('  printf("starting\\n");\n  pid_t pid = fork();\n  if (pid == 0) _exit(0);\n  return pid;'), 3);
    assert.equal(f.severity, 'info');
    fires('stdio-before-fork', fn('  fprintf(stdout, "x");\n  pid_t pid = fork();\n  return pid;'));
    quiet('stdio-before-fork', fn('  printf("starting\\n");\n  fflush(stdout);\n  pid_t pid = fork();\n  return pid;'));
    quiet('stdio-before-fork', fn('  fprintf(stderr, "x");\n  pid_t pid = fork();\n  return pid;'));
    quiet('stdio-before-fork', fn('  pid_t pid = fork();\n  printf("after\\n");\n  return pid;'));
  });

  test('raw-wait-status and manual-status-decode', () => {
    fires('raw-wait-status', fn('  int status;\n  waitpid(-1, &status, 0);\n  if (status == 1) return 1;\n  return 0;'), 4);
    fires('raw-wait-status', fn('  int st;\n  wait(&st);\n  return st != 3;'));
    quiet('raw-wait-status', fn('  int status;\n  waitpid(-1, &status, 0);\n  if (status == 0) return 0;\n  return 1;'));
    quiet('raw-wait-status', fn('  int status;\n  waitpid(-1, &status, 0);\n  return WIFEXITED(status) && WEXITSTATUS(status) == 1;'));
    quiet('raw-wait-status', fn('  int status = 1;\n  return status == 1;'));
    // Overwritten with the decoded exit code: no longer a raw status.
    quiet('raw-wait-status', fn('  int status;\n  if (waitpid(-1, &status, 0) < 0) return -1;\n  if (!WIFEXITED(status)) return -1;\n  status = WEXITSTATUS(status);\n  if (status == 127) return -2;\n  return status;'));
    // ...until the next wait fills it again.
    fires('raw-wait-status', fn('  int status;\n  waitpid(-1, &status, 0);\n  status = WEXITSTATUS(status);\n  waitpid(-1, &status, 0);\n  return status == 2;'), 6);
    const info = fires('manual-status-decode', fn('  int status;\n  waitpid(-1, &status, 0);\n  return (status >> 8) & 0xff;'));
    assert.equal(info.severity, 'info');
    fires('manual-status-decode', fn('  int status;\n  waitpid(-1, &status, 0);\n  return status / 256;'));
    quiet('manual-status-decode', fn('  int status;\n  waitpid(-1, &status, 0);\n  return WEXITSTATUS(status) & 0xff;'));
  });

  test('wexitstatus-unguarded', () => {
    fires('wexitstatus-unguarded', fn('  int st;\n  if (waitpid(-1, &st, 0) == -1) return -1;\n  return WEXITSTATUS(st);'), 4);
    quiet('wexitstatus-unguarded', fn('  int st;\n  if (waitpid(-1, &st, 0) == -1) return -1;\n  return WIFEXITED(st) ? WEXITSTATUS(st) : -1;'));
    quiet('wexitstatus-unguarded', fn('  int st;\n  if (waitpid(-1, &st, 0) == -1) return -1;\n  if (WIFSIGNALED(st)) return 128 + WTERMSIG(st);\n  return WEXITSTATUS(st);'));
  });

  test('exit-status-range', () => {
    const f = fires('exit-status-range', fn('  exit(-1);'), 2);
    assert.match(f.explanation, /255/);
    fires('exit-status-range', fn('  _exit(300);'));
    quiet('exit-status-range', fn('  _exit(127);\n  exit(EXIT_FAILURE);\n  exit(0);'));
  });

  test('execl-missing-null', () => {
    fires('execl-missing-null', fn('  execl("/bin/ls", "ls", "-l");\n  _exit(127);'), 2);
    fires('execl-missing-null', fn('  execlp("ls", "ls");\n  _exit(127);'));
    fires('execl-missing-null', fn('  execle("/bin/ls", "ls", envp);\n  _exit(127);'));
    for (const end of ['NULL', '(char *)NULL', '(char *) 0', '0', '(char*)NULL']) {
      quiet('execl-missing-null', fn(`  execl("/bin/ls", "ls", "-l", ${end});\n  _exit(127);`));
    }
    quiet('execl-missing-null', fn('  execle("/bin/ls", "ls", (char *)NULL, envp);\n  _exit(127);'));
    quiet('execl-missing-null', fn('  execvp(path, argv);\n  _exit(127);'));
  });
});

describe('pipes and descriptors', () => {
  const forkAndWait = '  pid_t pid = fork();\n  if (pid == -1) return -1;\n';
  test('pipe-end-not-closed', () => {
    const both = fires('pipe-end-not-closed', fn(`  int fds[2];\n  if (pipe(fds) == -1) return -1;\n${forkAndWait}  if (pid == 0) _exit(0);\n  return waitpid(pid, 0, 0);`), 3);
    assert.match(both.explanation, /Neither/);
    const w = fires('pipe-end-not-closed', fn(`  int fds[2];\n  if (pipe(fds) == -1) return -1;\n${forkAndWait}  if (pid == 0) { close(fds[0]); _exit(0); }\n  return waitpid(pid, 0, 0);`));
    assert.match(w.explanation, /fds\[1\]/);
    assert.match(w.explanation, /end of file/);
    quiet('pipe-end-not-closed', fn(`  int fds[2];\n  if (pipe(fds) == -1) return -1;\n${forkAndWait}  if (pid == 0) { close(fds[0]); _exit(0); }\n  close(fds[0]);\n  close(fds[1]);\n  return waitpid(pid, 0, 0);`));
    // The child closes an end, but the parent keeps its own copy.
    const p = fires('pipe-end-not-closed', fn(`  int fds[2];\n  if (pipe(fds) == -1) return -1;\n${forkAndWait}  if (pid == 0) { close(fds[0]); _exit(0); }\n  close(fds[1]);\n  return waitpid(pid, 0, 0);`), 3);
    assert.match(p.title, /parent/);
    assert.match(p.explanation, /child closes `fds\[0\]`/);
    const capture = fires('pipe-end-not-closed', fn(`  int p[2];\n  ssize_t n;\n  if (pipe(p) == -1) return -1;\n${forkAndWait}  if (pid == 0) {\n    dup2(p[1], 1);\n    close(p[0]);\n    close(p[1]);\n    execvp(path, &path);\n    _exit(127);\n  }\n  while ((n = read(p[0], path, 4)) > 0) {}\n  close(p[0]);\n  waitpid(pid, NULL, 0);\n  return n < 0 ? -1 : 0;`), 4);
    assert.match(capture.explanation, /`p\[1\]` \(the write end\)/);
    assert.match(capture.explanation, /end of file/);
    quiet('pipe-end-not-closed', fn(`  int p[2];\n  if (pipe(p) == -1) return -1;\n${forkAndWait}  if (pid != 0) {\n    close(p[1]);\n    close(p[0]);\n    return waitpid(pid, 0, 0);\n  }\n  close(p[0]);\n  close(p[1]);\n  _exit(0);`));
    // Closed through a helper, or wrapped in a FILE: the helper or fclose() closes it.
    quiet('pipe-end-not-closed', 'static int xclose(int fd) { int e = errno; int r = close(fd); errno = e; return r; }\n' +
      fn(`  int fd[2];\n  if (pipe(fd) == -1) return -1;\n${forkAndWait}  if (pid == 0) { xclose(fd[1]); _exit(0); }\n  xclose(fd[0]);\n  xclose(fd[1]);\n  return waitpid(pid, 0, 0);`));
    quiet('pipe-end-not-closed', fn(`  int p[2];\n  FILE *in;\n  if (pipe(p) == -1) return -1;\n${forkAndWait}  if (pid == 0) { dup2(p[1], 1); close(p[1]); _exit(0); }\n  close(p[1]);\n  if ((in = fdopen(p[0], "r")) == NULL) return -1;\n  fclose(in);\n  return waitpid(pid, 0, 0);`));
    // Handed to a helper or aliased: the helper may close them.
    quiet('pipe-end-not-closed', fn(`  int fds[2];\n  if (pipe(fds) == -1) return -1;\n${forkAndWait}  close_both(fds);\n  return waitpid(pid, 0, 0);`));
    quiet('pipe-end-not-closed', fn(`  int fds[2];\n  if (pipe(fds) == -1) return -1;\n${forkAndWait}  int rd = fds[0];\n  close(rd);\n  close(fds[1]);\n  return waitpid(pid, 0, 0);`));
    quiet('pipe-end-not-closed', fn(`  int fds[2], i;\n  if (pipe(fds) == -1) return -1;\n${forkAndWait}  for (i = 0; i < 2; i++) close(fds[i]);\n  return waitpid(pid, 0, 0);`));
    // No fork: a pipe used within one process (or given to the caller) is not this rule's business.
    quiet('pipe-end-not-closed', fn('  int fds[2];\n  if (pipe(fds) == -1) return -1;\n  return fds[0];'));
    quiet('pipe-end-not-closed', fn(`  if (pipe(out) == -1) return -1;\n${forkAndWait}  return 0;`, 'int f(int out[2])'));
  });

  test('resource-leak', () => {
    const f = fires('resource-leak', fn('  char buf[8];\n  int in = open(path, O_RDONLY);\n  if (in == -1) return -1;\n  if (read(in, buf, sizeof buf) == -1) return -1;\n  return buf[0];'), 3);
    assert.match(f.fix, /close\(in\)/);
    fires('resource-leak', fn('  DIR *d = opendir(path);\n  if (d == NULL) return -1;\n  while (readdir(d) != NULL) fd++;\n  return fd;'));
    fires('resource-leak', fn('  FILE *fp = fopen(path, "r");\n  if (!fp) return -1;\n  fgetc(fp);\n  return 0;'));
    quiet('resource-leak', fn('  int in = open(path, O_RDONLY);\n  if (in == -1) return -1;\n  return close(in);'));
    quiet('resource-leak', fn('  int in = open(path, O_RDONLY);\n  return in;'));
    quiet('resource-leak', fn('  int in = open(path, O_RDONLY);\n  if (in == -1) return -1;\n  *out = in;\n  return 0;', 'int f(char *path, int *out)'));
    quiet('resource-leak', fn('  int in = open(path, O_RDONLY);\n  if (in == -1) return -1;\n  return copy_all(in, fd);'));
    quiet('resource-leak', fn('  int in = open(path, O_RDONLY);\n  if (in == -1) _exit(1);\n  dup2(in, 0);\n  _exit(0);'));
    quiet('resource-leak', fn('  DIR *d = opendir(path);\n  if (d == NULL) return -1;\n  return closedir(d);'));
    quiet('resource-leak', 'static int g_fd;\n' + fn('  g_fd = open(path, O_RDONLY);\n  return g_fd;'));
    quiet('resource-leak', fn('  struct pollfd p = { open(path, O_RDONLY), 0, 0 };\n  return p.fd;'));
  });

  test('open-creat-mode', () => {
    fires('open-creat-mode', fn('  int out = open(path, O_WRONLY | O_CREAT | O_TRUNC);\n  return out;'), 2);
    fires('open-creat-mode', fn('  return openat(fd, path, O_CREAT | O_EXCL | O_RDWR);'));
    quiet('open-creat-mode', fn('  return open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);'));
    quiet('open-creat-mode', fn('  return openat(fd, path, O_CREAT | O_RDWR, S_IRUSR | S_IWUSR);'));
    quiet('open-creat-mode', fn('  return open(path, O_RDONLY);'));
    quiet('open-creat-mode', fn('  return open(path, fd);')); // flags in a variable: unknown
  });

  test('fd-zero-is-valid', () => {
    fires('fd-zero-is-valid', fn('  int in = open(path, O_RDONLY);\n  if (in <= 0) return -1;\n  return close(in);'), 3);
    fires('fd-zero-is-valid', fn('  int s = socket(AF_INET, SOCK_STREAM, 0);\n  if (!s) return -1;\n  return s;'));
    fires('fd-zero-is-valid', fn('  int in = open(path, O_RDONLY);\n  if (in > 0) close(in);\n  return 0;'));
    fires('fd-zero-is-valid', fn('  int in;\n  if ((in = open(path, O_RDONLY)) == 0) return -1;\n  return in;'));
    quiet('fd-zero-is-valid', fn('  int in = open(path, O_RDONLY);\n  if (in < 0) return -1;\n  return in;'));
    quiet('fd-zero-is-valid', fn('  int in = open(path, O_RDONLY);\n  if (in == -1) return -1;\n  return in >= 0;'));
    quiet('fd-zero-is-valid', fn('  int n = read(fd, path, 4);\n  if (n <= 0) return -1;\n  return n;'));
  });

  test('errno-clobbered', () => {
    const f = fires('errno-clobbered', fn('  int out = open(path, O_RDONLY);\n  if (out == -1) {\n    close(fd);\n    return -1;\n  }\n  return out;'), 4);
    assert.equal(f.severity, 'info');
    quiet('errno-clobbered', fn('  int out = open(path, O_RDONLY);\n  if (out == -1) {\n    int saved = errno;\n    close(fd);\n    errno = saved;\n    return -1;\n  }\n  return out;'));
    quiet('errno-clobbered', fn('  int out = open(path, O_RDONLY);\n  if (out == -1) {\n    return -1;\n  }\n  return out;'));
    quiet('errno-clobbered', fn('  if (fd > 3) {\n    close(fd);\n    return -1;\n  }\n  return 0;'));
  });
});

describe('reading and writing', () => {
  test('write-result-ignored', () => {
    const f = fires('write-result-ignored', fn('  write(fd, "x", 1);\n  return 0;'), 2);
    assert.equal(f.severity, 'info');
    fires('write-result-ignored', fn('  send(fd, path, 4, 0);\n  return 0;'));
    quiet('write-result-ignored', fn('  if (write(fd, "x", 1) != 1) return -1;\n  return 0;'));
    quiet('write-result-ignored', fn('  (void)write(fd, "x", 1);\n  return 0;'));
    // In a signal handler there is nothing useful to do with the result.
    quiet('write-result-ignored', 'static void h(int s) { (void)s; write(2, "!", 1); }\n' +
      fn('  struct sigaction sa = {0};\n  sa.sa_handler = h;\n  return sigaction(SIGINT, &sa, NULL);'));
  });

  test('partial-write-ignored', () => {
    const f = fires('partial-write-ignored', fn('  if (write(fd, path, strlen(path)) == -1) {\n    return -1;\n  }\n  return 0;'), 2);
    assert.equal(f.severity, 'info');
    fires('partial-write-ignored', fn('  ssize_t n = write(fd, path, strlen(path));\n  if (n < 0)\n    return -1;\n  return 0;'), 2);
    fires('partial-write-ignored', fn('  ssize_t n;\n  if ((n = send(fd, path, len, 0)) == -1) return -1;\n  return 0;', 'int f(int fd, char *path, size_t len)'));
    fires('partial-write-ignored', fn('  if (-1 == write(fd, path, len)) return -1;\n  return 0;', 'int f(int fd, char *path, size_t len)'));
    // The count is used, the write is in a loop, or it is one small fixed-size value.
    quiet('partial-write-ignored', fn('  ssize_t n = write(fd, path, strlen(path));\n  if (n < 0) return -1;\n  if ((size_t)n != strlen(path)) return -1;\n  return 0;'));
    quiet('partial-write-ignored', fn('  ssize_t n = write(fd, path, strlen(path));\n  if (n < 0) return -1;\n  return (int)n;'));
    quiet('partial-write-ignored', fn('  if (write(fd, path, len) != (ssize_t)len) return -1;\n  return 0;', 'int f(int fd, char *path, size_t len)'));
    quiet('partial-write-ignored', fn('  while (len > 0) {\n    ssize_t n = write(fd, path, len);\n    if (n < 0) return -1;\n    path += n;\n    len -= (size_t)n;\n  }\n  return 0;', 'int f(int fd, char *path, size_t len)'));
    quiet('partial-write-ignored', fn('  int v = 1;\n  if (write(fd, &v, sizeof v) == -1) return -1;\n  if (write(fd, "x", 1) == -1) return -1;\n  return 0;'));
    quiet('partial-write-ignored', fn('  return (int)write(fd, path, strlen(path));'));
  });

  test('single-read', () => {
    const f = fires('single-read', fn('  char buf[256];\n  ssize_t n = read(fd, buf, sizeof buf);\n  if (n == -1) return -1;\n  return buf[0];'), 3);
    assert.equal(f.severity, 'info');
    quiet('single-read', fn('  char buf[256];\n  ssize_t n;\n  while ((n = read(fd, buf, sizeof buf)) > 0) { }\n  return (int)n;'));
    quiet('single-read', fn('  char buf[256];\n  for (;;) {\n    ssize_t n = read(fd, buf, sizeof buf);\n    if (n <= 0) return (int)n;\n  }'));
    quiet('single-read', fn('  char buf[256];\n  ssize_t n;\n  do { n = read(fd, buf, sizeof buf); } while (n == -1 && errno == EINTR);\n  return (int)n;'));
    quiet('single-read', fn('  char c;\n  ssize_t n = read(fd, &c, 1);\n  return n == 1 ? c : -1;'));
    quiet('single-read', fn('  return (int)read(fd, path, 10);')); // the caller's buffer
    quiet('single-read', fn('  char buf[8];\n  if (read(fd, buf, 4) != 4) return -1;\n  return buf[0];'));
  });

  test('read-buffer-unterminated', () => {
    fires('read-buffer-unterminated', fn('  char buf[64];\n  ssize_t n = read(fd, buf, sizeof buf);\n  if (n <= 0) return -1;\n  return (int)strlen(buf);'), 5);
    fires('read-buffer-unterminated', fn('  char buf[64];\n  if (read(fd, buf, 63) <= 0) return -1;\n  return atoi(buf);'));
    fires('read-buffer-unterminated', fn('  char buf[64];\n  if (recv(fd, buf, 63, 0) <= 0) return -1;\n  return strcmp(buf, "hello") == 0;'));
    quiet('read-buffer-unterminated', fn('  char buf[64];\n  ssize_t n = read(fd, buf, sizeof buf - 1);\n  if (n <= 0) return -1;\n  buf[n] = \'\\0\';\n  return (int)strlen(buf);'));
    quiet('read-buffer-unterminated', fn('  char buf[64] = {0};\n  if (read(fd, buf, sizeof buf - 1) <= 0) return -1;\n  return atoi(buf);'));
    quiet('read-buffer-unterminated', fn('  char buf[64];\n  memset(buf, 0, sizeof buf);\n  if (read(fd, buf, 63) <= 0) return -1;\n  return atoi(buf);'));
    quiet('read-buffer-unterminated', fn('  char buf[64];\n  ssize_t n = read(fd, buf, sizeof buf);\n  return n > 0 ? (int)n : -1;'));
  });

  test('read-terminator-overflow', () => {
    fires('read-terminator-overflow', fn('  char buf[64];\n  ssize_t n = read(fd, buf, sizeof buf);\n  if (n < 0) return -1;\n  buf[n] = \'\\0\';\n  return (int)strlen(buf);'), 5);
    fires('read-terminator-overflow', fn('  char buf[64];\n  ssize_t n;\n  n = read(fd, buf, sizeof(buf));\n  if (n < 0) return -1;\n  buf[n] = 0;\n  return buf[0];'));
    quiet('read-terminator-overflow', fn('  char buf[64];\n  ssize_t n = read(fd, buf, sizeof buf - 1);\n  if (n < 0) return -1;\n  buf[n] = \'\\0\';\n  return buf[0];'));
    quiet('read-terminator-overflow', fn('  char buf[64];\n  ssize_t n = read(fd, buf, sizeof buf);\n  if (n < 0 || n == sizeof buf - 1) return -1;\n  buf[n] = 0;\n  return buf[0];'));
    // A full buffer is rejected before the terminator is stored.
    for (const guard of ['n == sizeof buf', 'n >= (ssize_t)sizeof buf', 'sizeof buf == n', '(size_t)n == sizeof(buf)', 'sizeof (buf) <= n']) {
      quiet('read-terminator-overflow', fn(`  char buf[32];\n  ssize_t n = read(fd, buf, sizeof buf);\n  if (n < 0) return -1;\n  if (${guard}) { errno = EOVERFLOW; return -1; }\n  buf[n] = '\\0';\n  return (int)strtol(buf, NULL, 10);`));
    }
    fires('read-terminator-overflow', fn('  char buf[32], other[8];\n  ssize_t n = read(fd, buf, sizeof buf);\n  if (n < 0 || n == sizeof other) return -1;\n  buf[n] = 0;\n  return buf[0];'));
  });

  test('sizeof-pointer', () => {
    fires('sizeof-pointer', fn('  return (int)read(fd, path, sizeof path);'), 2);
    fires('sizeof-pointer', fn('  memset(buf, 0, sizeof(buf));\n  return 0;', 'int f(char buf[])'));
    fires('sizeof-pointer', fn('  char *p = malloc(64);\n  if (!p) return -1;\n  snprintf(p, sizeof p, "%d", fd);\n  free(p);\n  return 0;'));
    quiet('sizeof-pointer', fn('  char buf[64];\n  return (int)read(fd, buf, sizeof buf);'));
    quiet('sizeof-pointer', fn('  struct stat *st = malloc(sizeof *st);\n  memset(st, 0, sizeof *st);\n  free(st);\n  return 0;'));
    quiet('sizeof-pointer', fn('  char *q;\n  memcpy(&q, &path, sizeof path);\n  return 0;'));
  });

  test('unsigned-syscall-result', () => {
    fires('unsigned-syscall-result', fn('  char buf[8];\n  size_t n = read(fd, buf, sizeof buf);\n  return n == (size_t)-1;'), 3);
    fires('unsigned-syscall-result', fn('  unsigned int n;\n  n = write(fd, path, 4);\n  return (int)n;'));
    quiet('unsigned-syscall-result', fn('  char buf[8];\n  ssize_t n = read(fd, buf, sizeof buf);\n  return (int)n;'));
    quiet('unsigned-syscall-result', fn('  int n = (int)write(fd, path, 4);\n  return n;'));
  });

  test('read-loop-error-ignored', () => {
    fires('read-loop-error-ignored', fn('  char buf[64];\n  ssize_t n;\n  int total = 0;\n  while ((n = read(fd, buf, sizeof buf)) > 0)\n    total += n;\n  return total;'), 5);
    quiet('read-loop-error-ignored', fn('  char buf[64];\n  ssize_t n;\n  int total = 0;\n  while ((n = read(fd, buf, sizeof buf)) > 0)\n    total += n;\n  if (n == -1) return -1;\n  return total;'));
    quiet('read-loop-error-ignored', fn('  char buf[64];\n  ssize_t n;\n  while ((n = read(fd, buf, sizeof buf)) > 0) { }\n  return n < 0 ? -1 : 0;'));
    quiet('read-loop-error-ignored', fn('  char buf[64];\n  ssize_t n;\n  while ((n = read(fd, buf, sizeof buf)) > 0) { }\n  return (int)n;'));
    quiet('read-loop-error-ignored', fn('  char buf[64];\n  ssize_t n;\n  while ((n = read(fd, buf, sizeof buf)) != 0) { if (n == -1) return -1; }\n  return 0;'));
  });

  test('uninitialized-buffer-pointer', () => {
    fires('uninitialized-buffer-pointer', fn('  char *buf;\n  ssize_t n = read(fd, buf, 100);\n  return (int)n;'), 3);
    fires('uninitialized-buffer-pointer', fn('  char *line;\n  if (fgets(line, 80, stdin) == NULL) return -1;\n  return 0;'));
    quiet('uninitialized-buffer-pointer', fn('  char *buf = malloc(100);\n  ssize_t n = read(fd, buf, 100);\n  free(buf);\n  return (int)n;'));
    quiet('uninitialized-buffer-pointer', fn('  char *buf;\n  buf = malloc(100);\n  if (!buf) return -1;\n  ssize_t n = read(fd, buf, 100);\n  free(buf);\n  return (int)n;'));
    quiet('uninitialized-buffer-pointer', fn('  char storage[100];\n  char *buf;\n  buf = storage;\n  return (int)read(fd, buf, 100);'));
  });
});

describe('signals', () => {
  const install = (h) => `  struct sigaction sa;\n  memset(&sa, 0, sizeof sa);\n  sa.sa_handler = ${h};\n  sigemptyset(&sa.sa_mask);\n  return sigaction(SIGINT, &sa, NULL);`;

  test('unsafe-call-in-handler', () => {
    const f = fires('unsafe-call-in-handler', 'static void on_int(int s) {\n  printf("got %d\\n", s);\n}\n' + fn(install('on_int'), 'int f(void)'), 2);
    assert.match(f.explanation, /on_int/);
    fires('unsafe-call-in-handler', 'static void h(int s) { (void)s; free(global_ptr); }\n' + fn('  signal(SIGTERM, h);\n  return 0;', 'int f(void)'));
    fires('unsafe-call-in-handler', 'static void h(int s) { (void)s; exit(1); }\n' + fn(install('&h'), 'int f(void)'));
    fires('unsafe-call-in-handler', 'static void h(int s, siginfo_t *i, void *c) { (void)s; (void)i; (void)c; malloc(1); }\n' +
      fn('  struct sigaction sa = {0};\n  sa.sa_sigaction = h;\n  sa.sa_flags = SA_SIGINFO;\n  return sigaction(SIGINT, &sa, NULL);', 'int f(void)'));
    quiet('unsafe-call-in-handler', 'static void h(int s) { (void)s; write(2, "!", 1); _exit(1); }\n' + fn(install('h'), 'int f(void)'));
    // printf in an ordinary function is fine.
    quiet('unsafe-call-in-handler', 'static void report(int s) { printf("%d\\n", s); }\n' + fn('  report(1);\n  return 0;', 'int f(void)'));
  });

  test('handler-flag-type and handler-flag-not-sig-atomic', () => {
    fires('handler-flag-type', 'static int got;\nstatic void h(int s) { (void)s; got = 1; }\n' + fn(install('h'), 'int f(void)'), 2);
    fires('handler-flag-type', 'static sig_atomic_t got;\nstatic void h(int s) { (void)s; got++; }\n' + fn(install('h'), 'int f(void)'));
    const info = fires('handler-flag-not-sig-atomic', 'static volatile int got;\nstatic void h(int s) { (void)s; got = 1; }\n' + fn(install('h'), 'int f(void)'));
    assert.equal(info.severity, 'info');
    quiet('handler-flag-type', 'static volatile sig_atomic_t got;\nstatic void h(int s) { (void)s; got = 1; }\n' + fn(install('h'), 'int f(void)'));
    quiet('handler-flag-not-sig-atomic', 'static volatile sig_atomic_t got;\nstatic void h(int s) { (void)s; got += 1; }\n' + fn(install('h'), 'int f(void)'));
    quiet('handler-flag-type', 'static atomic_int got;\nstatic void h(int s) { (void)s; got = 1; }\n' + fn(install('h'), 'int f(void)'));
    quiet('handler-flag-type', 'static void h(int s) { int local = s; local++; (void)local; }\n' + fn(install('h'), 'int f(void)'));
    // Not a handler: plain globals are fine.
    quiet('handler-flag-type', 'static int count;\nstatic void bump(int s) { count += s; }\n' + fn('  bump(1);\n  return count;', 'int f(void)'));
  });

  test('signal-function', () => {
    const f = fires('signal-function', 'static void h(int s) { (void)s; }\n' + fn('  signal(SIGINT, h);\n  return 0;', 'int f(void)'), 3);
    assert.equal(f.severity, 'info');
    quiet('signal-function', fn('  signal(SIGPIPE, SIG_IGN);\n  signal(SIGINT, SIG_DFL);\n  return 0;', 'int f(void)'));
  });

  test('sigaction-uninitialized and sigaction-mask-uninitialized', () => {
    fires('sigaction-uninitialized', 'static void h(int s) { (void)s; }\n' +
      fn('  struct sigaction sa;\n  sa.sa_handler = h;\n  return sigaction(SIGINT, &sa, NULL);', 'int f(void)'), 5);
    const info = fires('sigaction-mask-uninitialized', 'static void h(int s) { (void)s; }\n' +
      fn('  struct sigaction sa;\n  sa.sa_handler = h;\n  sa.sa_flags = 0;\n  return sigaction(SIGINT, &sa, NULL);', 'int f(void)'));
    assert.equal(info.severity, 'info');
    quiet('sigaction-uninitialized', fn(install('h'), 'int f(void)'));
    quiet('sigaction-uninitialized', fn('  struct sigaction sa = {0};\n  sa.sa_handler = h;\n  return sigaction(SIGINT, &sa, NULL);', 'int f(void)'));
    quiet('sigaction-uninitialized', fn('  struct sigaction sa;\n  sa.sa_handler = h;\n  sa.sa_flags = SA_RESTART;\n  sigemptyset(&sa.sa_mask);\n  return sigaction(SIGINT, &sa, NULL);', 'int f(void)'));
    quiet('sigaction-mask-uninitialized', fn('  struct sigaction sa;\n  sa.sa_handler = h;\n  sa.sa_flags = SA_RESTART;\n  sigemptyset(&sa.sa_mask);\n  return sigaction(SIGINT, &sa, NULL);', 'int f(void)'));
    // The old action filled by the kernel can be passed back.
    quiet('sigaction-uninitialized', fn('  struct sigaction sa = {0}, old;\n  sa.sa_handler = h;\n  if (sigaction(SIGINT, &sa, &old) == -1) return -1;\n  return sigaction(SIGINT, &old, NULL);', 'int f(void)'));
  });
});

describe('threads', () => {
  test('thread-arg-loop-var', () => {
    fires('thread-arg-loop-var', fn('  pthread_t t[4];\n  int i;\n  for (i = 0; i < 4; i++)\n    if (pthread_create(&t[i], NULL, worker, &i) != 0) return -1;\n  for (i = 0; i < 4; i++) pthread_join(t[i], NULL);\n  return 0;', 'int f(void)'), 5);
    fires('thread-arg-loop-var', fn('  pthread_t t[4];\n  for (int i = 0; i < 4; i++) {\n    if (pthread_create(&t[i], NULL, worker, (void *)&i) != 0) return -1;\n  }\n  return pthread_join(t[0], NULL);', 'int f(void)'));
    quiet('thread-arg-loop-var', fn('  pthread_t t[4];\n  int ids[4], i;\n  for (i = 0; i < 4; i++) {\n    ids[i] = i;\n    if (pthread_create(&t[i], NULL, worker, &ids[i]) != 0) return -1;\n  }\n  for (i = 0; i < 4; i++) pthread_join(t[i], NULL);\n  return 0;', 'int f(void)'));
    quiet('thread-arg-loop-var', fn('  pthread_t t;\n  int i = 3;\n  if (pthread_create(&t, NULL, worker, &i) != 0) return -1;\n  return pthread_join(t, NULL);', 'int f(void)'));
  });

  test('thread-not-joined', () => {
    fires('thread-not-joined', fn('  pthread_t t;\n  if (pthread_create(&t, NULL, worker, NULL) != 0) return -1;\n  return 0;', 'int f(void)'), 3);
    quiet('thread-not-joined', fn('  pthread_t t;\n  if (pthread_create(&t, NULL, worker, NULL) != 0) return -1;\n  return pthread_join(t, NULL);', 'int f(void)'));
    quiet('thread-not-joined', fn('  pthread_t t;\n  if (pthread_create(&t, NULL, worker, NULL) != 0) return -1;\n  return pthread_detach(t);', 'int f(void)'));
  });

  test('exit-in-thread', () => {
    fires('exit-in-thread', 'static void *worker(void *a) { if (!a) exit(1); return a; }\n' +
      fn('  pthread_t t;\n  if (pthread_create(&t, NULL, worker, NULL) != 0) return -1;\n  return pthread_join(t, NULL);', 'int f(void)'), 1);
    quiet('exit-in-thread', 'static void *worker(void *a) { if (!a) pthread_exit(NULL); return a; }\n' +
      fn('  pthread_t t;\n  if (pthread_create(&t, NULL, worker, NULL) != 0) return -1;\n  return pthread_join(t, NULL);', 'int f(void)'));
  });

  test('pthread-error-check', () => {
    fires('pthread-error-check', fn('  pthread_t t;\n  if (pthread_create(&t, NULL, worker, NULL) == -1) return -1;\n  return pthread_join(t, NULL);', 'int f(void)'), 3);
    fires('pthread-error-check', fn('  if (pthread_mutex_lock(&m) < 0) return -1;\n  return pthread_mutex_unlock(&m);', 'int f(void)'));
    quiet('pthread-error-check', fn('  pthread_t t;\n  if (pthread_create(&t, NULL, worker, NULL) != 0) return -1;\n  return pthread_join(t, NULL);', 'int f(void)'));
    quiet('pthread-error-check', fn('  if (sem_wait(&s) == -1) return -1;\n  return 0;', 'int f(void)'));
  });

  test('mutex-return-while-locked', () => {
    fires('mutex-return-while-locked', fn('  pthread_mutex_lock(&a->lock);\n  if (a->balance < 0)\n    return -1;\n  a->balance--;\n  pthread_mutex_unlock(&a->lock);\n  return 0;', 'int f(struct account *a)'), 4);
    quiet('mutex-return-while-locked', fn('  pthread_mutex_lock(&a->lock);\n  if (a->balance < 0) {\n    pthread_mutex_unlock(&a->lock);\n    return -1;\n  }\n  a->balance--;\n  pthread_mutex_unlock(&a->lock);\n  return 0;', 'int f(struct account *a)'));
    quiet('mutex-return-while-locked', fn('  int r;\n  pthread_mutex_lock(&a->lock);\n  r = a->balance;\n  pthread_mutex_unlock(&a->lock);\n  return r;', 'int f(struct account *a)'));
    // Returning because the lock itself failed: the mutex is not held there.
    quiet('mutex-return-while-locked', fn('  int err, r;\n  err = pthread_mutex_lock(&a->lock);\n  if (err != 0) {\n    errno = err;\n    return -1;\n  }\n  r = a->balance;\n  pthread_mutex_unlock(&a->lock);\n  return r;', 'int f(struct account *a)'));
    quiet('mutex-return-while-locked', fn('  long r;\n  if (pthread_mutex_lock(&a->lock) != 0)\n    return -1;\n  r = a->balance;\n  pthread_mutex_unlock(&a->lock);\n  return r;', 'long f(struct account *a)'));
    quiet('mutex-return-while-locked', fn('  int err, r;\n  if ((err = pthread_mutex_lock(&a->lock))) { errno = err; return -1; }\n  r = a->balance;\n  pthread_mutex_unlock(&a->lock);\n  return r;', 'int f(struct account *a)'));
    quiet('mutex-return-while-locked', fn('  int r;\n  int err = pthread_mutex_lock(&a->lock);\n  if (err) return -err;\n  r = a->balance;\n  pthread_mutex_unlock(&a->lock);\n  return r;', 'int f(struct account *a)'));
    // A later failure while the lock is held still counts.
    fires('mutex-return-while-locked', fn('  int err = pthread_mutex_lock(&a->lock);\n  if (err != 0) return -1;\n  if (a->balance < 0) return -1;\n  pthread_mutex_unlock(&a->lock);\n  return 0;', 'int f(struct account *a)'), 4);
    fires('mutex-return-while-locked', fn('  int err = pthread_mutex_lock(&a->lock);\n  if (err != 0) return -1;\n  err = check(a);\n  if (err != 0) return -1;\n  pthread_mutex_unlock(&a->lock);\n  return 0;', 'int f(struct account *a)'), 5);
    fires('mutex-return-while-locked', fn('  if (pthread_mutex_lock(&a->lock) == 0) {\n    if (a->balance < 0) return -1;\n    pthread_mutex_unlock(&a->lock);\n  }\n  return 0;', 'int f(struct account *a)'), 3);
  });
});

describe('sockets', () => {
  test('port-byte-order', () => {
    fires('port-byte-order', fn('  struct sockaddr_in a = {0};\n  a.sin_port = 8080;\n  return 0;', 'int f(void)'), 3);
    fires('port-byte-order', fn('  struct sockaddr_in a = {0};\n  a.sin_port = port;\n  return 0;', 'int f(unsigned short port)'));
    fires('port-byte-order', fn('  struct sockaddr_in a = {0};\n  a.sin_addr.s_addr = INADDR_LOOPBACK;\n  return 0;', 'int f(void)'));
    fires('port-byte-order', fn('  addr->sin_port = 80;\n  return 0;', 'int f(struct sockaddr_in *addr)'));
    quiet('port-byte-order', fn('  struct sockaddr_in a = {0};\n  a.sin_port = htons(port);\n  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);\n  return 0;', 'int f(unsigned short port)'));
    quiet('port-byte-order', fn('  struct sockaddr_in a = {0};\n  a.sin_port = 0;\n  a.sin_addr.s_addr = INADDR_ANY;\n  return 0;', 'int f(void)'));
    quiet('port-byte-order', fn('  struct sockaddr_in a = {0};\n  a.sin_port = other->sin_port;\n  return 0;', 'int f(struct sockaddr_in *other)'));
    quiet('port-byte-order', fn('  struct sockaddr_in a = {0};\n  a.sin_port = p;\n  return 0;', 'int f(in_port_t p)'));
    // Already converted into the variable.
    quiet('port-byte-order', fn('  struct sockaddr_in a = {0};\n  uint16_t nport = htons(port);\n  a.sin_port = nport;\n  return 0;', 'int f(uint16_t port)'));
    quiet('port-byte-order', fn('  struct sockaddr_in a = {0};\n  unsigned short nport;\n  nport = htons((unsigned short)port);\n  a.sin_port = nport;\n  return 0;', 'int f(int port)'));
  });

  test('accept-len-uninitialized', () => {
    fires('accept-len-uninitialized', fn('  struct sockaddr_in peer;\n  socklen_t len;\n  return accept(fd, (struct sockaddr *)&peer, &len);'), 4);
    quiet('accept-len-uninitialized', fn('  struct sockaddr_in peer;\n  socklen_t len = sizeof peer;\n  return accept(fd, (struct sockaddr *)&peer, &len);'));
    quiet('accept-len-uninitialized', fn('  struct sockaddr_in peer;\n  socklen_t len;\n  len = sizeof peer;\n  return accept(fd, (struct sockaddr *)&peer, &len);'));
    quiet('accept-len-uninitialized', fn('  return accept(fd, NULL, NULL);'));
  });

  test('mmap-null-check', () => {
    fires('mmap-null-check', fn('  long *p = mmap(NULL, 4096, PROT_READ, MAP_SHARED | MAP_ANONYMOUS, -1, 0);\n  if (p == NULL) return -1;\n  return (int)p[0];'), 3);
    fires('mmap-null-check', fn('  char *p = (char *)mmap(NULL, 4096, PROT_READ, MAP_PRIVATE, fd, 0);\n  if (!p) return -1;\n  return p[0];'));
    quiet('mmap-null-check', fn('  long *p = mmap(NULL, 4096, PROT_READ, MAP_SHARED | MAP_ANONYMOUS, -1, 0);\n  if (p == MAP_FAILED) return -1;\n  return (int)p[0];'));
  });
});

describe('conditions', () => {
  test('assignment-in-condition', () => {
    fires('assignment-in-condition', fn('  if (fd = -1) return -1;\n  return fd;'), 2);
    fires('assignment-in-condition', fn('  int n;\n  while (n = read(fd, path, 1)) { }\n  return n;'));
    quiet('assignment-in-condition', fn('  if (fd == -1) return -1;\n  return fd;'));
    quiet('assignment-in-condition', fn('  int n;\n  while ((n = read(fd, path, 1)) > 0) { }\n  return n;'));
    quiet('assignment-in-condition', fn('  char *p;\n  if ((p = malloc(4))) free(p);\n  return 0;'));
    quiet('assignment-in-condition', fn('  for (int i = 0; i < fd; i++) { }\n  return 0;'));
  });

  test('assign-compare-precedence', () => {
    const f = fires('assign-compare-precedence', fn('  int in;\n  if (in = open(path, O_RDONLY) == -1) return -1;\n  return in;'), 3);
    assert.match(f.explanation, /0 or 1/);
    fires('assign-compare-precedence', fn('  ssize_t n;\n  while (n = read(fd, path, 4) > 0) { }\n  return 0;'));
    quiet('assign-compare-precedence', fn('  int in;\n  if ((in = open(path, O_RDONLY)) == -1) return -1;\n  return in;'));
  });
});

describe('a real student mistake from the website', () => {
  test('the copy-file attempt in test/fixtures/tcc/job_warnings_and_tests.c', () => {
    const src = readFileSync(join(here, 'fixtures', 'tcc', 'job_warnings_and_tests.c'), 'utf8');
    const rules = run(src).map((f) => f.rule);
    assert.ok(rules.includes('resource-leak'), rules.join());      // out is never closed
    assert.ok(rules.includes('read-loop-error-ignored'), rules.join());
    assert.ok(rules.includes('write-result-ignored'), rules.join());
  });
});

// --------------------------------------------------- no false positives

const exercises = join(root, 'exercises');
const examples = existsSync(exercises)
  ? readdirSync(exercises).map((d) => join(exercises, d, '.meta', 'example.c')).filter((p) => existsSync(p))
  : [];

describe('no false warnings on correct code', () => {
  test('there are reference solutions to check', () => {
    assert.ok(examples.length >= 1);
  });

  for (const path of examples) {
    const slug = path.split(/[\\/]/).slice(-3)[0];
    test(`reference solution: ${slug}`, () => {
      const src = readFileSync(path, 'utf8');
      const warnings = run(src).filter((f) => f.severity === 'warning');
      assert.deepEqual(warnings.map((w) => `${w.line}:${w.column} ${w.rule}`), []);
    });
  }

  const correct = join(here, 'fixtures', 'mentor', 'correct');
  for (const name of existsSync(correct) ? readdirSync(correct).filter((f) => f.endsWith('.c')) : []) {
    test(`correct fixture: ${name} (no findings at all)`, () => {
      const findings = run(readFileSync(join(correct, name), 'utf8'));
      assert.deepEqual(findings.map((w) => `${w.line}:${w.column} ${w.rule}`), []);
    });
  }

  test('stubs, tests and the harness lint without errors', () => {
    const files = [join(root, 'harness', 'ladder.h')];
    for (const d of existsSync(exercises) ? readdirSync(exercises) : []) {
      const dir = join(exercises, d);
      if (!existsSync(join(dir, '.meta'))) continue;
      for (const f of readdirSync(dir)) if (f.endsWith('.c') || f.endsWith('.h')) files.push(join(dir, f));
    }
    for (const f of files) assert.doesNotThrow(() => run(readFileSync(f, 'utf8')), f);
  });
});

after(() => {
  // Every rule has at least one positive case above.
  const missing = RULE_IDS.filter((id) => !fired.has(id));
  assert.deepEqual(missing, [], `rules without a positive test: ${missing.join(', ')}`);
});
