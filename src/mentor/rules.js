// Texts for the lint rules in lint.js.
//
// Each rule has a severity ('warning': almost certainly a bug; 'info': worth
// knowing, but correct code may do it on purpose), a title, and explanation
// and fix texts. Texts may be functions of a context object carrying names
// taken from the student's code. Code is marked with backticks.

const q = (s) => '`' + s + '`';

export const RULES = {
  'exit-in-child': {
    severity: 'warning',
    title: 'Use _exit(), not exit(), in a forked child',
    explanation: ({ name = 'exit' } = {}) =>
      `This code runs in the child created by \`fork()\`, and it ends with ${q(name + '()')}. ` +
      'The child is a copy of the parent, including the unwritten data in `stdout`\'s buffer and the `atexit` handlers. ' +
      '`exit()` flushes those buffers and runs the handlers, so text the parent printed before the fork can come out twice, and the test harness\'s own cleanup runs in the child.',
    fix: 'End the child with `_exit(status)` from `<unistd.h>`. It ends the process immediately without touching stdio buffers.',
  },
  'exec-without-exit': {
    severity: 'warning',
    title: 'No _exit() after exec in the child',
    explanation: ({ name = 'execvp' } = {}) =>
      `${q(name + '()')} only returns when it fails (for example the program doesn't exist). ` +
      'After that, nothing in this child branch ends the process, so the child goes on running the parent\'s code: it returns into the caller, ' +
      'runs the rest of the test, and you end up with two copies of the program doing the parent\'s work.',
    fix: 'Right after the exec call, end the child: `_exit(127);` (127 is what shells use for "command not found"). There\'s no need to check the return value: reaching that line means exec failed.',
  },
  'unchecked-result': {
    severity: 'warning',
    title: 'System call result ignored',
    explanation: ({ name = 'open' } = {}) => {
      const what = {
        read: '`read()` returns how many bytes it actually read: fewer than you asked for, 0 at end of file, or -1 on error. Ignoring it, you can\'t know how much of the buffer holds data.',
        recv: '`recv()` returns how many bytes arrived: possibly fewer than asked for, 0 when the peer closed, or -1 on error.',
        pread: '`pread()` returns how many bytes it actually read, 0 at end of file, or -1.',
        fork: '`fork()` returns twice: 0 in the child and the child\'s pid in the parent (or -1 on failure). Ignoring it, parent and child run exactly the same code from here on, and nobody can wait for the child.',
        pipe: '`pipe()` returns -1 when it fails (for example too many open files), leaving the descriptor array uninitialized; reading or writing those garbage numbers then fails in confusing ways.',
        malloc: 'Allocation can fail and return NULL; without keeping the pointer you also can\'t free the memory.',
        pthread_create: '`pthread_create()` returns 0 or an error number. If it fails, no thread runs, and joining the uninitialized `pthread_t` is undefined.',
        mmap: '`mmap()` returns the address of the new mapping, or `MAP_FAILED` (not NULL) when it fails. Ignoring it, a failed mapping goes unnoticed until the first access to the memory crashes.',
      }[name];
      return (what || `${q(name + '()')} reports failure through its return value (-1, or NULL for pointers), and for calls that create a descriptor or object the return value is the only way to get it. ` +
        'Ignoring it means the error goes unnoticed and later calls fail in confusing ways.');
    },
    fix: ({ name = 'open' } = {}) => {
      if (name === 'fork') return 'Store the result: `pid_t pid = fork();` then handle `-1` (failure), `0` (the child) and the parent case.';
      if (name === 'mmap') return 'Store the result and check it against `MAP_FAILED`: `void *p = mmap(...); if (p == MAP_FAILED) { /* clean up, return -1 */ }`.';
      const test = name === 'pthread_create' ? 'pthread_create(...) != 0'
        : `${name}(...) == ${/^(malloc|calloc|realloc|strdup|opendir|fdopendir|fopen|fdopen)$/.test(name) ? 'NULL' : '-1'}`;
      return `Store the result and check it, for example \`if (${test}) { /* clean up, return -1 */ }\`.`;
    },
  },
  'write-result-ignored': {
    severity: 'info',
    title: 'write() result ignored',
    explanation: ({ name = 'write' } = {}) =>
      `${q(name + '()')} may write fewer bytes than asked for (a partial write: pipes, sockets and signals make this happen) or fail with -1. ` +
      'Ignoring the result, a short or failed write silently loses data.',
    fix: 'Check the result, and loop until every byte is written: advance the buffer pointer by the returned count and retry after `EINTR`.',
  },
  'partial-write-ignored': {
    severity: 'info',
    title: 'A partial write is treated as success',
    explanation: ({ name = 'write' } = {}) =>
      `${q(name + '()')} returns how many bytes it wrote, but this code only checks the result for -1. ` +
      'A write can transfer fewer bytes than asked for (a partial write: a full pipe or socket buffer, a signal, a full disk), and then the rest of the data is silently lost.',
    fix: 'Compare the result with the count you passed, or write in a loop that advances the buffer by the returned count until every byte is written (retrying after `EINTR`).',
  },
  'single-read': {
    severity: 'info',
    title: 'A single read() may return less than you expect',
    explanation: ({ name = 'read' } = {}) =>
      `This ${q(name + '()')} isn't in a loop. A read returns whatever is available, up to the count you pass: on a pipe or socket it can return part of a message ` +
      'and the rest arrives in later reads; on a file larger than the buffer it returns only the beginning.',
    fix: 'If you need all the data (or a whole message), call it in a loop until it returns 0 (end of file) or you have enough bytes, handling -1 and `EINTR`.',
  },
  'unsafe-call-in-handler': {
    severity: 'warning',
    title: 'Function that is not async-signal-safe in a signal handler',
    explanation: ({ name = 'printf', handler = 'handler' } = {}) =>
      `${q(handler + '()')} is a signal handler, and it calls ${q(name + '()')}. A signal can arrive at any moment, including while the main program is inside ${q(name + '()')} or \`malloc()\` holding an internal lock or halfway through updating a buffer. ` +
      'Calling such a function again from the handler can deadlock or corrupt memory. Only async-signal-safe functions (see `man 7 signal-safety`) may be called from a handler.',
    fix: ({ name = 'printf' } = {}) =>
      (name === 'exit' ? 'Use `_exit()` instead of `exit()`. ' : '') +
      'Keep handlers tiny: set a `volatile sig_atomic_t` flag and do the real work in the main code. If you must print, use `write(STDERR_FILENO, msg, len)`, which is async-signal-safe.',
  },
  'signal-function': {
    severity: 'info',
    title: 'Prefer sigaction() to signal()',
    explanation: () =>
      '`signal()` with a handler function behaves differently across systems: on some the handler is reset after one signal, and whether interrupted system calls restart depends on the C library. ' +
      '`sigaction()` lets you state exactly what you want. (`signal(SIGPIPE, SIG_IGN)` and `SIG_DFL` are fine.)',
    fix: 'Use `struct sigaction sa = {0}; sa.sa_handler = handler; sigemptyset(&sa.sa_mask); sa.sa_flags = 0; sigaction(SIGUSR1, &sa, NULL);`.',
  },
  'handler-flag-type': {
    severity: 'warning',
    title: 'Flag set by a signal handler is not volatile sig_atomic_t',
    explanation: ({ name = 'flag', handler = 'handler' } = {}) =>
      `${q(name)} is changed by the signal handler ${q(handler + '()')}. Without \`volatile\`, the compiler may keep the variable in a register in a loop such as \`while (!${name})\` and never see the handler's change, so the loop spins forever. ` +
      '`sig_atomic_t` guarantees the store happens in one step, so the main code never reads a half-written value.',
    fix: ({ name = 'flag' } = {}) => `Declare it as \`static volatile sig_atomic_t ${name};\` (from \`<signal.h>\`).`,
  },
  'handler-flag-not-sig-atomic': {
    severity: 'info',
    title: 'Use sig_atomic_t for a flag set by a signal handler',
    explanation: ({ name = 'flag', handler = 'handler' } = {}) =>
      `${q(name)} is \`volatile\`, which is good, but its type isn't \`sig_atomic_t\`. Only \`volatile sig_atomic_t\` (or a lock-free atomic) is guaranteed to be written in one step when ${q(handler + '()')} interrupts the main code.`,
    fix: ({ name = 'flag' } = {}) => `Declare it as \`static volatile sig_atomic_t ${name};\`.`,
  },
  'open-creat-mode': {
    severity: 'warning',
    title: 'O_CREAT without a mode argument',
    explanation: ({ name = 'open' } = {}) =>
      `With \`O_CREAT\`, ${q(name + '()')} may create the file, and it takes the new file's permission bits from an extra argument. Without it, the permissions come from whatever garbage is in the register or stack slot, ` +
      'so the file may end up unreadable (`EACCES` on the next open) or with random permissions.',
    fix: ({ name = 'open' } = {}) => `Pass the mode as the last argument, for example \`${name === 'openat' ? 'openat(dirfd, path, O_WRONLY | O_CREAT | O_TRUNC, 0644)' : 'open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644)'}\`.`,
  },
  'read-buffer-unterminated': {
    severity: 'warning',
    title: 'Buffer from read() used as a string without a terminating \'\\0\'',
    explanation: ({ name = 'buf', call = 'read', use = 'strlen' } = {}) =>
      `${q(call + '()')} copies raw bytes into ${q(name)} and doesn't add a \`'\\0'\`. ${q(use + '()')} treats ${q(name)} as a C string and keeps going until it finds a zero byte, ` +
      'so it reads past the data (and possibly past the end of the array) into garbage.',
    fix: ({ name = 'buf', call = 'read' } = {}) =>
      `Leave room for the terminator and add it yourself: \`ssize_t n = ${call}(fd, ${name}, sizeof ${name} - 1); if (n >= 0) ${name}[n] = '\\0';\`.`,
  },
  'read-terminator-overflow': {
    severity: 'warning',
    title: 'Terminating \'\\0\' can be written past the end of the buffer',
    explanation: ({ name = 'buf', count = 'n' } = {}) =>
      `${q(count)} can be as large as \`sizeof ${name}\`, because the read was allowed to fill the whole buffer. Then \`${name}[${count}]\` is one byte past the end of ${q(name)}, and the \`'\\0'\` overwrites whatever lives next to it in memory.`,
    fix: ({ name = 'buf' } = {}) => `Read at most \`sizeof ${name} - 1\` bytes, so there's always room for the terminator.`,
  },
  'sizeof-pointer': {
    severity: 'warning',
    title: 'sizeof of a pointer used as a buffer size',
    explanation: ({ name = 'buf', call = 'read' } = {}) =>
      `${q(name)} is a pointer, so \`sizeof ${name}\` is the size of the pointer itself (8 bytes on 64-bit Linux), not the size of the memory it points to. ` +
      `${q(call + '()')} will transfer at most 8 bytes. (An array parameter like \`char buf[]\` is also just a pointer.)`,
    fix: 'Pass the real size: take it as a separate `size_t` parameter, or use `sizeof` on the array itself where it is declared.',
  },
  'fork-without-wait': {
    severity: 'warning',
    title: 'fork() without waiting for the child',
    explanation: () =>
      'This file creates child processes but never calls `wait()` or `waitpid()`. When a child exits, the kernel keeps its exit status until the parent collects it; until then it\'s a zombie. ' +
      'Without waiting you also never learn whether the child succeeded, and the parent may return before the child has done its work.',
    fix: 'Keep the pid `fork()` returns and call `waitpid(pid, &status, 0)` for every child, then inspect `status` with `WIFEXITED()`/`WEXITSTATUS()`.',
  },
  'fork-unchecked': {
    severity: 'warning',
    title: 'fork() failure (-1) not handled',
    explanation: ({ name = 'pid' } = {}) =>
      `${q(name)} is checked for 0 (the child) but never for -1. When \`fork()\` fails (for example the process limit is reached), the code takes the parent path with ${q(name)} = -1: ` +
      `\`waitpid(-1, ...)\` then waits for any child, and \`kill(-1, sig)\` would signal every process you own.`,
    fix: ({ name = 'pid' } = {}) => `Handle failure first: \`if (${name} == -1) { /* clean up */ return -1; }\`.`,
  },
  'pipe-end-not-closed': {
    severity: 'warning',
    title: ({ who } = {}) => (who === 'parent' ? 'A pipe end is never closed in the parent' : 'A pipe end is never closed'),
    explanation: ({ name = 'fds', end = '1', who } = {}) => {
      const what = (e) => `${q(`${name}[${e}]`)} (the ${e === '1' ? 'write' : 'read'} end)`;
      const closed = who === 'parent'
        ? `${end === 'both' ? `The child closes ${what('0')} and ${what('1')}` : `The child closes ${what(end)}`}, but the parent never does: ` +
          'each process has its own copy of every descriptor, and closing it in the child doesn\'t close the parent\'s copy. '
        : (end === 'both'
          ? `Neither ${what('0')} nor ${what('1')} is ever closed in this function. `
          : `${what(end)} is never closed in this function. `);
      return `After \`pipe(${name})\` and \`fork()\`, both processes have both ends. ` + closed +
        (end !== '0'
          ? 'A reader only sees end of file when every write end is closed, in every process, so a reader in this program can wait forever (a timeout), and the descriptor leaks.'
          : 'The descriptor leaks, and a writer never gets `SIGPIPE`/`EPIPE` when the real reader stops, because this copy of the read end keeps the pipe open.');
    },
    fix: 'In each process close the end it doesn\'t use right after `fork()`, and close the end it used when it\'s done with it.',
  },
  'raw-wait-status': {
    severity: 'warning',
    title: 'Wait status compared as if it were the exit code',
    explanation: ({ name = 'status', value = '1' } = {}) =>
      `${q(name)} is filled by \`wait()\`/\`waitpid()\`. It isn't the exit code: it packs the exit code, the signal that killed the child and other flags into one int (on Linux an exit code of ${value} is stored as ${Number.isFinite(Number(value)) ? Number(value) * 256 : `${value} << 8`}). ` +
      `So \`${name} == ${value}\` is never true for a child that called \`exit(${value})\`.`,
    fix: ({ name = 'status', value = '1' } = {}) => `Decode it with the macros from \`<sys/wait.h>\`: \`if (WIFEXITED(${name}) && WEXITSTATUS(${name}) == ${value})\`.`,
  },
  'manual-status-decode': {
    severity: 'info',
    title: 'Decode wait statuses with the W* macros',
    explanation: ({ name = 'status' } = {}) =>
      `${q(name)} is decoded by hand with shifts or masks. The bit layout is an implementation detail, and the manual version usually forgets the case where the child was killed by a signal.`,
    fix: ({ name = 'status' } = {}) => `Use \`WIFEXITED(${name})\`, \`WEXITSTATUS(${name})\`, \`WIFSIGNALED(${name})\` and \`WTERMSIG(${name})\`.`,
  },
  'wexitstatus-unguarded': {
    severity: 'info',
    title: 'WEXITSTATUS() without checking WIFEXITED()',
    explanation: ({ name = 'status' } = {}) =>
      `\`WEXITSTATUS(${name})\` is only meaningful if the child exited normally. If it was killed by a signal (a crash, or \`SIGKILL\`), \`WEXITSTATUS\` returns a meaningless number, often 0, which looks like success.`,
    fix: ({ name = 'status' } = {}) => `Check first: \`if (WIFEXITED(${name})) code = WEXITSTATUS(${name}); else if (WIFSIGNALED(${name})) sig = WTERMSIG(${name});\`.`,
  },
  'errno-clobbered': {
    severity: 'info',
    title: 'errno may be overwritten before returning -1',
    explanation: ({ name = 'close' } = {}) =>
      `This error path calls ${q(name + '()')} before returning. If that call fails (or even if it succeeds, for some functions), it changes \`errno\`, ` +
      'so the caller no longer sees the reason for the original failure. The usual Linux convention, and the exercises\', is to leave `errno` set by the call that failed.',
    fix: 'Save it and restore it: `int saved = errno; close(fd); errno = saved; return -1;`.',
  },
  'assignment-in-condition': {
    severity: 'warning',
    title: 'Assignment (=) used as a condition',
    explanation: ({ name = 'fd', keyword = 'if' } = {}) =>
      `The ${q(keyword)} condition contains \`=\`, which assigns, not \`==\`, which compares. \`${keyword} (${name} = ...)\` stores the value in ${q(name)} and then tests whether it's non-zero, ` +
      'so `if (fd = -1)` is always true and destroys the descriptor.',
    fix: 'Use `==` to compare. If you do mean to assign and test, add parentheses and an explicit comparison: `if ((fd = open(path, O_RDONLY)) == -1)`.',
  },
  'assign-compare-precedence': {
    severity: 'warning',
    title: 'Assignment gets the result of the comparison',
    explanation: ({ name = 'fd', op = '==' } = {}) =>
      `\`${op}\` binds tighter than \`=\`, so the comparison happens first and ${q(name)} receives its result, 0 or 1, instead of the value the call returned. ` +
      `With \`${name} = open(...) ${op} -1\`, ${q(name)} becomes 0 for every successful open: descriptor 0 is standard input.`,
    fix: ({ name = 'fd', op = '==' } = {}) => `Put the assignment in its own parentheses: \`if ((${name} = open(path, O_RDONLY)) ${op} -1)\`.`,
  },
  'thread-arg-loop-var': {
    severity: 'warning',
    title: 'Thread gets the address of the loop counter',
    explanation: ({ name = 'i' } = {}) =>
      `Every thread receives \`&${name}\`, the address of the same variable. The loop keeps changing ${q(name)} while the threads start, so several threads can read the same value, ` +
      `or a value the loop already moved past (often the final value).`,
    fix: ({ name = 'i' } = {}) => `Give each thread its own argument: an array \`int ids[N]; ids[${name}] = ${name}; pthread_create(&t[${name}], NULL, fn, &ids[${name}]);\`, or a struct per thread.`,
  },
  'thread-not-joined': {
    severity: 'warning',
    title: 'Threads are created but never joined',
    explanation: () =>
      'This file calls `pthread_create()` but never `pthread_join()` (or `pthread_detach()`). Without joining, the function can return, and the results be read, before the threads have finished; ' +
      'and the memory of finished threads is never released.',
    fix: 'Call `pthread_join(thread, NULL)` for every thread you created before using what they computed.',
  },
  'mutex-return-while-locked': {
    severity: 'warning',
    title: 'return while holding a mutex',
    explanation: ({ name = 'lock' } = {}) =>
      `This \`return\` leaves the function after \`pthread_mutex_lock(${name})\` without unlocking it. The mutex stays locked forever, and the next thread that tries to lock it blocks forever (a deadlock, which the tests report as a timeout).`,
    fix: ({ name = 'lock' } = {}) => `Call \`pthread_mutex_unlock(${name})\` on every path out of the critical section, or save the result and return after a single unlock.`,
  },
  'pthread-error-check': {
    severity: 'warning',
    title: 'pthread functions do not return -1',
    explanation: ({ name = 'pthread_create' } = {}) =>
      `${q(name + '()')} returns 0 on success and an error number (a positive value such as \`EAGAIN\`) on failure. It never returns -1 and it doesn't set \`errno\`, so this check never detects an error.`,
    fix: ({ name = 'pthread_create' } = {}) => `Check for non-zero: \`int err = ${name}(...); if (err != 0) { errno = err; return -1; }\`.`,
  },
  'port-byte-order': {
    severity: 'warning',
    title: 'Port or address not converted to network byte order',
    explanation: ({ field = 'sin_port', conv = 'htons' } = {}) =>
      `${q(field)} must be in network byte order (big-endian), but this value is in the host's order (little-endian on x86 and RISC-V). ` +
      `Port 8080 stored this way means port 36895, so \`connect()\` fails with \`ECONNREFUSED\` or binds the wrong port.`,
    fix: ({ conv = 'htons' } = {}) => `Convert it: ${conv === 'htons' ? '`addr.sin_port = htons(port);`' : '`addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);`'}. Convert back with \`${conv === 'htons' ? 'ntohs' : 'ntohl'}()\` when reading.`,
  },
  'fd-zero-is-valid': {
    severity: 'warning',
    title: 'Descriptor 0 treated as a failure',
    explanation: ({ name = 'fd', call = 'open' } = {}) =>
      `${q(call + '()')} returns -1 on failure; every other value, including 0, is a valid descriptor (0 is free whenever standard input was closed, which happens in tests and daemons). ` +
      `This check of ${q(name)} treats descriptor 0 as an error (or as not open).`,
    fix: ({ name = 'fd' } = {}) => `Compare with -1: \`if (${name} == -1)\` (or \`${name} < 0\`).`,
  },
  'unsigned-syscall-result': {
    severity: 'warning',
    title: 'read()/write() result stored in an unsigned variable',
    explanation: ({ name = 'n', call = 'read' } = {}) =>
      `${q(call + '()')} returns \`ssize_t\`, which is -1 on error. Stored in the unsigned ${q(name)}, -1 becomes a huge positive number: error checks like \`${name} == -1\` or \`${name} < 0\` can never be true, and the error is treated as a gigantic successful transfer.`,
    fix: ({ name = 'n' } = {}) => `Declare it as \`ssize_t ${name}\`, check for -1, and only then convert to \`size_t\`.`,
  },
  'mmap-null-check': {
    severity: 'warning',
    title: 'mmap() failure is MAP_FAILED, not NULL',
    explanation: ({ name = 'p' } = {}) =>
      `\`mmap()\` returns \`MAP_FAILED\` (that is \`(void *)-1\`) when it fails, never NULL. Comparing ${q(name)} with NULL never detects the error, and the code then uses address -1 (a crash).`,
    fix: ({ name = 'p' } = {}) => `Check \`if (${name} == MAP_FAILED)\`.`,
  },
  'execl-missing-null': {
    severity: 'warning',
    title: 'Argument list of execl() not terminated by NULL',
    explanation: ({ name = 'execl' } = {}) =>
      `${q(name + '()')} takes a variable number of arguments and finds the end of the list by looking for a NULL pointer. Without it, it keeps reading garbage from the stack as further arguments (or fails with \`EFAULT\`/\`E2BIG\`).`,
    fix: ({ name = 'execl' } = {}) => `End the list with \`(char *)NULL\`: \`${name}(${name === 'execlp' ? '"ls"' : '"/bin/ls"'}, "ls", "-l", (char *)NULL);\`.`,
  },
  'uninitialized-buffer-pointer': {
    severity: 'warning',
    title: 'Reading into a pointer that points nowhere',
    explanation: ({ name = 'buf', call = 'read' } = {}) =>
      `${q(name)} is a pointer that was never given a value, so it holds a random address. ${q(call + '()')} will write to that address: \`EFAULT\` if you're lucky, silent memory corruption or a crash otherwise. ` +
      'A pointer isn\'t a buffer; it must point to memory you own.',
    fix: ({ name = 'buf' } = {}) => `Use an array, \`char ${name}[4096];\`, or allocate: \`char *${name} = malloc(size);\` (and check it for NULL).`,
  },
  'sigaction-uninitialized': {
    severity: 'warning',
    title: 'struct sigaction used without initializing it',
    explanation: ({ name = 'sa' } = {}) =>
      `${q(name)} is a local variable, so its fields start with garbage. Only the handler is set; \`sa_flags\` and \`sa_mask\` keep random bits, which can turn on flags such as \`SA_RESETHAND\` or \`SA_SIGINFO\` (then your handler is called with the wrong arguments) or block random signals.`,
    fix: ({ name = 'sa' } = {}) => `Zero it first: \`struct sigaction ${name} = {0};\` (or \`memset(&${name}, 0, sizeof ${name})\`), then \`sigemptyset(&${name}.sa_mask);\` and set \`${name}.sa_flags\`.`,
  },
  'sigaction-mask-uninitialized': {
    severity: 'info',
    title: 'sa_mask is never initialized',
    explanation: ({ name = 'sa' } = {}) =>
      `\`${name}.sa_mask\` (the signals blocked while the handler runs) is never set, so it contains whatever was on the stack.`,
    fix: ({ name = 'sa' } = {}) => `Call \`sigemptyset(&${name}.sa_mask);\` before \`sigaction()\`.`,
  },
  'accept-len-uninitialized': {
    severity: 'warning',
    title: 'Address length not initialized',
    explanation: ({ name = 'len', call = 'accept' } = {}) =>
      `${q(call + '()')} reads ${q(name)} to learn how big your address buffer is, and only then overwrites it with the real length. ${q(name)} was never set, so the kernel sees a random size: ` +
      'the call fails with `EINVAL` or the address is cut short.',
    fix: ({ name = 'len' } = {}) => `Initialize it to the size of the buffer: \`socklen_t ${name} = sizeof addr;\`.`,
  },
  'stdio-before-fork': {
    severity: 'info',
    title: 'Buffered output before fork()',
    explanation: () =>
      'Text printed with stdio (`printf`, `puts`...) may still sit in the buffer when `fork()` copies the process. Then both parent and child hold a copy, and both print it: the text appears twice. ' +
      'It can happen to any text when `stdout` is a pipe or a file, and on a terminal to text without a newline.',
    fix: 'Call `fflush(stdout)` right before `fork()` (and end children with `_exit()`).',
  },
  'resource-leak': {
    severity: 'warning',
    title: 'Opened but never closed',
    explanation: ({ name = 'fd', call = 'open', close = 'close' } = {}) =>
      `${q(name)} comes from ${q(call + '()')} but this function never calls ${q(close + '()')} on it, never returns it and never hands it to anyone else. ` +
      'Every call of the function leaks one open descriptor, and a process can only have a limited number (often 1024) open at once; the test harness reports it as a leak.',
    fix: ({ name = 'fd', close = 'close' } = {}) => `Call \`${close}(${name})\` when you're done, on the success path and on every error path after the open.`,
  },
  'exit-in-thread': {
    severity: 'warning',
    title: 'exit() in a thread ends the whole process',
    explanation: ({ handler = 'worker' } = {}) =>
      `${q(handler + '()')} runs as a thread, and \`exit()\` there terminates the whole process, every thread included, not just this thread.`,
    fix: 'To end just the thread, `return` from its function (or call `pthread_exit()`), and report errors through the return value or the argument struct.',
  },
  'exit-status-range': {
    severity: 'info',
    title: 'Exit status outside 0-255',
    explanation: ({ value = '-1' } = {}) =>
      `Only the low 8 bits of the exit status reach the parent, so \`${value}\` arrives as ${((Number(value) % 256) + 256) % 256}. Use small non-negative values so the parent's \`WEXITSTATUS()\` sees what you meant.`,
    fix: 'Use 0 for success and a small positive number (1, 2, 127...) for failures.',
  },
  'read-loop-error-ignored': {
    severity: 'warning',
    title: 'Loop stops on errors as if it were end of file',
    explanation: ({ name = 'n', call = 'read' } = {}) =>
      `The loop runs while \`(${name} = ${call}(...)) > 0\`, so it stops both at end of file (0) and on an error (-1), and nothing afterwards checks which one happened. ` +
      'A failed read, or one interrupted by a signal (`EINTR`), then looks like a short but successful read.',
    fix: ({ name = 'n' } = {}) => `After the loop, check \`if (${name} == -1) { /* error: errno says why */ }\`, or retry on \`EINTR\`.`,
  },
};

/** Build the user-facing text of a finding. */
export function describeFinding(rule, ctx = {}) {
  const r = RULES[rule];
  const text = (x) => (typeof x === 'function' ? x(ctx) : x);
  return { title: text(r.title), explanation: text(r.explanation), fix: text(r.fix) };
}
