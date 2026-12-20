// Which header declares what: functions, macros, constants, types and
// struct tags a student is likely to use in the Linux API exercises.
//
// Used by the compile-error hints ("implicit declaration of function
// 'open'" -> add `#include <fcntl.h>`) and by the lint rules.

const FUNCTIONS = {};
const IDENTIFIERS = {};
const STRUCTS = {};

function fns(header, names) {
  for (const n of names.trim().split(/\s+/)) FUNCTIONS[n] = header;
}
function ids(header, names) {
  for (const n of names.trim().split(/\s+/)) IDENTIFIERS[n] = header;
}
function structs(header, names) {
  for (const n of names.trim().split(/\s+/)) STRUCTS[n] = header;
}

// ---------------------------------------------------------------- functions

fns('unistd.h', `
  read write close lseek pread pwrite pipe pipe2 fork vfork dup dup2 dup3 _exit
  execv execve execvp execvpe execl execlp execle fexecve getpid getppid getuid geteuid
  getgid getegid setuid setgid getpgrp getpgid setpgid setsid getsid sleep usleep alarm
  pause unlink unlinkat rmdir chdir fchdir getcwd access faccessat link linkat symlink
  symlinkat readlink readlinkat isatty ttyname sysconf pathconf fsync fdatasync sync
  truncate ftruncate chown fchown lchown gethostname getopt nice tcgetpgrp tcsetpgrp
  getpagesize brk sbrk syscall
`);
fns('fcntl.h', 'open openat creat fcntl posix_fallocate posix_fadvise splice tee');
fns('sys/wait.h', `
  wait waitpid waitid wait3 wait4
  WIFEXITED WEXITSTATUS WIFSIGNALED WTERMSIG WIFSTOPPED WSTOPSIG WIFCONTINUED WCOREDUMP
`);
fns('sys/stat.h', `
  stat fstat lstat fstatat mkdir mkdirat mkfifo mkfifoat mknod chmod fchmod fchmodat umask
  futimens utimensat
  S_ISDIR S_ISREG S_ISLNK S_ISFIFO S_ISCHR S_ISBLK S_ISSOCK
`);
fns('dirent.h', 'opendir fdopendir readdir readdir_r closedir rewinddir dirfd scandir alphasort seekdir telldir');
fns('signal.h', `
  signal sigaction kill killpg raise sigemptyset sigfillset sigaddset sigdelset sigismember
  sigprocmask sigsuspend sigwait sigwaitinfo sigtimedwait sigpending sigqueue psignal
  pthread_kill pthread_sigmask
`);
fns('pthread.h', `
  pthread_create pthread_join pthread_detach pthread_exit pthread_self pthread_equal
  pthread_cancel pthread_once pthread_attr_init pthread_attr_destroy
  pthread_attr_setdetachstate pthread_attr_setstacksize
  pthread_mutex_init pthread_mutex_destroy pthread_mutex_lock pthread_mutex_trylock
  pthread_mutex_unlock pthread_mutexattr_init pthread_mutexattr_settype
  pthread_mutexattr_destroy pthread_cond_init pthread_cond_destroy pthread_cond_wait
  pthread_cond_timedwait pthread_cond_signal pthread_cond_broadcast
  pthread_rwlock_init pthread_rwlock_rdlock pthread_rwlock_wrlock pthread_rwlock_unlock
  pthread_rwlock_destroy pthread_key_create pthread_getspecific pthread_setspecific
  pthread_barrier_init pthread_barrier_wait pthread_barrier_destroy
  pthread_spin_init pthread_spin_lock pthread_spin_unlock pthread_spin_destroy
`);
fns('sys/socket.h', `
  socket socketpair bind listen accept accept4 connect send recv sendto recvfrom sendmsg
  recvmsg shutdown setsockopt getsockopt getsockname getpeername
`);
fns('arpa/inet.h', 'htons htonl ntohs ntohl inet_pton inet_ntop inet_addr inet_aton inet_ntoa');
fns('netdb.h', 'getaddrinfo freeaddrinfo gai_strerror getnameinfo gethostbyname');
fns('sys/mman.h', 'mmap munmap mprotect msync madvise mlock munlock shm_open shm_unlink mremap');
fns('poll.h', 'poll ppoll');
fns('sys/select.h', 'select pselect FD_ZERO FD_SET FD_CLR FD_ISSET');
fns('sys/epoll.h', 'epoll_create epoll_create1 epoll_ctl epoll_wait epoll_pwait');
fns('sys/eventfd.h', 'eventfd eventfd_read eventfd_write');
fns('sys/timerfd.h', 'timerfd_create timerfd_settime timerfd_gettime');
fns('sys/signalfd.h', 'signalfd');
fns('sys/uio.h', 'readv writev preadv pwritev');
fns('sys/sendfile.h', 'sendfile');
fns('sys/ioctl.h', 'ioctl');
fns('sys/time.h', 'gettimeofday setitimer getitimer');
fns('sys/resource.h', 'getrlimit setrlimit getrusage getpriority setpriority');
fns('sys/prctl.h', 'prctl');
fns('sys/utsname.h', 'uname');
fns('sched.h', 'sched_yield sched_getaffinity sched_setaffinity');
fns('semaphore.h', 'sem_init sem_destroy sem_wait sem_trywait sem_timedwait sem_post sem_getvalue sem_open sem_close sem_unlink');
fns('time.h', 'time clock clock_gettime clock_settime clock_getres nanosleep localtime localtime_r gmtime gmtime_r mktime strftime difftime ctime asctime timer_create timer_settime timer_delete');
fns('string.h', `
  strerror strerror_r strsignal strlen strnlen strcpy strncpy strcat strncat strcmp strncmp
  strcoll strchr strrchr strstr strdup strndup strtok strtok_r strspn strcspn strpbrk
  memcpy memmove memset memcmp memchr memrchr memmem stpcpy stpncpy strsep
`);
fns('strings.h', 'strcasecmp strncasecmp bzero bcopy index rindex ffs');
fns('stdlib.h', `
  malloc calloc realloc reallocarray free exit _Exit atexit abort atoi atol atoll atof
  strtol strtoul strtoll strtoull strtod strtof getenv setenv unsetenv putenv clearenv
  qsort bsearch abs labs llabs div rand srand random srandom mkstemp mkdtemp mktemp
  system realpath posix_memalign aligned_alloc
`);
fns('stdio.h', `
  printf fprintf sprintf snprintf dprintf vprintf vfprintf vsprintf vsnprintf vdprintf
  puts fputs putchar fputc putc getchar fgetc getc fgets gets fopen fdopen freopen fclose
  fflush fread fwrite fseek fseeko ftell ftello rewind perror rename renameat remove
  sscanf scanf fscanf getline getdelim fileno popen pclose setvbuf setbuf setlinebuf
  tmpfile feof ferror clearerr ungetc fmemopen open_memstream
`);
fns('ctype.h', 'isdigit isalpha isspace isupper islower isalnum isprint ispunct isxdigit iscntrl isgraph isblank toupper tolower');
fns('assert.h', 'assert');
fns('libgen.h', 'basename dirname');
fns('errno.h', 'errno');
fns('stdatomic.h', `
  atomic_load atomic_store atomic_exchange atomic_fetch_add atomic_fetch_sub
  atomic_fetch_or atomic_fetch_and atomic_compare_exchange_strong
  atomic_compare_exchange_weak atomic_init atomic_thread_fence
`);
fns('math.h', 'sqrt pow fabs floor ceil round trunc fmod log log2 log10 exp');
fns('stdarg.h', 'va_start va_arg va_end va_copy');
fns('termios.h', 'tcgetattr tcsetattr cfmakeraw');
fns('pwd.h', 'getpwnam getpwuid');
fns('grp.h', 'getgrnam getgrgid');
fns('spawn.h', 'posix_spawn posix_spawnp');

// ------------------------------------------- constants, macros and types

ids('fcntl.h', `
  O_RDONLY O_WRONLY O_RDWR O_CREAT O_EXCL O_TRUNC O_APPEND O_NONBLOCK O_CLOEXEC
  O_DIRECTORY O_NOFOLLOW O_SYNC O_DSYNC O_TMPFILE O_PATH O_NOCTTY O_ACCMODE
  F_GETFL F_SETFL F_GETFD F_SETFD F_DUPFD F_DUPFD_CLOEXEC FD_CLOEXEC F_SETLK F_SETLKW
  F_GETLK F_RDLCK F_WRLCK F_UNLCK AT_FDCWD AT_REMOVEDIR AT_SYMLINK_NOFOLLOW
`);
ids('errno.h', `
  errno EPERM ENOENT ESRCH EINTR EIO ENXIO E2BIG ENOEXEC EBADF ECHILD EAGAIN EWOULDBLOCK
  ENOMEM EACCES EFAULT EBUSY EEXIST EXDEV ENODEV ENOTDIR EISDIR EINVAL ENFILE EMFILE
  ENOTTY ETXTBSY EFBIG ENOSPC ESPIPE EROFS EMLINK EPIPE EDOM ERANGE EDEADLK ENAMETOOLONG
  ENOLCK ENOSYS ENOTEMPTY ELOOP EOVERFLOW ENOTSOCK EDESTADDRREQ EMSGSIZE EPROTOTYPE
  ENOPROTOOPT EPROTONOSUPPORT EOPNOTSUPP ENOTSUP EAFNOSUPPORT EADDRINUSE EADDRNOTAVAIL
  ENETDOWN ENETUNREACH ECONNABORTED ECONNRESET ENOBUFS EISCONN ENOTCONN ETIMEDOUT
  ECONNREFUSED EHOSTUNREACH EALREADY EINPROGRESS ECANCELED EILSEQ
`);
ids('signal.h', `
  SIGHUP SIGINT SIGQUIT SIGILL SIGTRAP SIGABRT SIGBUS SIGFPE SIGKILL SIGUSR1 SIGSEGV
  SIGUSR2 SIGPIPE SIGALRM SIGTERM SIGSTKFLT SIGCHLD SIGCONT SIGSTOP SIGTSTP SIGTTIN
  SIGTTOU SIGURG SIGXCPU SIGXFSZ SIGVTALRM SIGPROF SIGWINCH SIGIO SIGPWR SIGSYS SIGRTMIN
  SIGRTMAX SIG_IGN SIG_DFL SIG_ERR SIG_BLOCK SIG_UNBLOCK SIG_SETMASK SA_RESTART
  SA_SIGINFO SA_NOCLDWAIT SA_NOCLDSTOP SA_RESETHAND SA_NODEFER SA_ONSTACK
  sig_atomic_t sigset_t siginfo_t sighandler_t NSIG
`);
ids('unistd.h', `
  STDIN_FILENO STDOUT_FILENO STDERR_FILENO R_OK W_OK X_OK F_OK _SC_PAGESIZE
  _SC_PAGE_SIZE _SC_OPEN_MAX _SC_NPROCESSORS_ONLN _SC_CLK_TCK
`);
ids('sys/types.h', 'pid_t ssize_t off_t mode_t uid_t gid_t ino_t dev_t nlink_t blksize_t blkcnt_t id_t key_t');
ids('sys/wait.h', 'WNOHANG WUNTRACED WCONTINUED WEXITED WSTOPPED WNOWAIT P_PID P_ALL P_PGID');
ids('sys/stat.h', `
  S_IRUSR S_IWUSR S_IXUSR S_IRWXU S_IRGRP S_IWGRP S_IXGRP S_IRWXG S_IROTH S_IWOTH S_IXOTH
  S_IRWXO S_ISUID S_ISGID S_ISVTX S_IFMT S_IFDIR S_IFREG S_IFLNK S_IFIFO S_IFCHR S_IFBLK
  S_IFSOCK
`);
ids('dirent.h', 'DIR DT_DIR DT_REG DT_LNK DT_FIFO DT_SOCK DT_CHR DT_BLK DT_UNKNOWN');
ids('sys/socket.h', `
  AF_INET AF_INET6 AF_UNIX AF_LOCAL AF_UNSPEC PF_INET PF_UNIX PF_LOCAL SOCK_STREAM
  SOCK_DGRAM SOCK_SEQPACKET SOCK_RAW SOCK_NONBLOCK SOCK_CLOEXEC SOL_SOCKET SO_REUSEADDR
  SO_REUSEPORT SO_KEEPALIVE SO_RCVBUF SO_SNDBUF SO_RCVTIMEO SO_SNDTIMEO SO_ERROR
  SOMAXCONN SHUT_RD SHUT_WR SHUT_RDWR MSG_NOSIGNAL MSG_PEEK MSG_DONTWAIT MSG_WAITALL
  socklen_t sa_family_t
`);
ids('netinet/in.h', `
  INADDR_ANY INADDR_LOOPBACK INADDR_NONE IPPROTO_TCP IPPROTO_UDP IPPROTO_IP in_addr_t
  in_port_t INET_ADDRSTRLEN INET6_ADDRSTRLEN
`);
ids('netinet/tcp.h', 'TCP_NODELAY');
ids('sys/mman.h', `
  PROT_READ PROT_WRITE PROT_EXEC PROT_NONE MAP_SHARED MAP_PRIVATE MAP_ANONYMOUS MAP_ANON
  MAP_FAILED MAP_FIXED MS_SYNC MS_ASYNC
`);
ids('poll.h', 'POLLIN POLLOUT POLLERR POLLHUP POLLNVAL POLLPRI POLLRDHUP nfds_t');
ids('sys/select.h', 'fd_set FD_SETSIZE');
ids('sys/epoll.h', 'EPOLLIN EPOLLOUT EPOLLERR EPOLLHUP EPOLLET EPOLLONESHOT EPOLL_CTL_ADD EPOLL_CTL_MOD EPOLL_CTL_DEL EPOLL_CLOEXEC');
ids('sys/eventfd.h', 'EFD_CLOEXEC EFD_NONBLOCK EFD_SEMAPHORE eventfd_t');
ids('sys/timerfd.h', 'TFD_CLOEXEC TFD_NONBLOCK TFD_TIMER_ABSTIME');
ids('sys/signalfd.h', 'SFD_CLOEXEC SFD_NONBLOCK');
ids('pthread.h', `
  pthread_t pthread_attr_t pthread_mutex_t pthread_mutexattr_t pthread_cond_t
  pthread_condattr_t pthread_rwlock_t pthread_key_t pthread_once_t pthread_barrier_t
  pthread_spinlock_t PTHREAD_MUTEX_INITIALIZER PTHREAD_COND_INITIALIZER
  PTHREAD_RWLOCK_INITIALIZER PTHREAD_ONCE_INIT PTHREAD_CREATE_DETACHED
  PTHREAD_CREATE_JOINABLE PTHREAD_MUTEX_RECURSIVE PTHREAD_MUTEX_ERRORCHECK
  PTHREAD_BARRIER_SERIAL_THREAD PTHREAD_CANCELED
`);
ids('semaphore.h', 'sem_t SEM_FAILED');
ids('stdlib.h', 'EXIT_SUCCESS EXIT_FAILURE RAND_MAX');
ids('stdio.h', 'FILE EOF BUFSIZ stdin stdout stderr SEEK_SET SEEK_CUR SEEK_END _IONBF _IOLBF _IOFBF');
ids('stddef.h', 'NULL size_t ptrdiff_t offsetof');
ids('stdbool.h', 'bool true false');
ids('stdint.h', `
  int8_t uint8_t int16_t uint16_t int32_t uint32_t int64_t uint64_t intptr_t uintptr_t
  intmax_t uintmax_t INT32_MAX INT32_MIN UINT32_MAX INT64_MAX INT64_MIN UINT64_MAX SIZE_MAX
`);
ids('limits.h', `
  INT_MAX INT_MIN UINT_MAX LONG_MAX LONG_MIN ULONG_MAX LLONG_MAX LLONG_MIN CHAR_BIT
  SSIZE_MAX PATH_MAX NAME_MAX PIPE_BUF
`);
ids('time.h', 'CLOCK_MONOTONIC CLOCK_REALTIME CLOCK_PROCESS_CPUTIME_ID time_t clockid_t timer_t CLOCKS_PER_SEC');
ids('sys/time.h', 'ITIMER_REAL ITIMER_VIRTUAL ITIMER_PROF');
ids('sys/resource.h', 'RLIMIT_NOFILE RLIMIT_NPROC RLIMIT_AS RLIMIT_CPU RLIMIT_FSIZE RLIMIT_CORE RLIM_INFINITY rlim_t RUSAGE_SELF RUSAGE_CHILDREN');
ids('stdatomic.h', `
  atomic_int atomic_uint atomic_long atomic_ulong atomic_bool atomic_size_t atomic_flag
  memory_order_relaxed memory_order_acquire memory_order_release memory_order_seq_cst
  ATOMIC_FLAG_INIT
`);

// ------------------------------------------------------------ struct tags

structs('sys/stat.h', 'stat');
structs('signal.h', 'sigaction sigevent');
structs('sys/socket.h', 'sockaddr sockaddr_storage msghdr cmsghdr linger');
structs('netinet/in.h', 'sockaddr_in sockaddr_in6 in_addr in6_addr');
structs('sys/un.h', 'sockaddr_un');
structs('netdb.h', 'addrinfo hostent');
structs('dirent.h', 'dirent');
structs('time.h', 'timespec tm itimerspec');
structs('sys/time.h', 'timeval itimerval timezone');
structs('poll.h', 'pollfd');
structs('sys/epoll.h', 'epoll_event');
structs('sys/uio.h', 'iovec');
structs('sys/resource.h', 'rlimit rusage');
structs('fcntl.h', 'flock');
structs('sys/utsname.h', 'utsname');
structs('sys/signalfd.h', 'signalfd_siginfo');
structs('termios.h', 'termios');
structs('pwd.h', 'passwd');

// Headers that also declare a name, so a hint can accept them too.
const ALSO = {
  NULL: ['stdio.h', 'stdlib.h', 'string.h', 'unistd.h'],
  size_t: ['stdio.h', 'stdlib.h', 'string.h', 'unistd.h', 'sys/types.h'],
  ssize_t: ['unistd.h', 'stdio.h'],
  pid_t: ['unistd.h', 'signal.h', 'sys/wait.h'],
  off_t: ['unistd.h', 'fcntl.h', 'stdio.h'],
  mode_t: ['sys/stat.h', 'fcntl.h'],
  SEEK_SET: ['unistd.h'],
  SEEK_CUR: ['unistd.h'],
  SEEK_END: ['unistd.h'],
  basename: ['string.h'],
};

// Names the C library declares only when `_GNU_SOURCE` is defined before the
// first #include (glibc, and musl for some of them): Linux extensions.
const GNU_ONLY = new Set(`
  pipe2 dup3 accept4 execvpe ppoll memrchr mremap splice tee sched_getaffinity
  sched_setaffinity sighandler_t O_PATH O_TMPFILE POLLRDHUP
`.trim().split(/\s+/));

/** Does `name` need `#define _GNU_SOURCE` before the first #include? */
export function needsGnuSource(name) {
  return GNU_ONLY.has(name);
}

/** Header (without <>) that declares the function `name`, or null. */
export function headerForFunction(name) {
  if (Object.prototype.hasOwnProperty.call(FUNCTIONS, name)) return FUNCTIONS[name];
  if (/^pthread_/.test(name)) return 'pthread.h';
  return null;
}

/** Header that declares the identifier (macro, constant, variable or type) `name`, or null. */
export function headerForIdentifier(name) {
  if (Object.prototype.hasOwnProperty.call(IDENTIFIERS, name)) return IDENTIFIERS[name];
  if (Object.prototype.hasOwnProperty.call(FUNCTIONS, name)) return FUNCTIONS[name];
  if (/^O_[A-Z]+$/.test(name)) return 'fcntl.h';
  if (/^SIG[A-Z0-9]+$/.test(name) || /^SA_[A-Z]+$/.test(name)) return 'signal.h';
  if (/^pthread_\w+_t$/.test(name) || /^PTHREAD_[A-Z_]+$/.test(name)) return 'pthread.h';
  if (/^S_I[A-Z]+$/.test(name)) return 'sys/stat.h';
  if (/^(AF|PF|SOCK|SO|SOL|MSG|SHUT)_[A-Z0-9_]+$/.test(name)) return 'sys/socket.h';
  if (/^(PROT|MAP)_[A-Z_]+$/.test(name)) return 'sys/mman.h';
  if (/^POLL[A-Z]+$/.test(name)) return 'poll.h';
  if (/^EPOLL[A-Z_]+$/.test(name)) return 'sys/epoll.h';
  return null;
}

/** Header that defines `struct <tag>`, or null. */
export function headerForStruct(tag) {
  return Object.prototype.hasOwnProperty.call(STRUCTS, tag) ? STRUCTS[tag] : null;
}

/** Other headers that are also fine for `name` (e.g. NULL is in stdio.h too). */
export function alternativeHeaders(name) {
  return ALSO[name] ? [...ALSO[name]] : [];
}
