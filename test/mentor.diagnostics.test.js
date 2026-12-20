import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

import { parseDiagnostics } from '../src/mentor/diagnostics.js';

const here = dirname(fileURLToPath(import.meta.url));
const TCC = join(here, 'fixtures', 'tcc');
const GCC = join(here, 'fixtures', 'mentor', 'gcc');
const read = (dir, name) => readFileSync(join(dir, name), 'utf8');
const tcc = (name) => read(TCC, `${name}.txt`);
const source = (name) => read(TCC, `${name}.c`);
const one = (output, opts) => {
  const ds = parseDiagnostics(output, opts);
  assert.equal(ds.length, 1, JSON.stringify(ds, null, 2));
  return ds[0];
};
const fixtureNames = readdirSync(TCC).filter((f) => f.endsWith('.txt')).map((f) => f.slice(0, -4));

describe('TinyCC output (real messages from the guest)', () => {
  test('the fixtures are there', () => {
    assert.ok(fixtureNames.length >= 90, `only ${fixtureNames.length} fixtures`);
    assert.match(tcc('tcc_version'), /tcc version .*riscv64/);
  });

  test('every located line of every fixture becomes exactly one diagnostic, with a hint', () => {
    for (const name of fixtureNames) {
      if (name === 'tcc_version') continue;
      const out = tcc(name);
      const expected = out.split('\n').filter((l) => /^(\S+?):(\d+): (warning|error): /.test(l) || /^tcc: error: /.test(l));
      const ds = parseDiagnostics(out);
      assert.equal(ds.length, expected.length, `${name}: ${JSON.stringify(ds)}`);
      for (const d of ds) {
        assert.ok(d.severity === 'error' || d.severity === 'warning', name);
        assert.equal(typeof d.message, 'string');
        assert.ok(d.message.length > 0);
        assert.ok(d.hint, `${name}: no hint for "${d.message}"`);
        for (const key of ['id', 'title', 'explanation', 'fix']) {
          assert.equal(typeof d.hint[key], 'string', `${name}: hint.${key}`);
          assert.ok(d.hint[key].length > 0, `${name}: hint.${key} empty`);
        }
      }
    }
  });

  test('fixtures where tcc prints nothing give no diagnostics', () => {
    for (const name of ['unused', 'unknown_type2', 'div_zero']) {
      assert.equal(tcc(name), '');
      assert.deepEqual(parseDiagnostics(tcc(name)), []);
    }
  });

  test('a located warning: file, line, severity, message', () => {
    const d = one(tcc('implicit_open'));
    assert.equal(d.file, 'implicit_open.c');
    assert.equal(d.line, 4);
    assert.equal(d.column, null);
    assert.equal(d.severity, 'warning');
    assert.equal(d.message, "implicit declaration of function 'open'");
    assert.equal(d.hint.id, 'diag-implicit-declaration');
    assert.match(d.hint.title, /open/);
    assert.match(d.hint.fix, /#include <fcntl\.h>/);
  });

  test('implicit declarations name the right header for each Linux function', () => {
    const expect = {
      pipe: 'unistd.h', fork: 'unistd.h', dup2: 'unistd.h', execlp: 'unistd.h', _exit: 'unistd.h',
      close: 'unistd.h', read: 'unistd.h', write: 'unistd.h', waitpid: 'sys/wait.h',
      printf: 'stdio.h', malloc: 'stdlib.h', free: 'stdlib.h', memcpy: 'string.h', strlen: 'string.h',
      sigaction: 'signal.h', kill: 'signal.h', mmap: 'sys/mman.h', poll: 'poll.h', opendir: 'dirent.h',
      strerror: 'string.h', lseek: 'unistd.h', mkfifo: 'sys/stat.h', mkdir: 'sys/stat.h',
      socket: 'sys/socket.h', socketpair: 'sys/socket.h', pthread_create: 'pthread.h',
      pthread_join: 'pthread.h', WIFEXITED: 'sys/wait.h', WEXITSTATUS: 'sys/wait.h',
      S_ISDIR: 'sys/stat.h', exit: 'stdlib.h', signal: 'signal.h',
    };
    const seen = new Set();
    for (const name of ['implicit_many', 'implicit_misc', 'implicit_socket', 'implicit_pthread2',
      'wait_macros', 'stat_macros', 'exit_implicit', 'handler_no_include']) {
      for (const d of parseDiagnostics(tcc(name))) {
        const m = d.message.match(/^implicit declaration of function '(\w+)'$/);
        if (!m) continue;
        seen.add(m[1]);
        assert.ok(expect[m[1]], `unexpected function ${m[1]}`);
        assert.ok(d.hint.fix.includes(`#include <${expect[m[1]]}>`), `${m[1]}: ${d.hint.fix}`);
      }
    }
    assert.deepEqual([...seen].sort(), Object.keys(expect).sort());
  });

  test('implicit declaration of an unknown function suggests a typo or a missing prototype', () => {
    const d = one('x.c:3: warning: implicit declaration of function \'copy_fiel\'\n');
    assert.equal(d.hint.id, 'diag-implicit-declaration');
    assert.match(d.hint.fix, /prototype|spelling/);
  });

  test('undeclared identifiers name their header', () => {
    const cases = {
      undeclared_flags: ['O_RDONLY', 'fcntl.h'],
      undeclared_sig: ['SIGTERM', 'signal.h'],
      undeclared_errno: ['errno', 'errno.h'],
      unknown_type: ['pid_t', 'sys/types.h'],
      implicit_pthread: ['pthread_t', 'pthread.h'],
      null_undeclared: ['NULL', 'stddef.h'],
      local_size_t: ['size_t', 'stddef.h'],
    };
    for (const [name, [ident, header]] of Object.entries(cases)) {
      const d = one(tcc(name));
      assert.equal(d.severity, 'error');
      assert.equal(d.message, `'${ident}' undeclared`);
      assert.equal(d.hint.id, 'diag-undeclared-header', name);
      assert.ok(d.hint.fix.includes(`#include <${header}>`), `${name}: ${d.hint.fix}`);
    }
    // Alternatives are mentioned where they exist.
    assert.match(one(tcc('null_undeclared')).hint.fix, /stdio\.h/);
    assert.match(one(tcc('unknown_type')).hint.fix, /unistd\.h/);
  });

  test('an undeclared variable of the student is a scope or spelling problem', () => {
    const d = one(tcc('undeclared_var'));
    assert.equal(d.hint.id, 'diag-undeclared');
    assert.match(d.hint.explanation, /typo|scope/);
  });

  test('errors inside an included header record where it was included', () => {
    const d = one(tcc('hdr_err'));
    assert.equal(d.file, 'hdr_bad.h');
    assert.equal(d.line, 3);
    assert.equal(d.includedFrom, 'hdr_err.c:2');
    // Two levels: tcc prints the outermost first; includedFrom is the student's #include.
    const nested = one(tcc('hdr_nested'));
    assert.equal(nested.file, 'hdr_bad.h');
    assert.equal(nested.includedFrom, 'hdr_nested.c:1');
    const w = one(tcc('hdr_warn'));
    assert.equal(w.severity, 'warning');
    assert.equal(w.includedFrom, 'hdr_warn.c:1');
    // The next, unrelated diagnostic does not inherit the include chain.
    const ds = parseDiagnostics(tcc('hdr_err') + 'x.c:9: error: lvalue expected\n');
    assert.equal(ds[1].includedFrom, null);
  });

  test('linker errors have no location', () => {
    const d = one(tcc('link_sol_misnamed'));
    assert.equal(d.file, null);
    assert.equal(d.line, null);
    assert.equal(d.severity, 'error');
    assert.equal(d.message, "unresolved reference to 'copy_file'");
    assert.equal(d.hint.id, 'diag-undefined-symbol');
    assert.match(d.hint.fix, /copy_file/);
    assert.equal(one(tcc('no_main')).hint.id, 'diag-undefined-main');
  });

  test('a main() in the solution is explained', () => {
    const d = one(tcc('link_sol_with_main'));
    assert.equal(d.file, 'sol_with_main.c');
    assert.equal(d.hint.id, 'diag-duplicate-main');
    assert.match(d.hint.fix, /Delete `main\(\)`/);
  });

  test('a definition that does not match the header', () => {
    for (const name of ['link_sol_wrong_proto', 'link_sol_wrong_ret', 'conflicting_types']) {
      assert.equal(one(tcc(name)).hint.id, 'diag-conflicting-types', name);
    }
  });

  test('pointer/integer mix-ups', () => {
    const ds = parseDiagnostics(tcc('read_buf_int'));
    assert.deepEqual(ds.map((d) => d.hint.id), ['diag-int-to-pointer', 'diag-pointer-int-size']);
    assert.match(ds[0].hint.explanation, /&c/);
    assert.equal(parseDiagnostics(tcc('ptr_to_int'))[0].hint.id, 'diag-pointer-to-int');
    assert.equal(one(tcc('cmp_ptr_int')).hint.id, 'diag-compare-pointer-int');
    assert.equal(parseDiagnostics(tcc('incompatible_ptr'))[0].hint.id, 'diag-incompatible-pointer');
    assert.match(one(tcc('wrong_handler')).hint.explanation, /sa_handler/);
    assert.match(one(tcc('thread_fn_type')).hint.explanation, /pthread_create/);
  });

  test('a selection of other messages', () => {
    const ids = {
      missing_return: 'diag-missing-return',
      missing_semicolon: 'diag-expected-token',
      missing_paren: 'diag-expected-token',
      missing_brace: 'diag-unexpected-eof',
      comment_unterminated: 'diag-unexpected-eof',
      too_few_args: 'diag-too-few-arguments',
      too_many_args: 'diag-too-many-arguments',
      field_missing: 'diag-no-such-field',
      arrow_on_struct: 'diag-pointer-expected',
      dot_on_ptr: 'diag-struct-expected',
      struct_by_value: 'diag-cannot-convert',
      include_missing: 'diag-include-not-found',
      include_local_missing: 'diag-include-not-found',
      label_missing: 'diag-missing-label',
      lvalue: 'diag-lvalue',
      array_assign: 'diag-lvalue',
      qualifiers: 'diag-discards-const',
      const_assign: 'diag-read-only',
      redefinition: 'diag-redeclaration',
      redef_func: 'diag-redefinition',
      incomplete_ptr_deref: 'diag-incomplete-struct',
      string_unterminated: 'diag-unterminated-string',
      error_directive: 'diag-error-directive',
      identifier_expected: 'diag-invalid-number',
      void_var: 'diag-void-object',
      func_in_func: 'diag-nested-function',
    };
    for (const [name, id] of Object.entries(ids)) {
      assert.equal(parseDiagnostics(tcc(name))[0].hint.id, id, name);
    }
    assert.match(one(tcc('missing_semicolon')).hint.explanation, /'?return'?|`return`/);
    assert.match(one(tcc('struct_by_value')).hint.explanation, /address/);
  });

  test('source text sharpens the incomplete-struct hint', () => {
    for (const [name, header] of [['struct_stat', 'sys/stat.h'], ['struct_sigaction', 'signal.h'], ['sockaddr', 'netinet/in.h']]) {
      const plain = one(tcc(name));
      assert.equal(plain.hint.id, 'diag-incomplete-struct');
      assert.match(plain.hint.explanation, /sys\/stat\.h/); // the generic hint lists the usual ones
      const sharp = one(tcc(name), { sources: { [`${name}.c`]: source(name) } });
      assert.equal(sharp.hint.id, 'diag-incomplete-struct');
      assert.ok(sharp.hint.fix.includes(`#include <${header}>`), `${name}: ${sharp.hint.fix}`);
    }
  });

  test('source text spots a Linux type whose header is missing', () => {
    const d = one(tcc('sig_atomic'), { sources: { 'sig_atomic.c': source('sig_atomic') } });
    assert.equal(d.hint.id, 'diag-unknown-type');
    assert.match(d.hint.fix, /#include <signal\.h>/);
    const ds = parseDiagnostics(tcc('toplevel_ssize'), { sources: { 'toplevel_ssize.c': source('toplevel_ssize') } });
    assert.equal(ds[1].hint.id, 'diag-unknown-type');
    assert.match(ds[1].hint.fix, /sys\/types\.h/);
    // Without the source, a generic but still helpful hint.
    assert.match(one(tcc('sig_atomic')).hint.explanation, /pid_t|header/);
  });

  test('the includes in the source sharpen missing-declaration hints', () => {
    const out = "p.c: In function 'make_pipe':\n" +
      "p.c:5:12: error: implicit declaration of function 'pipe2'; did you mean 'pipe'? [-Wimplicit-function-declaration]\n" +
      '    5 |     return pipe2(fds, O_CLOEXEC);\n';
    const src = '#include <fcntl.h>\n#include <unistd.h>\n\nint make_pipe(int fds[2]) {\n    return pipe2(fds, O_CLOEXEC);\n}\n';
    const d = one(out, { sources: { 'p.c': src } });
    assert.match(d.hint.title, /_GNU_SOURCE/);
    assert.doesNotMatch(d.hint.explanation, /does not include/);
    assert.match(one(out, { sources: { 'p.c': '#include <unistd.h>\n#define _GNU_SOURCE\n' + src } }).hint.explanation, /only after/);
    assert.match(one(out, { sources: { 'p.c': src.replace('#include <unistd.h>\n', '') } }).hint.explanation, /does not include/);
    assert.match(one(out).hint.fix, /#include <unistd\.h>/);
  });

  test('sources are matched by file name, and a missing line is harmless', () => {
    const out = 'dir/struct_stat.c:2: error: initialization of incomplete type\n';
    assert.match(one(out, { sources: { 'struct_stat.c': source('struct_stat') } }).hint.fix, /sys\/stat\.h/);
    assert.equal(one('x.c:99: error: initialization of incomplete type\n', { sources: { 'x.c': 'int a;\n' } }).hint.id,
      'diag-incomplete-struct');
  });
});

describe('a whole job from the website', () => {
  test('compile error: runner markers are skipped', () => {
    const ds = parseDiagnostics(tcc('job_compile_error'));
    assert.deepEqual(ds.map((d) => [d.file, d.line, d.severity, d.hint.id]), [
      ['copy_file.c', 8, 'warning', 'diag-implicit-declaration'],
      ['copy_file.c', 8, 'error', 'diag-undeclared-header'],
    ]);
  });

  test('test output (@@LADDER records) is not mistaken for diagnostics', () => {
    const ds = parseDiagnostics(tcc('job_warnings_and_tests'));
    assert.equal(ds.length, 1);
    assert.equal(ds[0].message, "implicit declaration of function 'open'");
  });
});

describe('gcc and clang output (local runs)', () => {
  test('gcc: column, flag, curly quotes, notes, source and caret lines', () => {
    const ds = parseDiagnostics(read(GCC, 'implicit_many.txt'));
    const first = ds[0];
    assert.equal(first.file, 'implicit_many.c');
    assert.equal(first.line, 5);
    assert.equal(first.column, 5);
    assert.equal(first.severity, 'error');
    assert.equal(first.message, "implicit declaration of function 'pipe'");
    assert.equal(first.flag, '-Wimplicit-function-declaration');
    assert.match(first.hint.fix, /unistd\.h/);
    // No source excerpts, carets or fix-it lines became diagnostics.
    for (const d of ds) {
      assert.ok(d.file === 'implicit_many.c', JSON.stringify(d));
      assert.ok(d.hint, d.message);
    }
    const printf = ds.find((d) => d.message === "implicit declaration of function 'printf'");
    assert.ok(printf.notes.some((n) => /<stdio\.h>/.test(n)), JSON.stringify(printf.notes));
    const builtin = ds.find((d) => /incompatible implicit declaration of built-in function 'malloc'/.test(d.message));
    assert.match(builtin.hint.fix, /stdlib\.h/);
  });

  test('gcc in the C locale (ASCII quotes)', () => {
    const d = one(read(GCC, 'implicit_open_ascii.txt'));
    assert.equal(d.message, "implicit declaration of function 'open'");
    assert.match(d.hint.fix, /fcntl\.h/);
  });

  test('gcc: undeclared names, with the extra "(first use in this function)"', () => {
    const ds = parseDiagnostics(read(GCC, 'undeclared_flags.txt'));
    assert.deepEqual(ds.map((d) => d.message.split(' ')[0]), ["'O_RDONLY'", "'errno'", "'EINTR'"]);
    assert.deepEqual(ds.map((d) => d.hint.id), Array(3).fill('diag-undeclared-header'));
    assert.match(ds[2].hint.fix, /errno\.h/);
  });

  test('gcc: storage size unknown names the struct', () => {
    const ds = parseDiagnostics(read(GCC, 'struct_stat.txt'), { sources: { 'struct_stat.c': source('struct_stat') } });
    assert.equal(ds[0].hint.id, 'diag-incomplete-struct');
    assert.match(ds[0].hint.fix, /sys\/stat\.h/);
    assert.equal(ds[2].hint.id, 'diag-unused-variable');
  });

  test('gcc: assorted warnings', () => {
    const ids = (name) => parseDiagnostics(read(GCC, name)).map((d) => d.hint && d.hint.id);
    assert.deepEqual(ids('incompatible_ptr.txt'), ['diag-incompatible-pointer', 'diag-incompatible-pointer']);
    assert.deepEqual(ids('int_to_ptr.txt'), ['diag-int-to-pointer', 'diag-int-to-pointer']);
    assert.deepEqual(ids('missing_return.txt'), ['diag-missing-return']);
    assert.deepEqual(ids('unused.txt'), ['diag-unused-variable', 'diag-unused-variable']);
    assert.deepEqual(ids('qualifiers.txt'), ['diag-discards-const']);
    assert.deepEqual(ids('too_few_args.txt'), ['diag-too-few-arguments']);
    assert.deepEqual(ids('missing_semicolon.txt'), ['diag-expected-token', 'diag-unused-variable', 'diag-missing-return']);
    assert.equal(parseDiagnostics(read(GCC, 'missing_semicolon.txt'))[0].hint.title, 'Expected a semicolon');
  });

  test('gcc: header errors and the include chain', () => {
    const ds = parseDiagnostics(read(GCC, 'hdr_err.txt'));
    const inHeader = ds.find((d) => d.file === 'hdr_bad.h');
    assert.equal(inHeader.includedFrom, 'hdr_err.c:2');
    assert.equal(ds.find((d) => /at end of input/.test(d.message)).hint.id, 'diag-unexpected-eof');
  });

  test('ld: undefined reference, collect2 summary skipped', () => {
    const d = one(read(GCC, 'link_misnamed.txt'));
    assert.equal(d.file, 'test_copy_file.c');
    assert.equal(d.line, null);
    assert.equal(d.message, "undefined reference to 'copy_file'");
    assert.equal(d.hint.id, 'diag-undefined-symbol');
  });

  test('a gcc multi-level include chain (outermost wins)', () => {
    const out = 'In file included from a.h:1,\n                 from b.h:2,\n                 from main.c:3:\n' +
      'a.h:5:1: error: unknown type name \'pid_t\'\n';
    const d = one(out);
    assert.equal(d.includedFrom, 'main.c:3');
    assert.equal(d.hint.id, 'diag-undeclared-header');
  });

  // clang is not installed here; these lines follow clang's documented wording.
  test('clang wording (hand-written samples)', () => {
    const out = [
      "copy.c:4:14: error: call to undeclared function 'open'; ISO C99 and later do not support implicit function declarations [-Wimplicit-function-declaration]",
      '    4 |     int in = open(src, O_RDONLY);',
      '      |              ^',
      "copy.c:4:24: error: use of undeclared identifier 'O_RDONLY'",
      "copy.c:9:5: warning: implicit declaration of function 'waitpid' is invalid in C99 [-Wimplicit-function-declaration]",
      "copy.c:12:15: warning: incompatible integer to pointer conversion initializing 'char *' with an expression of type 'int' [-Wint-conversion]",
      "copy.c:20:1: warning: non-void function does not return a value in all control paths [-Wreturn-type]",
      "copy.c:22:9: error: variable has incomplete type 'struct stat'",
      "copy.c:30:5: warning: incompatible pointer types passing 'long *' to parameter of type 'int *' [-Wincompatible-pointer-types]",
      '2 warnings and 2 errors generated.',
      '/usr/bin/ld: /tmp/test-1a2b3c.o: in function `main\':',
      "test.c:(.text+0x1d): undefined reference to `copy_file'",
      'clang: error: linker command failed with exit code 1 (use -v to see invocation)',
    ].join('\n');
    const ds = parseDiagnostics(out);
    assert.deepEqual(ds.map((d) => d.hint && d.hint.id), [
      'diag-implicit-declaration', 'diag-undeclared-header', 'diag-implicit-declaration',
      'diag-int-to-pointer', 'diag-missing-return', 'diag-incomplete-struct',
      'diag-incompatible-pointer', 'diag-undefined-symbol',
    ]);
    assert.match(ds[0].hint.fix, /fcntl\.h/);
    assert.match(ds[2].hint.fix, /sys\/wait\.h/);
    assert.match(ds[5].hint.fix, /sys\/stat\.h/);
  });
});

describe('robustness', () => {
  test('empty and odd input', () => {
    assert.deepEqual(parseDiagnostics(''), []);
    assert.deepEqual(parseDiagnostics(undefined), []);
    assert.deepEqual(parseDiagnostics(null), []);
    assert.deepEqual(parseDiagnostics(42), []);
    assert.deepEqual(parseDiagnostics('hello world\nnothing to see\n'), []);
    assert.deepEqual(parseDiagnostics('@@COMPILE\n@@COMPILED 0\n'), []);
  });

  test('CRLF line endings (the console is a tty)', () => {
    const d = one("copy_file.c:8: warning: implicit declaration of function 'open'\r\n");
    assert.equal(d.message, "implicit declaration of function 'open'");
  });

  test('duplicates are reported once', () => {
    const line = "x.c:3: warning: implicit declaration of function 'read'\n";
    assert.equal(parseDiagnostics(line + line).length, 1);
  });

  test('an unknown message still parses, with a null hint', () => {
    const d = one('x.c:3: error: something tcc has never said\n');
    assert.equal(d.hint, null);
    assert.equal(d.severity, 'error');
  });

  test('every fixture parses without throwing (tcc and gcc)', () => {
    for (const dir of [TCC, GCC]) {
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir).filter((x) => x.endsWith('.txt'))) {
        assert.doesNotThrow(() => parseDiagnostics(read(dir, f)), f);
      }
    }
  });
});
