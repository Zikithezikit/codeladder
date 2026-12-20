// Explanations for what a student sees when Linux says no: errno values,
// signals that kill a test, the harness's fd-leak/zombie warnings, timeouts
// and compiler messages.
//
// Every function returns a Hint: { id, title, explanation, fix }. Code is
// marked with backticks, so the UI can render it as inline code.

import {
  headerForFunction, headerForIdentifier, headerForStruct, alternativeHeaders, needsGnuSource,
} from './headers.js';

const hint = (id, title, explanation, fix) => ({ id, title, explanation, fix });
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// ------------------------------------------------------------------- errno

// Numbers are the Linux values (asm-generic, so the same on x86_64,
// aarch64 and riscv64).
const ERRNO = {
  EPERM: [1, 'Operation not permitted',
    'The kernel refused because the process lacks the privilege, not because of file permission bits. ' +
    'In these exercises it usually means `kill()` aimed at a process you do not own (for example pid 1, or a pid that was reused), ' +
    'or changing the owner or permissions of a file that belongs to someone else.',
    'Check the pid you pass to `kill()` (never 0, -1 or a stale pid), and only `chmod()`/`chown()` files your own code created.'],
  ENOENT: [2, 'No such file or directory',
    'A path you passed does not exist, or one of the directories leading to it does not. ' +
    'Tests run in a fresh temporary directory, so relative paths are resolved from there. ' +
    'With `open()` it also happens when you forgot `O_CREAT` for a file that should be created; with `execvp()` the program was not found in `PATH`.',
    'Print the exact path you pass, check for typos and stray newlines, and add `O_CREAT` (with a mode such as `0644`) when the file may not exist yet.'],
  ESRCH: [3, 'No such process',
    'The pid (or thread) you named does not exist: it already exited and was reaped, or the number is wrong.',
    'Signal a child only while you know it is alive, and do not use its pid after `waitpid()` has returned it.'],
  EINTR: [4, 'Interrupted system call',
    'A signal arrived while the call was blocked (in `read()`, `write()`, `waitpid()`, `accept()`, `sleep()`...), the handler ran, ' +
    'and the call gave up instead of finishing. Nothing is broken: the operation simply did not happen.',
    'Retry the call when `errno == EINTR` (a loop around it), or install the handler with `SA_RESTART` in `sa_flags` so most calls restart automatically.'],
  EIO: [5, 'Input/output error',
    'A low-level I/O error from the device, or a background process reading from the terminal. Rare in these exercises.',
    'Make sure you are not reading from the terminal (standard input) in a test; read from the descriptors the test gives you.'],
  ENXIO: [6, 'No such device or address',
    'Most often: `open()` of a FIFO with `O_WRONLY | O_NONBLOCK` while no process has it open for reading.',
    'Open the read end first, or open the write end without `O_NONBLOCK` so it waits for a reader.'],
  E2BIG: [7, 'Argument list too long',
    'The arguments plus environment passed to `exec` are larger than the kernel allows, usually because the argv array is not terminated by `NULL` and exec kept reading garbage.',
    'End the argv array with a `NULL` pointer: `char *argv[] = {"ls", "-l", NULL};`.'],
  ENOEXEC: [8, 'Exec format error',
    'The file you tried to `exec` is not a program the kernel can run: not an executable for this machine, or a script without a `#!` line.',
    'Exec a real binary (or a script whose first line is `#!/bin/sh`), and check the path.'],
  EBADF: [9, 'Bad file descriptor',
    'The descriptor number is not open, or it is open in the wrong direction: writing to a read-only descriptor (such as `pipefd[0]`), ' +
    'or reading from `O_WRONLY`. Very often it was already closed, closed twice, or `-1` from a failed `open()` was used.',
    'Check every `open()`/`pipe()` result before using it, use `pipefd[0]` to read and `pipefd[1]` to write, and close each descriptor exactly once.'],
  ECHILD: [10, 'No child processes',
    '`wait()`/`waitpid()` found no child to wait for: it was already reaped, the pid is not your child (for example a grandchild, or fork failed and returned -1), ' +
    'or `SIGCHLD` is ignored so children are reaped automatically.',
    'Wait for each child exactly once, only for pids returned by your own successful `fork()`, and do not set `SIGCHLD` to `SIG_IGN` if you want exit statuses.'],
  EAGAIN: [11, 'Resource temporarily unavailable (EWOULDBLOCK)',
    'On a non-blocking descriptor: there is nothing to read yet, or no room to write, so the call returned instead of waiting. ' +
    'From `fork()` or `pthread_create()` it means a process or thread limit was reached (tests run with `ulimit -u 64`).',
    'For non-blocking I/O, wait with `poll()` and try again. For `fork()`, make sure you reap children with `waitpid()` and are not forking in an endless loop.'],
  ENOMEM: [12, 'Cannot allocate memory',
    'The kernel or `malloc()`/`mmap()` could not get the memory. Tests run with a 256 MiB address-space limit, so huge or negative sizes (a negative number turned into a giant `size_t`) end up here.',
    'Check the size you request; a size computed from an error return such as `-1` is a common culprit.'],
  EACCES: [13, 'Permission denied',
    'The permission bits forbid what you asked: opening a file for writing that is read-only, creating a file in a directory you cannot write, ' +
    'searching a directory without `x` permission, or executing a file without the execute bit.',
    'Check the mode you create files with (for example `0644` for files, `0755` for directories) and remember the umask removes bits. Tests run as an ordinary user, not root.'],
  EFAULT: [14, 'Bad address',
    'You passed a pointer the kernel cannot use: `NULL`, uninitialized, already freed, or pointing past the end of a buffer. ' +
    'The kernel reports this as an error instead of crashing, but it is the same bug as a segmentation fault.',
    'Pass a real buffer: `char buf[256]; read(fd, buf, sizeof buf);`, not an uninitialized `char *buf;`. For `pipe()` pass an array of two ints.'],
  EBUSY: [16, 'Device or resource busy',
    'The resource is in use: for example `rmdir()` or `rename()` of a directory that is a mount point.',
    'Make sure nothing still uses the object before removing or changing it.'],
  EEXIST: [17, 'File exists',
    'You asked to create something that is already there: `open()` with `O_CREAT | O_EXCL`, `mkdir()` of an existing directory, `mkfifo()`, or `link()`/`symlink()` onto an existing name.',
    'If an existing object is fine, treat `EEXIST` as success (for example when creating parent directories); otherwise remove it first or choose another name.'],
  EXDEV: [18, 'Invalid cross-device link',
    '`rename()` or `link()` cannot move a name between different file systems (for example from `/tmp` to `/home`, which are separate mounts here).',
    'Copy the data and then `unlink()` the original, or keep both paths on the same file system.'],
  ENODEV: [19, 'No such device',
    'The operation is not supported by this kind of file, for example `mmap()` of a pipe or a terminal.',
    'Map only regular files (or use `MAP_ANONYMOUS`).'],
  ENOTDIR: [20, 'Not a directory',
    'A component of the path that should be a directory is a regular file (for example `file.txt/x`), or you called `opendir()`/`rmdir()` on a file.',
    'Check the path components, and use `stat()` with `S_ISDIR()` to tell files from directories before treating something as a directory.'],
  EISDIR: [21, 'Is a directory',
    'You opened a directory for writing, or tried to `read()` from a directory descriptor, or `unlink()`-ed a directory.',
    'Use `opendir()`/`readdir()` to read directories and `rmdir()` to remove them.'],
  EINVAL: [22, 'Invalid argument',
    'An argument is not valid for this call: unknown flags, a negative length, a bad `whence` for `lseek()`, an invalid signal number, ' +
    '`socklen_t` length not initialized before `accept()`, `accept()` on a socket that is not listening (such as one end of a `socketpair()`), or `mmap()` with a length of 0 or an unaligned offset.',
    'Compare each argument with the man page (`man 2 <call>`); check sizes and flags, and initialize length arguments such as `socklen_t len = sizeof addr;`.'],
  ENFILE: [23, 'Too many open files in system',
    'The whole system ran out of open file slots, almost always because descriptors leak in a loop.',
    'Close every descriptor you open, including both pipe ends in every process.'],
  EMFILE: [24, 'Too many open files',
    'This process reached its limit of open descriptors (often 1024). Descriptors are leaking: something is opened in a loop and never closed.',
    'Close each descriptor when you are done with it, on the error paths too.'],
  ENOTTY: [25, 'Inappropriate ioctl for device',
    'A terminal operation was used on something that is not a terminal. Also a common leftover value of `errno` after a successful `printf()`, which is why `errno` means nothing unless a call just failed.',
    'Read `errno` only right after a call that reported failure (usually by returning -1).'],
  ETXTBSY: [26, 'Text file busy',
    'You tried to execute a file that is still open for writing (or to write to a program that is running).',
    'Close the descriptor you wrote the program with before exec-ing it.'],
  EFBIG: [27, 'File too large',
    'A write would make the file larger than allowed. Tests run with a file size limit (`ulimit -f`), so a runaway write loop hits it.',
    'Check that your write loop advances and stops; a loop that never updates its counters writes forever.'],
  ENOSPC: [28, 'No space left on device',
    'The file system is full. In the browser guest the work directories live in a small RAM disk, so a write loop that never stops fills it.',
    'Make sure loops that write stop, and that you write `n` bytes (what `read()` returned), not the whole buffer size.'],
  ESPIPE: [29, 'Illegal seek',
    '`lseek()` (or `pread()`/`pwrite()`) on a pipe, FIFO or socket. These are streams: there is no position to move.',
    'Only seek on regular files; read streams sequentially.'],
  EROFS: [30, 'Read-only file system',
    'You tried to write to a file system that is mounted read-only (for example under `/usr` or `/proc`).',
    'Create files in the test\'s current directory (relative paths) or under `$TMPDIR`.'],
  EMLINK: [31, 'Too many links',
    'A file has reached the maximum number of hard links, or a directory the maximum number of subdirectories.',
    'Rare: check for a loop that keeps creating links or directories.'],
  EPIPE: [32, 'Broken pipe',
    'You wrote to a pipe or socket whose read end is closed in every process, or to a socket after shutting down your own sending side with `shutdown(fd, SHUT_WR)`. ' +
    'The kernel also sends `SIGPIPE`, which kills the process unless it is ignored.',
    'Make sure the reader is still running and has not closed its end, and shut down writing only after you have sent everything; ignore `SIGPIPE` (`signal(SIGPIPE, SIG_IGN)`) if you want `write()` to return `EPIPE` instead of dying.'],
  EDOM: [33, 'Numerical argument out of domain',
    'A math function got an argument outside its domain.',
    'Check the inputs of the math call.'],
  ERANGE: [34, 'Numerical result out of range',
    'A result does not fit: `strtol()` overflow, or a buffer too small for `getcwd()`/`strerror_r()`.',
    'Use a bigger buffer, or check the input range.'],
  EDEADLK: [35, 'Resource deadlock avoided',
    'The call would deadlock: for example locking an error-checking mutex the thread already holds, or `pthread_join()` on the calling thread itself.',
    'Unlock before locking again, and never join yourself.'],
  ENAMETOOLONG: [36, 'File name too long',
    'A path or a single name in it is longer than the limit (`PATH_MAX`/`NAME_MAX`), often because a string was not terminated with `\'\\0\'` and garbage follows the name.',
    'Make sure the path string ends with `\'\\0\'` and that building paths with `snprintf()` uses the right buffer size.'],
  ENOLCK: [37, 'No locks available',
    'The system cannot create another file lock.',
    'Release locks you no longer need.'],
  ENOSYS: [38, 'Function not implemented',
    'The kernel does not provide this system call. The guest runs Linux 4.15 without SysV IPC or POSIX message queues.',
    'Use a call the exercise asks for (pipes, sockets, `mmap()`) instead.'],
  ENOTEMPTY: [39, 'Directory not empty',
    '`rmdir()` only removes empty directories.',
    'Remove the entries first (recursively for subdirectories), skipping `.` and `..`, then remove the directory.'],
  ELOOP: [40, 'Too many levels of symbolic links',
    'Resolving the path followed symbolic links in a circle, or `O_NOFOLLOW` was used on a symbolic link.',
    'Use `lstat()` to detect links instead of following them, and avoid links that point to themselves.'],
  EOVERFLOW: [75, 'Value too large for defined data type',
    'A result does not fit in the type it must be stored in (for example a file size in a 32-bit field).',
    'Use the proper types (`off_t`, `ssize_t`, `size_t`) instead of `int`.'],
  EILSEQ: [84, 'Invalid or incomplete multibyte or wide character',
    'Text could not be converted between character encodings.',
    'Treat the data as raw bytes.'],
  ENOTSOCK: [88, 'Socket operation on non-socket',
    'A socket call (`bind`, `listen`, `accept`, `connect`, `send`, `recv`...) got a descriptor that is not a socket: often a file or pipe descriptor, or a mixed-up variable.',
    'Pass the descriptor returned by `socket()` (or `accept()` for the connected one).'],
  EDESTADDRREQ: [89, 'Destination address required',
    'You sent on a socket that has no peer: a datagram socket without `connect()`, or used `send()` instead of `sendto()`.',
    '`connect()` first, or use `sendto()` with an address.'],
  EMSGSIZE: [90, 'Message too long',
    'The datagram is larger than the socket allows for one message.',
    'Send smaller messages, or use a stream socket.'],
  EPROTOTYPE: [91, 'Protocol wrong type for socket',
    'The socket type does not match the protocol or the peer (for example connecting a `SOCK_DGRAM` socket to a `SOCK_STREAM` one).',
    'Use the same type on both sides.'],
  ENOPROTOOPT: [92, 'Protocol not available',
    'Unknown socket option or level in `setsockopt()`/`getsockopt()`.',
    'Check the level (`SOL_SOCKET`, `IPPROTO_TCP`) and the option name.'],
  EPROTONOSUPPORT: [93, 'Protocol not supported',
    'The protocol argument of `socket()` does not fit the domain and type.',
    'Pass `0` as the protocol to get the default.'],
  EOPNOTSUPP: [95, 'Operation not supported',
    'The object does not support this operation, for example `listen()` or `accept()` on a datagram (`SOCK_DGRAM`) socket. ' +
    '(`accept()` on a stream socket that is not listening, such as one end of a stream `socketpair()`, fails with `EINVAL` instead.)',
    'Use `SOCK_STREAM` for `listen()`/`accept()`; a socketpair is already connected and needs neither.'],
  EAFNOSUPPORT: [97, 'Address family not supported by protocol',
    'The address family does not match the socket: for example an `AF_INET` socket with a `sockaddr_un` address, or `sin_family` left uninitialized.',
    'Set `addr.sin_family = AF_INET;` (or `AF_UNIX`) to match the `socket()` call.'],
  EADDRINUSE: [98, 'Address already in use',
    'Another socket is bound to this address and port, often the server from a previous run or test still in `TIME_WAIT`.',
    'Set `SO_REUSEADDR` before `bind()`, close listening sockets when done, or bind to port 0 to let the kernel pick a free port and read it with `getsockname()`.'],
  EADDRNOTAVAIL: [99, 'Cannot assign requested address',
    'The address you bind or connect to does not belong to this machine, often because the port or address was not converted with `htons()`/`htonl()`.',
    'Use `htons(port)` and `htonl(INADDR_LOOPBACK)` (or `inet_pton()`) when filling `sockaddr_in`.'],
  ENETDOWN: [100, 'Network is down',
    'The network interface is down. Only loopback (`127.0.0.1`) works in the guest.',
    'Connect to `127.0.0.1`.'],
  ENETUNREACH: [101, 'Network is unreachable',
    'There is no route to that address. The guest has only the loopback interface.',
    'Connect to `127.0.0.1`, and check the byte order of the address (`htonl(INADDR_LOOPBACK)`).'],
  ECONNABORTED: [103, 'Software caused connection abort',
    'A pending connection was aborted before `accept()` returned it.',
    'Retry `accept()`.'],
  ECONNRESET: [104, 'Connection reset by peer',
    'The other side closed the connection abruptly (for example it exited with unread data in its socket).',
    'Make sure the peer reads everything it is sent before closing, and handle this error as end of connection.'],
  ENOBUFS: [105, 'No buffer space available',
    'The kernel ran out of socket buffer memory.',
    'Send less at a time, and read on the other side.'],
  EISCONN: [106, 'Transport endpoint is already connected',
    '`connect()` was called on a socket that is already connected.',
    'Connect each socket once.'],
  ENOTCONN: [107, 'Transport endpoint is not connected',
    'Reading or writing on a stream socket that is not connected: for example using the listening socket instead of the one `accept()` returned, or sending before `connect()`.',
    'Talk over the descriptor returned by `accept()` on the server and the one you `connect()`-ed on the client.'],
  ESHUTDOWN: [108, 'Cannot send after transport endpoint shutdown',
    'The socket was shut down in the direction this operation needs. Linux rarely reports it: writing after `shutdown(fd, SHUT_WR)` gives `EPIPE` (and `SIGPIPE`) instead.',
    'Shut down a direction with `shutdown()` only when you are done with it.'],
  ETIMEDOUT: [110, 'Connection timed out',
    'The operation took longer than its time limit (a connect that never completed, or a socket receive timeout).',
    'Check that the other side is listening and answering.'],
  ECONNREFUSED: [111, 'Connection refused',
    'Nothing is listening on that address and port: the server has not called `listen()` yet, already exited, or the port is wrong (often missing `htons()`).',
    'Start the server (`bind()` + `listen()`) before the client connects, and use the same `htons(port)` on both sides.'],
  EHOSTUNREACH: [113, 'No route to host',
    'The address cannot be reached. Only loopback works in the guest.',
    'Connect to `127.0.0.1`.'],
  EALREADY: [114, 'Operation already in progress',
    'A non-blocking `connect()` is still in progress.',
    'Wait with `poll()` for the socket to become writable.'],
  EINPROGRESS: [115, 'Operation now in progress',
    'A non-blocking `connect()` has started but not finished. It is not a failure.',
    'Wait with `poll()` for `POLLOUT`, then check `SO_ERROR` with `getsockopt()`.'],
  ECANCELED: [125, 'Operation canceled',
    'The operation was canceled before it completed.',
    'Check what canceled it.'],
};
const ERRNO_ALIASES = { EWOULDBLOCK: 'EAGAIN', ENOTSUP: 'EOPNOTSUPP', EDEADLOCK: 'EDEADLK' };
const ERRNO_BY_NUMBER = {};
for (const [name, [num]] of Object.entries(ERRNO)) ERRNO_BY_NUMBER[num] = name;

function errnoName(nameOrNumber) {
  if (typeof nameOrNumber === 'number' || /^\d+$/.test(String(nameOrNumber).trim())) {
    return ERRNO_BY_NUMBER[Number(nameOrNumber)] || null;
  }
  const name = String(nameOrNumber ?? '').trim().toUpperCase();
  return ERRNO_ALIASES[name] || name;
}

/** Explain an errno value, by name ("ENOENT") or Linux number (2). */
export function explainErrno(nameOrNumber) {
  const name = errnoName(nameOrNumber);
  if (name && has(ERRNO, name)) {
    const [num, title, explanation, fix] = ERRNO[name];
    return hint(`errno-${name}`, `${name} (${num}): ${title}`, explanation, fix);
  }
  const shown = name || String(nameOrNumber);
  return hint('errno-unknown', `${shown}: an error from the kernel`,
    `A system call failed and set \`errno\` to ${shown === '0' ? '0, which means it did not report an error (or `errno` was read after a later call succeeded)' : `\`${shown}\``}. ` +
    'The call returned -1 (or NULL) to say it failed, and `errno` says why.',
    'Look it up with `man 3 errno` or print it with `strerror(errno)` right after the failing call, before any other call can change it.');
}

/** All errno names with an explanation (aliases included). */
export const ERRNO_NAMES = [...Object.keys(ERRNO), ...Object.keys(ERRNO_ALIASES)];

// ------------------------------------------------------------------ signals

const SIGNALS = {
  SIGHUP: [1, 'Hangup',
    'The process received `SIGHUP`, whose default action is to terminate. It is normally sent when a terminal closes; in a test, your code or the test sent it.',
    'If your code sends signals, check which signal and which pid; install a handler with `sigaction()` if the process should survive it.'],
  SIGINT: [2, 'Interrupt',
    'The process received `SIGINT` (what Ctrl+C sends) and its default action terminated it.',
    'If the exercise expects the process to handle `SIGINT`, install a handler with `sigaction()` before the signal can arrive.'],
  SIGQUIT: [3, 'Quit',
    'The process received `SIGQUIT`, which terminates it (and may dump core).',
    'Check which signal your code sends and to which pid.'],
  SIGILL: [4, 'Illegal instruction',
    'The CPU met an instruction it cannot execute: usually a jump through a corrupted function pointer or return address (a stack buffer overflow overwrote it). ' +
    'On x86, `__builtin_trap()` (which gcc also emits for code that must never be reached) raises it too; on RISC-V that is `SIGTRAP`.',
    'Look for writes past the end of local arrays and for calls through uninitialized function pointers.'],
  SIGTRAP: [5, 'Trace/breakpoint trap',
    'A breakpoint or trap instruction was hit (`ebreak` on RISC-V, `int3` on x86), or a debugger trap. ' +
    'On RISC-V, the website\'s machine, gcc compiles `__builtin_trap()` (also emitted for code that must never be reached) to `ebreak`.',
    'Check for code paths that end in a trap, such as a call to `__builtin_trap()` or the end of a function the compiler believed could never be reached.'],
  SIGABRT: [6, 'Aborted',
    'The process called `abort()`: a failed `assert()`, or the C library detected memory corruption such as a double `free()`, freeing a pointer that did not come from `malloc()`, or writing past the end of a heap buffer.',
    'Check that every `malloc()` is freed exactly once, that you never free stack buffers, and that heap writes stay inside the allocation. Read the message printed just before the crash.'],
  SIGBUS: [7, 'Bus error',
    'A memory access hit a mapping that has no backing: typically touching an `mmap()` region beyond the end of the file (the file is shorter than the mapping). ' +
    'Some CPUs also raise it for a misaligned access; the website\'s RISC-V machine handles those without a signal.',
    'Make the file large enough with `ftruncate()` before mapping it, and do not access the mapping past its size.'],
  SIGFPE: [8, 'Arithmetic exception',
    'Integer division or remainder by zero (or `INT_MIN / -1`) on x86 and most other CPUs. Despite the name it is not about floating point. ' +
    'The website\'s RISC-V machine does not trap on division by zero (the result is simply wrong), so you meet this signal when running the tests on your own computer.',
    'Check divisors before dividing; a count that can be 0 (for example zero items read) is the usual cause.'],
  SIGKILL: [9, 'Killed',
    '`SIGKILL` cannot be caught or ignored. The test harness sends it when a test runs out of time, the kernel sends it when memory runs out, and your own code may send it with `kill()`.',
    'If it came with a timeout, look for an endless loop or a call that blocks forever. If your code calls `kill()`, check the pid: `kill(0, ...)` and `kill(-1, ...)` hit many processes, including the test itself.'],
  SIGUSR1: [10, 'User-defined signal 1',
    'The process received `SIGUSR1` with no handler installed, and the default action is to terminate.',
    'Install the handler with `sigaction()` before the signal can be sent (before `fork()` if the child must handle it), and check which pid you signal.'],
  SIGSEGV: [11, 'Segmentation fault',
    'The program touched memory it does not own: dereferencing `NULL` or an uninitialized pointer, using memory after `free()`, indexing past the end of an array, or a string without its terminating `\'\\0\'`. ' +
    'In these exercises common causes are using `-1` from a failed call as an index or size, `read()` into an uninitialized `char *`, and passing an `int` where a pointer is expected (check the compiler warnings).',
    'Check every pointer before you dereference it, check results of `malloc()`/`opendir()`/`mmap()`, keep indexes inside array bounds, and fix all compiler warnings about pointers and integers first.'],
  SIGUSR2: [12, 'User-defined signal 2',
    'The process received `SIGUSR2` with no handler installed, and the default action is to terminate.',
    'Install the handler with `sigaction()` before the signal can be sent, and check which pid you signal.'],
  SIGPIPE: [13, 'Broken pipe',
    'The process wrote to a pipe or socket that nobody can read anymore: every read end was closed, or the reading process exited. The default action of `SIGPIPE` is to terminate silently.',
    'Make sure the reader keeps its end open and reads everything. Close unused pipe ends in each process so EOF works, but do not close the end someone still needs. To get an `EPIPE` error instead of dying, ignore the signal: `signal(SIGPIPE, SIG_IGN)`.'],
  SIGALRM: [14, 'Alarm clock',
    'A timer set with `alarm()` or `setitimer()` expired and no handler was installed, so the default action terminated the process.',
    'Install a `SIGALRM` handler with `sigaction()` before calling `alarm()`, and cancel the alarm with `alarm(0)` when you no longer need it.'],
  SIGTERM: [15, 'Terminated',
    'The process received `SIGTERM`, the polite "please exit" signal, and its default action terminated it.',
    'If your code sends it, check the pid. If the process should clean up first, handle it with `sigaction()`.'],
  SIGSTKFLT: [16, 'Stack fault',
    'Unused on most Linux systems; it terminates the process if sent.',
    'Check which signal number your code sends.'],
  SIGCHLD: [17, 'Child status changed',
    'Sent to a parent when a child stops or exits. Its default action is to be ignored, so it normally never kills anything.',
    'Use `waitpid()` to collect the child\'s status.'],
  SIGCONT: [18, 'Continued', 'Resumes a stopped process.', 'Nothing to fix unless you did not mean to send it.'],
  SIGSTOP: [19, 'Stopped',
    'The process was stopped (paused). It cannot be caught. A stopped child keeps a test waiting until the time limit.',
    'Send `SIGCONT` to resume it, or do not stop it.'],
  SIGTSTP: [20, 'Stopped (terminal)', 'Terminal stop request (Ctrl+Z).', 'Do not send it unless the exercise asks.'],
  SIGTTIN: [21, 'Stopped (tty input)', 'A background process tried to read from the terminal.', 'Do not read from the terminal in tests.'],
  SIGTTOU: [22, 'Stopped (tty output)', 'A background process tried to write to the terminal with `tostop` set.', 'Write to the descriptors the test provides.'],
  SIGURG: [23, 'Urgent I/O condition', 'Out-of-band data arrived on a socket.', 'Usually harmless.'],
  SIGXCPU: [24, 'CPU time limit exceeded',
    'The process used more CPU time than its limit allows: an endless loop.',
    'Look for loops that never end.'],
  SIGXFSZ: [25, 'File size limit exceeded',
    'The process tried to write a file larger than its limit (tests run with `ulimit -f`). Usually a write loop that never stops or writes the wrong count.',
    'Write only the number of bytes `read()` returned, and make sure the loop ends at EOF (`read()` returns 0).'],
  SIGVTALRM: [26, 'Virtual timer expired', 'A `setitimer(ITIMER_VIRTUAL, ...)` timer expired without a handler.', 'Install a handler or cancel the timer.'],
  SIGPROF: [27, 'Profiling timer expired', 'A profiling timer expired without a handler.', 'Install a handler or cancel the timer.'],
  SIGWINCH: [28, 'Window changed', 'The terminal size changed. Ignored by default.', 'Nothing to fix.'],
  SIGIO: [29, 'I/O possible', 'Asynchronous I/O notification (also `SIGPOLL`), which terminates by default.', 'Do not enable `O_ASYNC` unless you handle the signal.'],
  SIGPWR: [30, 'Power failure', 'Power failure notification.', 'Check which signal number your code sends.'],
  SIGSYS: [31, 'Bad system call',
    'The process made an invalid or forbidden system call.',
    'Use the libc wrappers for system calls.'],
};
const SIGNAL_ALIASES = { SIGIOT: 'SIGABRT', SIGPOLL: 'SIGIO', SIGCLD: 'SIGCHLD' };
const STOPPING = new Set(['SIGSTOP', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU']);
const HARMLESS = new Set(['SIGCHLD', 'SIGCONT', 'SIGURG', 'SIGWINCH']);
const SIGNAL_BY_NUMBER = {};
for (const [name, [num]] of Object.entries(SIGNALS)) SIGNAL_BY_NUMBER[num] = name;

/** Explain a signal, by name ("SIGSEGV", "SEGV") or Linux number (11). */
export function explainSignal(nameOrNumber) {
  let name;
  if (typeof nameOrNumber === 'number' || /^\d+$/.test(String(nameOrNumber).trim())) {
    name = SIGNAL_BY_NUMBER[Number(nameOrNumber)] || null;
  } else {
    name = String(nameOrNumber ?? '').trim().toUpperCase();
    if (name && !name.startsWith('SIG')) name = 'SIG' + name;
    name = SIGNAL_ALIASES[name] || name;
  }
  if (name && has(SIGNALS, name)) {
    const [num, title, explanation, fix] = SIGNALS[name];
    // Most signals terminate by default; these stop the process or do nothing.
    const verb = STOPPING.has(name) ? 'Stopped by' : HARMLESS.has(name) ? 'Received' : 'Killed by';
    return hint(`signal-${name}`, `${verb} ${name} (${num}): ${title}`, explanation, fix);
  }
  const shown = name || `signal ${nameOrNumber}`;
  return hint('signal-unknown', `Killed by ${shown}`,
    'The test process was terminated by a signal: the kernel (or another process) delivered it and its default action is to end the process. ' +
    'Real-time signals (`SIGRTMIN` and up) also terminate by default.',
    'Check whether your code sends this signal with `kill()` and to which pid, and install a handler with `sigaction()` if the process should survive it.');
}

/** All signal names with an explanation. */
export const SIGNAL_NAMES = Object.keys(SIGNALS);

// ----------------------------------------------------- harness warnings

/**
 * Explain a harness warning: 'fd-leak', 'zombie' or 'child-running'.
 * `detail` is the warning's detail text (for fd-leak "<fd> -> <target>").
 */
export function explainWarning(kind, detail = '') {
  const d = String(detail ?? '');
  if (kind === 'fd-leak') {
    const m = d.match(/^\s*(\d+)\s*->\s*(.*)$/);
    const fd = m ? m[1] : null;
    const target = m ? m[2].trim() : '';
    // A plain path is a file or a directory: the harness only sees the name.
    let what = target.endsWith('/') ? 'a directory' : 'a file or directory';
    let fix = 'Call `close()` on every descriptor you open once you are done with it (`fclose()` for a `FILE *` from `fopen()`, `closedir()` for a `DIR *` from `opendir()`), ' +
      'including on error paths: when a later step fails, close what you already opened before returning -1.';
    if (/^pipe:/.test(target)) {
      what = 'a pipe end';
      fix = 'After `pipe()`, each process must close the ends it does not use, and close the ends it used when done. ' +
        'A forgotten write end also keeps readers from ever seeing EOF. Remember to close both ends if a later step (such as `fork()`) fails.';
    } else if (/^socket:/.test(target)) {
      what = 'a socket';
      fix = 'Close sockets when you are done: the listening socket, every socket `accept()` returned, and both ends of a `socketpair()`.';
    } else if (/^anon_inode:/.test(target)) {
      what = 'a kernel object (eventfd, epoll, timerfd or signalfd)';
    } else if (target.endsWith('/') || /^\/proc\/(?:self\/|\d+\/)?(?:fd|task)$/.test(target)) {
      what = 'a directory';
      fix = 'Call `closedir()` on every `DIR *` from `opendir()`, including when you return early from inside the `readdir()` loop.';
    }
    return hint('warning-fd-leak', fd ? `File descriptor ${fd} was left open` : 'A file descriptor was left open',
      `When the test finished, descriptor ${fd ?? '(see the detail)'}${target ? ` (${what}: \`${target}\`)` : ''} was still open, but it was not open when the test started. ` +
      'Every process can only have a limited number of open descriptors, and a leaked descriptor keeps the file, pipe or socket alive: a reader waiting for EOF on a pipe waits forever while any write end stays open.',
      fix);
  }
  if (kind === 'zombie') {
    return hint('warning-zombie', `Child process ${d.trim() || ''} became a zombie`.replace('  ', ' '),
      'A child process exited but its parent never called `wait()`/`waitpid()` for it. Until the parent waits, the kernel keeps the child\'s exit status in a process-table entry: a zombie. ' +
      'Zombies use up process slots (tests run with a limit of 64 processes) and their exit status is lost.',
      'Call `waitpid(pid, &status, 0)` for every child you `fork()`, including when something fails after the fork.');
  }
  if (kind === 'child-running') {
    return hint('warning-child-running', 'A child process was still running when the test ended',
      'Your code started a child process (or thread of work in a child) that had not exited when the test function returned. The harness killed it. ' +
      'The usual cause is a child that is blocked: reading from a pipe whose write end is still open somewhere (so it never sees EOF), waiting for a signal, or missing `_exit()` after its work so it goes on running the parent\'s code.',
      'Make every child end with `_exit()`, close unused pipe ends in both processes so readers get EOF, and `waitpid()` for each child before returning.');
  }
  return hint(`warning-${kind || 'unknown'}`, 'The test harness reported a warning',
    `The harness noticed something left behind after the test: ${d || kind}.`,
    'Clean up every resource your function creates before it returns.');
}

// ----------------------------------------------------------------- timeout

/** Explain a test (or whole run) that hit its time limit. */
export function explainTimeout(seconds) {
  const s = Number(seconds);
  const after = Number.isFinite(s) && s > 0 ? ` after ${s} second${s === 1 ? '' : 's'}` : '';
  return hint('timeout', `The test was stopped${after}`,
    'The test did not finish in time, so the harness killed it with `SIGKILL`. Something is waiting forever or looping forever. The usual suspects: ' +
    '`read()` on a pipe whose write end is still open in some process (EOF only arrives when every write end is closed, including the copy in the reader itself); ' +
    '`waitpid()` for a child that never exits (it is blocked, or it forgot to `_exit()` and is running the parent\'s code); ' +
    '`accept()`/`read()` on a socket nobody connects to or writes to; ' +
    'a loop whose exit condition never becomes true, for example `while (n != 0)` when `read()` returns -1 forever; or `pause()`/`sigsuspend()` for a signal that was never sent or was blocked.',
    'Close every pipe end you do not need right after `fork()` (in parent and child), end each child with `_exit()`, and check that each loop handles -1 and 0 from `read()`. ' +
    'The guest is slower than a laptop, so also avoid long `sleep()` calls.');
}

// -------------------------------------------------------- compiler output

const q = (s) => '`' + s + '`';
const include = (h) => `#include <${h}>`;

// Top-level C library and POSIX headers: anything else without a directory
// (such as `signal_counter.h`) is taken for the exercise's own header.
const SYSTEM_HEADERS = new Set(`
  assert.h complex.h ctype.h dirent.h dlfcn.h errno.h fcntl.h fenv.h float.h fnmatch.h ftw.h
  getopt.h glob.h grp.h inttypes.h iso646.h libgen.h limits.h locale.h malloc.h math.h
  mqueue.h netdb.h poll.h pthread.h pwd.h regex.h sched.h search.h semaphore.h setjmp.h
  signal.h spawn.h stdalign.h stdarg.h stdatomic.h stdbool.h stddef.h stdint.h stdio.h
  stdlib.h stdnoreturn.h string.h strings.h syslog.h termios.h tgmath.h threads.h time.h
  uchar.h ucontext.h unistd.h utime.h utmp.h wchar.h wctype.h alloca.h byteswap.h endian.h
  err.h error.h features.h memory.h paths.h sysexits.h values.h
`.trim().split(/\s+/));

function headerAdvice(name, header) {
  const alts = alternativeHeaders(name);
  return `Add ${q(include(header))} at the top of the file` +
    (alts.length ? ` (${alts.map((a) => q(`<${a}>`)).join(', ')} ${alts.length === 1 ? 'also works' : 'also work'})` : '') + '.';
}

/** Does the file (as described by the context) already include `header` or an equivalent? */
const includesHeader = (ctx, name, header) =>
  Array.isArray(ctx.includes) && [header, ...alternativeHeaders(name)].some((h) => ctx.includes.includes(h));

/**
 * The header is included, yet the name is not declared: a feature-test
 * macro is missing (or defined too late). `shown` is how to print the name.
 */
function featureMacroHint(id, name, shown, header, ctx, why = '') {
  const late = ctx.gnuSource === 'late'
    ? ' This file defines `_GNU_SOURCE`, but only after an `#include`: by then the header has been read without it.'
    : '';
  if (needsGnuSource(name) && ctx.gnuSource !== 'early') {
    return hint(id, `${shown} needs _GNU_SOURCE`,
      `${q(shown)} is declared in ${q(`<${header}>`)}, which this file includes, but it is a Linux (GNU) extension: ` +
      `the C library only declares it when \`_GNU_SOURCE\` is defined before the first \`#include\`.${late} ${why}`.trim(),
      'Put `#define _GNU_SOURCE` on the first line of the file, before every `#include`.');
  }
  return hint(id, `${shown} is not declared, although ${include(header)} is there`,
    `${q(shown)} normally comes from ${q(`<${header}>`)}, which this file includes, but with the current settings the header does not declare it. ` +
    'Some names are only declared when a feature-test macro such as `_GNU_SOURCE` or `_DEFAULT_SOURCE` is defined before the first `#include`, ' +
    `or only in some C standard modes (\`-std=\`).${late} ${why}`.trim(),
    `Check the spelling, and the "Feature Test Macro Requirements" section of the man page: define the macro it names on the first line of the file, before every \`#include\`.`);
}

// Patterns for messages from TinyCC (the website) and gcc/clang (local
// runs). Quotes are normalized to ' before matching. First match wins.
const DIAGNOSTICS = [
  {
    re: /^(?:implicit declaration of function|call to undeclared function|call to undeclared library function|implicitly declaring library function|incompatible implicit declaration of (?:built-in )?function) '([A-Za-z_]\w*)'/,
    make: ([, name], ctx) => {
      const header = headerForFunction(name);
      const why = 'C requires a declaration before a function is called. Without one, the compiler guesses that the function returns `int` and accepts any arguments, ' +
        'so arguments are not checked, and on 64-bit Linux a returned pointer is cut down to 32 bits (a crash later). gcc 14 and clang 16 treat this as an error.';
      if (name === 'gets') {
        return hint('diag-gets', 'gets() no longer exists',
          '`gets()` cannot know how big your buffer is, so a long line overflows it. It was removed from C in C11, so the C library does not declare it in C11 mode (gcc\'s default) and some do not declare it at all.',
          'Use `fgets(buf, sizeof buf, stdin)` from `<stdio.h>`, which stops at the buffer size (it keeps the `\'\\n\'`, which you can strip with `buf[strcspn(buf, "\\n")] = \'\\0\';`).');
      }
      if (header && includesHeader(ctx, name, header)) {
        return featureMacroHint('diag-implicit-declaration', name, `${name}()`, header, ctx, why);
      }
      if (header) {
        return hint('diag-implicit-declaration', `Missing #include for ${name}()`,
          `${q(name + '()')} is declared in ${q(`<${header}>`)}, which this file does not include. ${why}`,
          headerAdvice(name, header));
      }
      return hint('diag-implicit-declaration', `${name}() is not declared`,
        `Nothing declares ${q(name + '()')} before this call. Either a header is missing, the name has a typo, or it is your own function defined further down the file. ${why}`,
        'Check the spelling (`man 2 <name>` or `man 3 <name>` shows the right header). For your own helper, define it above the caller or add a prototype at the top of the file.');
    },
  },
  {
    re: /^(?:'([A-Za-z_]\w*)' undeclared|use of undeclared identifier '([A-Za-z_]\w*)'|unknown type name '([A-Za-z_]\w*)')/,
    make: (m, ctx) => {
      const name = m[1] || m[2] || m[3];
      if (name === 'OPEN_MAX') {
        return hint('diag-open-max', 'OPEN_MAX is not defined on Linux',
          'Linux has no fixed limit on open descriptors that a header could give: the limit can change while the program runs (`ulimit -n`, `setrlimit()`), so `<limits.h>` does not define `OPEN_MAX`.',
          'Ask at run time: `long max = sysconf(_SC_OPEN_MAX);` (from `<unistd.h>`).');
      }
      const header = headerForIdentifier(name);
      if (header && includesHeader(ctx, name, header)) {
        return featureMacroHint('diag-undeclared-header', name, name, header, ctx);
      }
      if (header) {
        const kind = /_t$|^(DIR|FILE|bool)$/.test(name) ? 'type' : name === 'errno' ? 'variable' : 'name';
        return hint('diag-undeclared-header', `${name} needs ${include(header)}`,
          `${q(name)} is a ${kind} defined in ${q(`<${header}>`)}. Until that header is included, the compiler has never heard of it.`,
          headerAdvice(name, header));
      }
      return hint('diag-undeclared', `${name} is not declared`,
        `The compiler does not know ${q(name)} at this point. Usually it is a typo, a variable declared inside another block (each \`{ }\` is its own scope), or a variable used before its declaration.`,
        'Check the spelling and declare the variable before its first use, in a scope that includes this line.');
    },
  },
  {
    re: /^initialization of incomplete type|^storage size of '(\w+)' isn't known|^variable has incomplete type 'struct (\w+)'|^unknown type size/,
    make: (m, ctx) => {
      const tag = m[2] || ctx.structTag;
      const header = tag ? headerForStruct(tag) : null;
      if (header) {
        return hint('diag-incomplete-struct', `struct ${tag} needs ${include(header)}`,
          `${q(`struct ${tag}`)} is defined in ${q(`<${header}>`)}. Without that header the compiler only knows the name, not the fields or the size, so it cannot create a variable of that type.`,
          `Add ${q(include(header))} at the top of the file.`);
      }
      return hint('diag-incomplete-struct', 'A struct type is not defined here',
        'You declared a variable of a `struct` type whose definition the compiler has not seen, so it does not know its size or fields. ' +
        'For the Linux API this almost always means a missing header: `struct stat` is in `<sys/stat.h>`, `struct sigaction` in `<signal.h>`, ' +
        '`struct sockaddr_in` in `<netinet/in.h>`, `struct sockaddr_un` in `<sys/un.h>`, `struct dirent` in `<dirent.h>`, `struct timespec` in `<time.h>`, `struct pollfd` in `<poll.h>`.',
        'Include the header that defines the struct (its man page says which), and check the spelling of the struct name.');
    },
  },
  {
    re: /^dereferencing (?:incomplete type|pointer to incomplete type) '(?:struct )?(\w+)'|^incomplete definition of type 'struct (\w+)'|^invalid use of undefined type 'struct (\w+)'/,
    make: (m) => {
      const tag = m[1] || m[2] || m[3];
      const header = headerForStruct(tag);
      return hint('diag-incomplete-struct', `struct ${tag} is not defined here`,
        `You use a field of ${q(`struct ${tag}`)}, but the compiler has only seen its name, not its definition.` +
        (header ? ` It is defined in ${q(`<${header}>`)}.` : ' Check the spelling of the struct name.'),
        header ? `Add ${q(include(header))} at the top of the file.` : 'Include the header that defines the struct, or define it before use.');
    },
  },
  {
    re: /^field not found: (\w+)|has no member named '(\w+)'|^no member named '(\w+)' in/,
    make: (m) => hint('diag-no-such-field', `No field named ${m[1] || m[2] || m[3]}`,
      `The struct has no field called ${q(m[1] || m[2] || m[3])}. Linux structs use prefixed names: \`st.st_size\` and \`st.st_mode\` in \`struct stat\`, ` +
      '`sa.sa_handler`, `sa.sa_flags` and `sa.sa_mask` in `struct sigaction`, `addr.sin_family`, `addr.sin_port` and `addr.sin_addr.s_addr` in `struct sockaddr_in`, `ent->d_name` in `struct dirent`.',
      'Check the field name in the man page of the call that fills the struct (for example `man 2 stat`).'),
  },
  {
    re: /makes pointer from integer without a cast|^incompatible integer to pointer conversion|^initialization of '[^']*\*' from 'int'|^(?:assignment|initialization|passing argument \d+ of '\w+') (?:to '[^']*\*' )?from 'int'|makes pointer from integer/,
    make: () => hint('diag-int-to-pointer', 'An integer is used where a pointer is expected',
      'A value of integer type is being stored or passed where the code needs an address. Typical causes: a function that was not declared (so the compiler assumed it returns `int`, as with `malloc()` or `opendir()` without their header), ' +
      'passing a descriptor (`int`) where a `FILE *` or buffer is expected, passing a `char` instead of a `char *`, or forgetting `&` before a variable, as in `read(fd, c, 1)` instead of `read(fd, &c, 1)`. Using the resulting "pointer" will crash.',
      'Fix any implicit-declaration warning first. Otherwise pass an address: an array name, `&variable`, or a real pointer. The kernel needs to know where in memory to read or write.'),
  },
  {
    re: /makes integer from pointer without a cast|^incompatible pointer to integer conversion|from '[^']*\*' makes integer|^(?:assignment|initialization|returning) to '(?:int|long|char|unsigned|short)[^*']*' from '[^']*\*'/,
    make: () => hint('diag-pointer-to-int', 'A pointer is used where an integer is expected',
      'An address is being stored in an integer variable or passed as a number. Typical causes: storing the result of `fopen()` or `opendir()` (pointers) in an `int`, ' +
      'comparing a `char` with a string literal like `"a"` instead of `\'a\'`, or passing a buffer where a size or descriptor is expected (check the argument order: `read(fd, buf, count)`).',
      'Make the variable a pointer of the right type (for example `DIR *d`), use single quotes for characters, and check the order of the arguments in the man page.'),
  },
  {
    re: /^cast between pointer and integer of different size|^cast (?:from|to) pointer (?:to|from) integer of different size/,
    make: () => hint('diag-pointer-int-size', 'A pointer and an integer of different sizes were mixed',
      'On 64-bit Linux pointers are 64 bits but `int` is 32 bits, so converting between them loses half of the address. This warning usually comes with "makes pointer from integer" on the same line, often because a function was not declared and the compiler assumed it returns `int`.',
      'Fix the warning on the same line first (add the missing `#include`, or pass a real pointer). To carry an integer through a `void *` (for example a thread argument), cast through `intptr_t`.'),
  },
  {
    re: /incompatible pointer type|^incompatible pointer types/,
    make: () => hint('diag-incompatible-pointer', 'Pointer types do not match',
      'A pointer to one type is being assigned or passed where a pointer to a different type is expected. ' +
      'In Linux API code the usual cases are: `waitpid(pid, &status, 0)` with `status` not an `int`; a signal handler that is not `void handler(int)` assigned to `sa_handler`; ' +
      'a thread function that is not `void *fn(void *)` passed to `pthread_create()`; `struct sockaddr_in *` passed to `bind()`/`connect()`/`accept()` without the `(struct sockaddr *)` cast; ' +
      '`execvp(file, argv)` with something other than a `char *[]` as argv. The code may compile, but the callee will read the memory as the wrong type.',
      'Make the types match the prototype in the man page: declare `int status`, `void handler(int sig)`, `void *worker(void *arg)`, and cast socket addresses with `(struct sockaddr *)&addr`.'),
  },
  {
    re: /discards (?:qualifiers|'const' qualifier)|discards const qualifier/,
    make: () => hint('diag-discards-const', 'const is being dropped',
      'A pointer to `const` data (data you promised not to modify) is assigned or passed to a pointer that allows modification. ' +
      'A frequent case: passing a `const char *` parameter as the destination of `strcpy()`, `read()` or `memcpy()`, or storing it in a plain `char *`.',
      'Keep the `const` (declare the variable `const char *`), or copy the data into a buffer of your own before modifying it. Do not cast `const` away to silence the warning.'),
  },
  {
    re: /^function might return no value|^control reaches end of non-void function|^non-void function does not return a value/,
    make: () => hint('diag-missing-return', 'A path through the function has no return',
      'The function is declared to return a value, but execution can reach its closing `}` without a `return`. The caller then gets garbage, for example a random value instead of 0 or -1, ' +
      'which the tests see as a wrong result or a bogus file descriptor. A function that ends with a call to `exit()` or `_exit()` without the right header included triggers it too.',
      'Make every path end in a `return` with a value: typically `return 0;` on success at the end, and `return -1;` on each error path.'),
  },
  {
    re: /^void function returns a value|^'return' with a value, in function returning void|^void function '\w+' should not return a value/,
    make: () => hint('diag-void-return-value', 'A void function returns a value',
      'The function is declared `void`, so it cannot return a value, but a `return` statement gives one.',
      'Either change the return type (for example to `int`, as the header declares it), or write just `return;`.'),
  },
  {
    re: /^'return' with no value|^non-void function '\w+' should return a value|^return with no value/,
    make: () => hint('diag-return-no-value', 'return without a value',
      'The function returns a value (it is not `void`), but this `return` gives none, so the caller gets garbage.',
      'Return the documented value, for example `return -1;` on failure (leaving `errno` set) and `return 0;` on success.'),
  },
  {
    re: /^unused variable '(\w+)'/,
    make: ([, name]) => hint('diag-unused-variable', `${name} is never used`,
      `The variable ${q(name)} is declared but never used. Harmless by itself, but often a sign that a value is computed and then forgotten, for example storing a descriptor in one variable and closing another.`,
      'Remove the variable, or use it where you meant to.'),
  },
  {
    re: /^unused parameter '(\w+)'/,
    make: ([, name]) => hint('diag-unused-parameter', `Parameter ${name} is never used`,
      `${q(name)} is a parameter of the function but the body never uses it. In a finished solution every parameter usually matters, so check whether you forgot to use it. ` +
      'Signal handlers and thread functions often legitimately ignore their argument.',
      `Use it, or write ${q(`(void)${name};`)} to say it is intentionally unused.`),
  },
  {
    re: /^unused function '(\w+)'|^'(\w+)' defined but not used/,
    make: (m) => hint('diag-unused-function', `${m[1] || m[2]} is never called`,
      `The static function ${q(m[1] || m[2])} is defined but nothing calls it.`,
      'Call it where you meant to, or remove it.'),
  },
  {
    re: /^include file '([^']+)' not found|^([^\s:]+): No such file or directory|^'([^']+)' file not found/,
    make: (m) => {
      const file = m[1] || m[2] || m[3];
      const local = !file.includes('/') && /\.h$/.test(file) && !SYSTEM_HEADERS.has(file);
      return hint('diag-include-not-found', `Header ${file} not found`,
        `The compiler cannot find ${q(file)}. ` +
        (local ? 'If it is the exercise\'s own header, check the spelling: the name must match the file exactly, and it is included with quotes: `#include "name.h"`. ' :
          'Check the spelling; system headers are included with angle brackets, for example `#include <sys/wait.h>`. '),
        'Fix the file name (the exercise\'s header is listed next to your solution), using `"..."` for the exercise\'s header and `<...>` for system headers.');
    },
  },
  {
    re: /^(?:unresolved reference to|undefined reference to|undefined symbol) '(\w+)'|^Undefined symbols?/,
    make: (m) => {
      const name = m[1];
      if (name === 'main') {
        return hint('diag-undefined-main', 'No main() function',
          'The linker found no `main()`. On the website and with `make test`, `main()` comes from the test file, so this means the test file was not part of the build.',
          'Build with the exercise\'s Makefile (`make test`) rather than compiling your file alone.');
      }
      if (name && /^pthread_/.test(name)) {
        return hint('diag-undefined-symbol', `${name} is not linked`,
          `${q(name + '()')} lives in the threads library, which was not linked.`,
          'Link with `-pthread` (the exercise\'s Makefile already does).');
      }
      return hint('diag-undefined-symbol', name ? `${name} is called but never defined` : 'A function is called but never defined',
        `The code compiled, but when the pieces were linked together nothing defined ${name ? q(name) : 'a called function'}. ` +
        'Usually the function name in your solution differs from the one in the header (a typo, or different capitalization), or a helper is declared but its body was never written.',
        `Make sure your solution defines ${name ? q(name) : 'the function'} with exactly the name and parameters from the exercise header.`);
    },
  },
  {
    re: /^'(\w+)' defined twice|^multiple definition of '(\w+)'|^redefinition of '(\w+)'/,
    make: (m) => {
      const name = m[1] || m[2] || m[3];
      if (name === 'main') {
        return hint('diag-duplicate-main', 'Your solution must not define main()',
          'The test file already has a `main()` that runs the tests. A second `main()` in your solution clashes with it.',
          'Delete `main()` from your solution (or rename it if you used it for your own experiments).');
      }
      return hint('diag-redefinition', `${name} is defined twice`,
        `${q(name)} has two definitions. Each function may be defined only once in a program; a header (\`.h\`) should contain only the declaration (prototype).`,
        `Keep one definition of ${q(name)}. If you copied a helper, rename one copy or make it \`static\`.`);
    },
  },
  {
    re: /^incompatible types for redefinition of '(\w+)'|^conflicting types for '(\w+)'/,
    make: (m) => {
      const name = m[1] || m[2];
      return hint('diag-conflicting-types', `${name} does not match its declaration`,
        `${q(name)} is declared one way (in the exercise header or a system header) and defined another way here: different parameter types, a different number of parameters, or a different return type. ` +
        'If the name is a system call such as `read` or `close`, your own function has the same name as a libc function.',
        'Copy the prototype from the header exactly (including `const` and `*`). For your own helpers, pick a name that is not a libc function.');
    },
  },
  {
    re: /^redeclaration of '(\w+)'|^redefinition of '(\w+)' with a different type/,
    make: (m) => hint('diag-redeclaration', `${m[1] || m[2]} is declared twice`,
      `${q(m[1] || m[2])} is already declared in this scope.`,
      'Remove the second declaration and just assign to the existing variable.'),
  },
  {
    re: /^too few arguments to function|^too few arguments to function call/,
    make: () => hint('diag-too-few-arguments', 'Not enough arguments',
      'The call passes fewer arguments than the function takes. For example `read()` and `write()` take three (descriptor, buffer, count) and `waitpid()` takes three (pid, `&status`, options).',
      'Check the prototype in the man page (`man 2 read`) and pass every argument.'),
  },
  {
    re: /^too many arguments to function|^too many arguments to function call/,
    make: () => hint('diag-too-many-arguments', 'Too many arguments',
      'The call passes more arguments than the function takes. For example `close()` takes only the descriptor, and `pipe()` takes a single array of two ints.',
      'Check the prototype in the man page and remove the extra arguments.'),
  },
  {
    re: /^'([;)\]}:,(])' expected \(got '?(.*?)'?\)$|^expected '([;)\]}:,(])'(?: or '([;)\]}:,(])')?(?: before '([^']*)')?/,
    make: (m, ctx) => {
      const want = m[1] || (m[4] === ';' ? ';' : m[3]);
      const got = m[2] || m[5] || '';
      if (ctx.unknownType) {
        const header = headerForIdentifier(ctx.unknownType);
        return hint('diag-unknown-type', `${ctx.unknownType} is not a known type here`,
          `${q(ctx.unknownType)} is a type defined in ${q(`<${header}>`)}. Without that header the compiler reads it as an ordinary name and then stumbles over what follows.`,
          headerAdvice(ctx.unknownType, header));
      }
      const names = { ';': 'a semicolon', ')': 'a closing parenthesis', ']': 'a closing bracket', '}': 'a closing brace', ':': 'a colon', ',': 'a comma', '(': 'an opening parenthesis' };
      const extra = want === ';' && /^[A-Za-z_]\w*$/.test(got) && got !== 'return' && !/^(if|while|for|else|do|switch)$/.test(got)
        ? ` If the line declares a variable of a Linux type such as \`pid_t\`, \`ssize_t\` or \`DIR\`, the header that defines the type may be missing (the compiler then reads \`${got}\` as unexpected).`
        : '';
      return hint('diag-expected-token', `Expected ${names[want] || q(want)}`,
        `The compiler expected ${names[want] || q(want)}${got ? ` but found ${q(got === '<eof>' ? 'the end of the file' : got)}` : ''}. ` +
        'The mistake is usually just before this point, often at the end of the previous line (a missing `;` or an unbalanced parenthesis or brace).' + extra,
        'Look at the end of the previous statement and count the parentheses and braces.');
    },
  },
  {
    re: /^expression expected before '<eof>'|^unexpected end of file|at end of input$/,
    make: () => hint('diag-unexpected-eof', 'The file ended too early',
      'The compiler reached the end of the file while still inside a function, block, comment or string: a closing `}` (or `*/`) is missing somewhere above.',
      'Check that every `{` has a matching `}`; an editor that highlights matching braces helps. Close comments with `*/`.'),
  },
  {
    re: /^(?:expression expected before|declaration expected|identifier expected|expected expression|expected identifier|expected declaration specifiers|expected .* before|expected (?:expression|identifier) before)/,
    make: () => hint('diag-syntax', 'Syntax error',
      'The code at this point does not form valid C. The real mistake is usually just before: a missing `;`, an extra or missing parenthesis or brace, or an `else` without a matching `if`.',
      'Read the line and the one before it carefully; count parentheses and braces.'),
  },
  {
    re: /^lvalue expected|^lvalue required|^expression is not assignable|^assignment to expression with array type|^array type '[^']*' is not assignable/,
    make: () => hint('diag-lvalue', 'Cannot assign to this',
      'The left side of `=` must be a variable or a memory location. You cannot assign to a constant, to a function call result, or to a whole array (`buf = "text"`).',
      'To fill an array use `memcpy()`/`strcpy()`/`snprintf()`, and check that you did not write `==` as `=` or swap the sides.'),
  },
  {
    re: /^pointer expected|^invalid type argument of (?:unary '\*'|'->')|^indirection requires pointer operand|^member reference type '[^']*' is not a pointer/,
    make: () => hint('diag-pointer-expected', 'This is not a pointer',
      'You used `*x` or `x->field` on something that is not a pointer. For a struct variable (not a pointer) use a dot: `st.st_size`, not `st->st_size`.',
      'Use `.` for struct variables and `->` for pointers to structs; drop the `*` from non-pointers.'),
  },
  {
    re: /^struct or union expected|^request for member '\w+' in something not a structure|is a pointer; (?:did you mean|maybe you meant) to use '->'/,
    make: () => hint('diag-struct-expected', 'This is not a struct',
      'You used `.field` on something that is not a struct. If it is a pointer to a struct (such as `struct dirent *ent` from `readdir()`), use the arrow: `ent->d_name`.',
      'Use `->` with pointers to structs and `.` with struct variables.'),
  },
  {
    re: /^cannot convert '([^']*)' to '([^']*)'|^incompatible type for argument|^passing '[^']*' to parameter of incompatible type/,
    make: (m) => hint('diag-cannot-convert', 'Wrong type of value',
      (m[1] && m[2] && m[2] === m[1] + ' *'
        ? `A ${q(m[1])} was passed where a pointer to it (${q(m[2])}) is needed. Functions such as \`stat()\` and \`sigaction()\` fill in a struct you own, so they need its address. `
        : 'A value of one type is used where a completely different type is needed (for example a struct where a pointer is expected, or a `void` value). ') +
      'Dereferencing a `void *` also gives this error: it has no type to read.',
      'Pass the address with `&` (for example `stat(path, &st)`), or cast a `void *` to the right pointer type before dereferencing it.'),
  },
  {
    re: /^pointer\/integer mismatch in comparison|^comparison between pointer and integer|^comparison of distinct pointer types/,
    make: () => hint('diag-compare-pointer-int', 'Comparing a pointer with an integer',
      'One side of the comparison is a pointer and the other an integer. Common cases: comparing a `char` with `"x"` (a string, which is a pointer) instead of `\'x\'`; ' +
      'checking `mmap()` against `-1` instead of `MAP_FAILED`; or comparing a `FILE *` with a descriptor number.',
      'Use single quotes for characters, compare `mmap()` with `MAP_FAILED` and pointers with `NULL`.'),
  },
  {
    re: /^assignment of read-only (?:location|variable)|^cannot assign to variable '\w+' with const-qualified type|^read-only variable is not assignable/,
    make: () => hint('diag-read-only', 'Writing to something const',
      'The target is declared `const`, so it must not be modified.',
      'Copy it into a non-const variable or buffer first, or remove `const` if you declared it yourself and do need to change it.'),
  },
  {
    re: /^cannot break|^break statement not within loop or switch/,
    make: () => hint('diag-break', '`break` outside a loop',
      '`break` can only appear inside a loop or `switch`.',
      'To leave a function early use `return`.'),
  },
  {
    re: /^cannot continue|^continue statement not within a loop/,
    make: () => hint('diag-continue', '`continue` outside a loop',
      '`continue` can only appear inside a loop.',
      'Move it into the loop, or restructure the code.'),
  },
  {
    re: /^label '(\w+)' used but not defined/,
    make: ([, name]) => hint('diag-missing-label', `goto ${name} has no target`,
      `The code jumps to ${q(name + ':')} but the function has no such label. \`goto cleanup;\` is a fine way to share error handling in C, but the label must exist in the same function.`,
      `Add the label (for example ${q(name + ':')} before the cleanup code) or fix its spelling.`),
  },
  {
    re: /^cannot use local functions|^function definition is not allowed here/,
    make: () => hint('diag-nested-function', 'A function inside a function',
      'C does not allow defining a function inside another function. Often this is really a missing `}` that left the previous function open.',
      'Close the previous function with `}`, and define helpers at file level (before they are used).'),
  },
  {
    re: /^duplicate case value/,
    make: () => hint('diag-duplicate-case', 'The same case twice',
      'Two `case` labels in one `switch` have the same value.',
      'Remove or fix one of them.'),
  },
  {
    re: /^constant expression expected|^case label does not reduce to an integer constant|^expression is not an integer constant expression/,
    make: () => hint('diag-constant-expected', 'A constant is required here',
      'Things like `case` labels and global array sizes must be compile-time constants, not variables.',
      'Use an `if`/`else if` chain to compare with variables.'),
  },
  {
    re: /^missing terminating ["'] character/,
    make: () => hint('diag-unterminated-string', 'A string or character is not closed',
      'A string literal must end with `"` on the same line (and a character literal with `\'`). To put a quote inside a string escape it: `\\"`; a newline is `\\n`.',
      'Add the closing quote.'),
  },
  {
    re: /^invalid operand types for binary operation|^invalid operands to binary/,
    make: () => hint('diag-invalid-operands', 'This operator does not work on these types',
      'For example you cannot add or compare whole structs, or add two pointers.',
      'Operate on the fields (`a.tv_sec - b.tv_sec`), or compare strings with `strcmp()`.'),
  },
  {
    re: /^function pointer expected|^called object (?:type '[^']*' )?is not a function|^called object is not a function/,
    make: () => hint('diag-not-a-function', 'This is not a function',
      'You are calling something that is not a function, often a variable with the same name as a function (for example a variable named `read` or `stat`).',
      'Rename the variable so it does not hide the function.'),
  },
  {
    re: /^declaration of void object|^variable has incomplete type 'void'/,
    make: () => hint('diag-void-object', 'A variable cannot be void',
      '`void` means "no value", so you cannot have a variable of type `void`. A pointer to anything is `void *`.',
      'Give the variable a real type, or make it a `void *`.'),
  },
  {
    re: /^type defaults to int|^type specifier missing, defaults to 'int'/,
    make: () => hint('diag-type-defaults-to-int', 'A declaration without a known type',
      'The compiler found a declaration without a type it recognizes and assumed `int`. Usually the type name (such as `ssize_t`, `pid_t` or `bool`) comes from a header that is not included, so the compiler does not see it as a type.',
      'Include the header that defines the type: `<sys/types.h>` or `<unistd.h>` for `pid_t`/`ssize_t`, `<stdbool.h>` for `bool`, `<stdint.h>` for `uint8_t` and friends.'),
  },
  {
    re: /^invalid number|^invalid suffix "?\w+"? on integer constant|^invalid digit/,
    make: () => hint('diag-invalid-number', 'Invalid number or name',
      'Something that starts with a digit is not a valid number. Names of variables and functions cannot start with a digit (`3x` is invalid, `x3` is fine), and octal numbers such as file modes (`0644`) may only use digits 0 to 7.',
      'Rename the identifier so it starts with a letter or underscore, or fix the number.'),
  },
  {
    re: /^invalid array size|^size of array '\w+' is negative/,
    make: () => hint('diag-array-size', 'Invalid array size',
      'An array needs a positive size.',
      'Check the size expression.'),
  },
  {
    re: /^#error/,
    make: () => hint('diag-error-directive', 'An #error directive stopped the build',
      'The code reached an `#error` line, which stops compilation on purpose.',
      'Read the message; remove the `#error` once the condition it guards is fixed.'),
  },
  {
    re: /^format '[^']*' expects argument of type|^format specifies type/,
    make: () => hint('diag-format', 'printf format does not match the argument',
      'The `%` conversion does not match the type of the argument: `%d` is for `int`, `%ld` for `long`, `%zd` for `ssize_t`, `%zu` for `size_t`, `%s` for a `char *` string.',
      'Use the conversion that matches the argument\'s type, or cast the argument (for example `(long)pid` with `%ld`).'),
  },
  {
    re: /^comparison of integers of different signs|^comparison of integer expressions of different signedness/,
    make: () => hint('diag-sign-compare', 'Signed and unsigned in one comparison',
      'One side is signed (like `ssize_t` from `read()`, which can be -1) and the other unsigned (like `size_t`). The signed value is converted to unsigned, so -1 becomes a huge number and the comparison gives the wrong answer.',
      'Check for -1 first, then cast the non-negative count: `if (n == -1) ...; if ((size_t)n < len) ...`.'),
  },
  {
    re: /^suggest parentheses around assignment used as truth value|^using the result of an assignment as a condition without parentheses/,
    make: () => hint('diag-assignment-condition', 'Assignment used as a condition',
      'A condition contains `=` (assignment) where `==` (comparison) was probably meant. `if (fd = -1)` sets `fd` to -1 and is always true.',
      'Use `==` to compare. If the assignment is intentional, wrap it and compare explicitly: `if ((fd = open(path, O_RDONLY)) == -1)`.'),
  },
  {
    re: /may be used uninitialized|is uninitialized when used|^variable '(\w+)' is uninitialized/,
    make: () => hint('diag-uninitialized', 'A variable may be used before it gets a value',
      'Local variables in C start with garbage. On some path this variable is read before anything was stored in it, for example a descriptor that is closed on an error path before `open()` was called, or a length passed to `accept()`.',
      'Give it a value when you declare it (for example `int fd = -1;`), and initialize length arguments: `socklen_t len = sizeof addr;`.'),
  },
  {
    re: /ignoring return value of '(\w+)'/,
    make: ([, name]) => hint('diag-ignored-return', `The result of ${name}() is ignored`,
      `${q(name + '()')} reports failures (and for \`read()\`/\`write()\` the number of bytes actually transferred) through its return value. Ignoring it means you never notice errors or short transfers.`,
      'Store the result and check it: `-1` means failure with `errno` set.'),
  },
];

const normalize = (message) => String(message ?? '')
  .replace(/[\u2018\u2019\u201c\u201d`]/g, "'")
  .replace(/\s*\[-W[\w=-]+\]\s*$/, '')
  .trim();

/**
 * Explain a compiler message (TinyCC, gcc or clang wording), or return null
 * when there is nothing more useful to say than the message itself.
 *
 * `context` may carry details recovered from the source:
 *   structTag   the tag of a `struct X` declared on that line
 *   unknownType a Linux type name used on that line whose header is missing
 *   includes    the headers the file includes (['unistd.h', ...])
 *   gnuSource   'early' or 'late' when the file defines _GNU_SOURCE before
 *               or after its first #include
 */
export function explainDiagnostic(message, context = {}) {
  const text = normalize(message);
  if (!text) return null;
  for (const entry of DIAGNOSTICS) {
    const m = text.match(entry.re);
    if (m) return entry.make(m, context || {});
  }
  return null;
}
