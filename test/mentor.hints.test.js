import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

import {
  explainErrno, explainSignal, explainWarning, explainTimeout, explainDiagnostic,
  ERRNO_NAMES, SIGNAL_NAMES,
} from '../src/mentor/hints.js';
import { headerForFunction, headerForIdentifier, headerForStruct, needsGnuSource } from '../src/mentor/headers.js';

const here = dirname(fileURLToPath(import.meta.url));
const ladderH = readFileSync(join(here, '..', 'harness', 'ladder.h'), 'utf8');

function isHint(h, label = '') {
  assert.ok(h && typeof h === 'object', `${label}: not an object`);
  assert.deepEqual(Object.keys(h).sort(), ['explanation', 'fix', 'id', 'title'], label);
  for (const key of ['id', 'title', 'explanation', 'fix']) {
    assert.equal(typeof h[key], 'string', `${label}: ${key}`);
    assert.ok(h[key].trim().length > 0, `${label}: empty ${key}`);
  }
  // Plain ASCII text, American spelling, balanced code marks.
  for (const key of ['title', 'explanation', 'fix']) {
    assert.match(h[key], /^[\x20-\x7e]*$/, `${label}: non-ASCII in ${key}`);
    assert.doesNotMatch(h[key], /\b(behaviour|colour|initialis|recognis|favour|licence|catalogue|cancelled)\w*/i, `${label}: British spelling`);
    assert.equal((h[key].match(/`/g) || []).length % 2, 0, `${label}: unbalanced backticks in ${key}: ${h[key]}`);
  }
  return h;
}

describe('explainErrno', () => {
  // Every errno a beginner meets in these units (the task list), plus every
  // name the harness can print.
  const REQUIRED = `ENOENT EACCES EEXIST ENOTDIR EISDIR EBADF EINTR EAGAIN EWOULDBLOCK EPIPE EINVAL
    EFAULT EMFILE ENFILE ENOSPC EROFS ECHILD ESRCH EPERM ENOTEMPTY ELOOP ENAMETOOLONG EXDEV ESPIPE
    ENOMEM ECONNREFUSED EADDRINUSE ENOTCONN ECONNRESET ETIMEDOUT E2BIG ENOEXEC ETXTBSY EDEADLK
    ENOTSOCK EDESTADDRREQ EMSGSIZE`.split(/\s+/);
  const fromHarness = [...ladderH.matchAll(/return "(E[A-Z0-9]+)"/g)].map((m) => m[1]);

  test('the harness prints errno names', () => {
    assert.ok(fromHarness.length >= 30);
  });

  test('every required and every harness errno has its own explanation', () => {
    for (const name of new Set([...REQUIRED, ...fromHarness])) {
      const h = isHint(explainErrno(name), name);
      assert.notEqual(h.id, 'errno-unknown', name);
      assert.ok(h.title.includes(name === 'EWOULDBLOCK' ? 'EAGAIN' : name), `${name}: ${h.title}`);
      assert.ok(ERRNO_NAMES.includes(name), `${name} missing from ERRNO_NAMES`);
    }
  });

  test('ids and titles carry the name and the Linux number', () => {
    const h = explainErrno('ENOENT');
    assert.equal(h.id, 'errno-ENOENT');
    assert.match(h.title, /^ENOENT \(2\): No such file or directory$/);
    assert.match(h.fix, /O_CREAT/);
    assert.equal(explainErrno('EPIPE').title.startsWith('EPIPE (32)'), true);
  });

  test('numbers, lower case, aliases', () => {
    assert.equal(explainErrno(2).id, 'errno-ENOENT');
    assert.equal(explainErrno('13').id, 'errno-EACCES');
    assert.equal(explainErrno('enoent').id, 'errno-ENOENT');
    assert.equal(explainErrno(' EINTR ').id, 'errno-EINTR');
    assert.equal(explainErrno('EWOULDBLOCK').id, 'errno-EAGAIN');
    assert.equal(explainErrno('ENOTSUP').id, 'errno-EOPNOTSUPP');
    assert.equal(explainErrno(111).id, 'errno-ECONNREFUSED');
  });

  test('explanations talk about the exercises', () => {
    assert.match(explainErrno('EINTR').fix, /SA_RESTART|retry|Retry/);
    assert.match(explainErrno('EBADF').explanation, /closed/);
    assert.match(explainErrno('ECHILD').explanation, /waitpid|wait/);
    assert.match(explainErrno('EADDRINUSE').fix, /SO_REUSEADDR/);
    assert.match(explainErrno('EFAULT').explanation, /NULL|pointer/);
  });

  test('explanations match what Linux really reports', () => {
    // unlink() of a directory is EISDIR on Linux, not EPERM.
    assert.doesNotMatch(explainErrno('EPERM').explanation + explainErrno('EPERM').fix, /unlink|rmdir/);
    assert.match(explainErrno('EISDIR').explanation, /unlink/);
    // accept() on a stream socketpair is EINVAL; only datagram sockets give EOPNOTSUPP.
    assert.doesNotMatch(explainErrno('EOPNOTSUPP').explanation, /accept\(\)` on a socketpair/);
    assert.match(explainErrno('EOPNOTSUPP').explanation, /SOCK_DGRAM/);
    assert.match(explainErrno('EINVAL').explanation, /not listening/);
    // Writing after shutdown(SHUT_WR) gives EPIPE.
    assert.match(explainErrno('EPIPE').explanation, /SHUT_WR/);
    assert.match(explainErrno('ESHUTDOWN').explanation, /EPIPE/);
    // rmdir() of another process's working directory succeeds on Linux.
    assert.doesNotMatch(explainErrno('EBUSY').explanation, /current directory/);
    assert.match(explainErrno('EBUSY').explanation, /mount point/);
  });

  test('unknown names and odd input get the generic fallback', () => {
    for (const x of ['EFOOBAR', 'E9999', 9999, '', undefined, null, '0']) {
      const h = isHint(explainErrno(x), String(x));
      assert.equal(h.id, 'errno-unknown');
      assert.match(h.fix, /strerror|man/);
    }
    assert.match(explainErrno('EFOOBAR').explanation, /EFOOBAR/);
  });
});

describe('explainSignal', () => {
  const fromHarness = [...ladderH.matchAll(/return "(SIG[A-Z0-9]+)"/g)].map((m) => m[1]);

  test('every signal the harness can report, and every standard one, has its own explanation', () => {
    assert.ok(fromHarness.length >= 15);
    for (const name of new Set([...fromHarness, ...SIGNAL_NAMES])) {
      const h = isHint(explainSignal(name), name);
      assert.equal(h.id, `signal-${name}`);
      assert.ok(h.title.includes(name), h.title);
    }
  });

  test('the ones tests die from are specific', () => {
    assert.match(explainSignal('SIGSEGV').explanation, /NULL/);
    assert.match(explainSignal('SIGPIPE').explanation, /read end|reader/);
    assert.match(explainSignal('SIGPIPE').fix, /SIG_IGN/);
    assert.match(explainSignal('SIGABRT').explanation, /free\(\)|assert/);
    assert.match(explainSignal('SIGBUS').explanation, /mmap/);
    assert.match(explainSignal('SIGFPE').explanation, /division|zero/);
    assert.match(explainSignal('SIGKILL').explanation, /time|timeout|runs out/);
    assert.match(explainSignal('SIGALRM').fix, /sigaction/);
    assert.match(explainSignal('SIGXFSZ').explanation, /limit/);
  });

  test('numbers (Linux numbering) and short names', () => {
    assert.equal(explainSignal(11).id, 'signal-SIGSEGV');
    assert.equal(explainSignal('13').id, 'signal-SIGPIPE');
    assert.equal(explainSignal('SEGV').id, 'signal-SIGSEGV');
    assert.equal(explainSignal('sigterm').id, 'signal-SIGTERM');
    assert.equal(explainSignal('SIGIOT').id, 'signal-SIGABRT');
    assert.match(explainSignal(9).title, /SIGKILL \(9\)/);
  });

  test('titles say what the signal did, and texts fit the RISC-V guest', () => {
    assert.match(explainSignal('SIGSEGV').title, /^Killed by SIGSEGV/);
    assert.match(explainSignal('SIGCHLD').title, /^Received SIGCHLD/);
    assert.match(explainSignal('SIGCONT').title, /^Received SIGCONT/);
    assert.match(explainSignal('SIGSTOP').title, /^Stopped by SIGSTOP/);
    assert.match(explainSignal('SIGTSTP').title, /^Stopped by SIGTSTP/);
    // A function that falls off its end does not trap in C.
    assert.doesNotMatch(explainSignal('SIGILL').explanation, /without a value/);
    assert.match(explainSignal('SIGILL').explanation, /x86/);
    assert.match(explainSignal('SIGTRAP').explanation, /ebreak/);
    assert.match(explainSignal('SIGFPE').explanation, /RISC-V/);
    assert.match(explainSignal('SIGBUS').explanation, /RISC-V/);
  });

  test('unknown signals get the generic fallback', () => {
    for (const x of ['SIG?', 'SIGRTMIN+3', 40, '', undefined]) {
      const h = isHint(explainSignal(x), String(x));
      assert.equal(h.id, 'signal-unknown');
    }
  });
});

describe('explainWarning', () => {
  test('fd-leak, with what the descriptor points to', () => {
    const file = isHint(explainWarning('fd-leak', '4 -> /work/job/tmp/ladder-PkjIpG/out.txt'), 'file');
    assert.equal(file.id, 'warning-fd-leak');
    assert.match(file.title, /4/);
    assert.match(file.explanation, /out\.txt/);
    assert.match(file.fix, /close\(\)/);
    // The harness sees a path: it may be a FILE or a DIR, so name every close call.
    assert.match(file.explanation, /a file or directory/);
    assert.match(file.fix, /fclose\(\)/);
    assert.match(file.fix, /closedir\(\)/);
    const marked = isHint(explainWarning('fd-leak', '3 -> /work/job/tmp/ladder-lRxwUS/dir/'), 'marked dir');
    assert.match(marked.explanation, /a directory/);
    assert.match(marked.fix, /^Call `closedir\(\)`/);
    const pipe = isHint(explainWarning('fd-leak', '5 -> pipe:[1234]'), 'pipe');
    assert.match(pipe.explanation, /pipe end/);
    assert.match(pipe.fix, /pipe\(\)/);
    const sock = isHint(explainWarning('fd-leak', '6 -> socket:[99]'), 'socket');
    assert.match(sock.fix, /accept\(\)/);
    const dir = isHint(explainWarning('fd-leak', '7 -> /proc/self/fd'), 'dir');
    assert.match(dir.fix, /closedir/);
    isHint(explainWarning('fd-leak'), 'no detail');
    isHint(explainWarning('fd-leak', 'garbage'), 'odd detail');
  });

  test('zombie and child-running', () => {
    const z = isHint(explainWarning('zombie', '1234'), 'zombie');
    assert.equal(z.id, 'warning-zombie');
    assert.match(z.title, /1234/);
    assert.match(z.fix, /waitpid/);
    const c = isHint(explainWarning('child-running', '(one or more)'), 'child-running');
    assert.equal(c.id, 'warning-child-running');
    assert.match(c.fix, /_exit\(\)/);
    isHint(explainWarning('zombie'), 'zombie without pid');
  });

  test('unknown kinds still produce a hint', () => {
    const h = isHint(explainWarning('mystery', 'x'), 'mystery');
    assert.equal(h.id, 'warning-mystery');
    isHint(explainWarning(undefined), 'undefined');
  });
});

describe('explainTimeout', () => {
  test('names the usual causes', () => {
    const h = isHint(explainTimeout(5), 'timeout');
    assert.equal(h.id, 'timeout');
    assert.match(h.title, /5 seconds/);
    assert.match(h.explanation, /write end/);
    assert.match(h.explanation, /waitpid/);
    assert.match(explainTimeout(1).title, /1 second$/);
    assert.doesNotMatch(isHint(explainTimeout(), 'no seconds').title, /undefined|NaN/);
    assert.doesNotMatch(explainTimeout('abc').title, /NaN/);
  });
});

describe('explainDiagnostic', () => {
  test('returns null for messages it cannot improve on', () => {
    assert.equal(explainDiagnostic('some brand new message'), null);
    assert.equal(explainDiagnostic(''), null);
    assert.equal(explainDiagnostic(undefined), null);
  });

  test('every hint it gives is well-formed', () => {
    const messages = [
      "implicit declaration of function 'open'", "implicit declaration of function 'my_helper'",
      "'O_RDONLY' undeclared", "'counter' undeclared", 'initialization of incomplete type',
      "dereferencing incomplete type 'stat'", 'field not found: size',
      'assignment makes pointer from integer without a cast', 'assignment makes integer from pointer without a cast',
      'cast between pointer and integer of different size', 'assignment from incompatible pointer type',
      'assignment discards qualifiers from pointer target type', "function might return no value: 'f'",
      'void function returns a value', "'return' with no value", "unused variable 'x'", "unused parameter 'sig'",
      "include file 'x.h' not found", "unresolved reference to 'copy_file'", "unresolved reference to 'main'",
      "unresolved reference to 'pthread_create'", "'main' defined twice", "redefinition of 'f'",
      "incompatible types for redefinition of 'copy_file'", "redeclaration of 'y'", 'too few arguments to function',
      'too many arguments to function', "';' expected (got 'return')", "')' expected (got '{')",
      "expression expected before '<eof>'", 'declaration expected', 'lvalue expected', 'pointer expected',
      'struct or union expected', "cannot convert 'struct stat' to 'struct stat *'",
      'pointer/integer mismatch in comparison', 'assignment of read-only location', 'cannot break', 'cannot continue',
      "label 'out' used but not defined", 'cannot use local functions', 'duplicate case value',
      'constant expression expected', 'missing terminating " character', 'invalid operand types for binary operation',
      'function pointer expected', 'declaration of void object', 'type defaults to int', 'invalid array size',
      '#error "x"', 'invalid number', "format '%d' expects argument of type 'int'",
      'comparison of integer expressions of different signedness', 'suggest parentheses around assignment used as truth value',
      "'fd' may be used uninitialized", "ignoring return value of 'write'", "'helper' defined but not used",
    ];
    const ids = new Set();
    for (const msg of messages) {
      const h = explainDiagnostic(msg);
      isHint(h, msg);
      ids.add(h.id);
    }
    assert.ok(ids.size >= 45, `only ${ids.size} distinct hints`);
  });

  test('context from the source line', () => {
    assert.match(explainDiagnostic('initialization of incomplete type', { structTag: 'sigaction' }).fix, /signal\.h/);
    assert.match(explainDiagnostic("';' expected (got 'pid')", { unknownType: 'pid_t' }).fix, /sys\/types\.h/);
    assert.equal(explainDiagnostic("';' expected (got 'x')", null).id, 'diag-expected-token');
  });

  test('include-not-found tells the exercise header from system headers', () => {
    for (const file of ['signal_counter.h', 'signal_countr.h', 'string_utils.h', 'copy_flie.h', 'time_helpers.h']) {
      assert.match(explainDiagnostic(`include file '${file}' not found`).explanation, /exercise's own header/, file);
    }
    for (const file of ['signal.h', 'string.h', 'stdlib.h', 'pthread.h', 'sys/wait.h', 'unistd.h']) {
      assert.match(explainDiagnostic(`include file '${file}' not found`).explanation, /angle brackets/, file);
    }
  });

  test('a header that is included but needs a feature-test macro', () => {
    const why = (name, ctx) => explainDiagnostic(`implicit declaration of function '${name}'`, ctx);
    const gnu = why('pipe2', { includes: ['fcntl.h', 'unistd.h'] });
    assert.match(gnu.title, /_GNU_SOURCE/);
    assert.match(gnu.explanation, /which this file includes/);
    assert.doesNotMatch(gnu.explanation, /does not include/);
    assert.match(gnu.fix, /#define _GNU_SOURCE/);
    assert.match(why('memrchr', { includes: ['string.h'], gnuSource: 'late' }).explanation, /only after an `#include`/);
    // Defined early, still missing: no point in repeating the same advice.
    assert.doesNotMatch(why('memrchr', { includes: ['string.h'], gnuSource: 'early' }).title, /needs _GNU_SOURCE/);
    // Without the include, or without the source: the missing-include hint as before.
    assert.match(why('pipe2', { includes: ['fcntl.h'] }).explanation, /does not include/);
    assert.match(why('pipe2').fix, /#include <unistd\.h>/);
    assert.match(explainDiagnostic("'O_PATH' undeclared", { includes: ['fcntl.h'] }).fix, /_GNU_SOURCE/);
    assert.match(explainDiagnostic("'sighandler_t' undeclared", { includes: ['signal.h'] }).title, /_GNU_SOURCE/);
    assert.match(explainDiagnostic("'O_PATH' undeclared").fix, /#include <fcntl\.h>/);
    for (const h of [gnu, why('pipe2', { includes: ['unistd.h'], gnuSource: 'late' }), why('fork', { includes: ['unistd.h'] })]) isHint(h, h.title);
  });

  test('names no header provides', () => {
    const gets = isHint(explainDiagnostic("implicit declaration of function 'gets'"), 'gets');
    assert.match(gets.fix, /fgets/);
    const openMax = isHint(explainDiagnostic("'OPEN_MAX' undeclared", { includes: ['limits.h'] }), 'OPEN_MAX');
    assert.match(openMax.fix, /sysconf\(_SC_OPEN_MAX\)/);
    assert.doesNotMatch(openMax.fix, /#include <limits\.h>/);
  });

  test('gcc decorations are ignored', () => {
    assert.equal(explainDiagnostic('implicit declaration of function \u2018fork\u2019 [-Wimplicit-function-declaration]').id,
      'diag-implicit-declaration');
    assert.match(explainDiagnostic('implicit declaration of function \u2018fork\u2019').fix, /unistd\.h/);
  });
});

describe('header tables', () => {
  test('functions, identifiers and structs', () => {
    assert.equal(headerForFunction('open'), 'fcntl.h');
    assert.equal(headerForFunction('pthread_whatever'), 'pthread.h');
    assert.equal(headerForFunction('not_a_function'), null);
    assert.equal(headerForFunction('toString'), null); // not inherited from Object.prototype
    assert.equal(headerForIdentifier('O_NONBLOCK'), 'fcntl.h');
    assert.equal(headerForIdentifier('O_SOMETHINGNEW'), 'fcntl.h');
    assert.equal(headerForIdentifier('EINTR'), 'errno.h');
    assert.equal(headerForIdentifier('SIGRTMIN'), 'signal.h');
    assert.equal(headerForIdentifier('SA_RESTART'), 'signal.h');
    assert.equal(headerForIdentifier('WNOHANG'), 'sys/wait.h');
    assert.equal(headerForIdentifier('MAP_FAILED'), 'sys/mman.h');
    assert.equal(headerForIdentifier('INADDR_LOOPBACK'), 'netinet/in.h');
    assert.equal(headerForIdentifier('STDOUT_FILENO'), 'unistd.h');
    assert.equal(headerForIdentifier('ERROR'), null); // a student's own constant
    assert.equal(headerForIdentifier('constructor'), null);
    assert.equal(headerForStruct('stat'), 'sys/stat.h');
    assert.equal(headerForStruct('sockaddr_un'), 'sys/un.h');
    assert.equal(headerForStruct('my_struct'), null);
    assert.equal(headerForIdentifier('OPEN_MAX'), null); // Linux does not define it
    assert.equal(needsGnuSource('pipe2'), true);
    assert.equal(needsGnuSource('pipe'), false);
  });
});
