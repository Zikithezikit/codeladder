# A Counter Shared Between Processes

Build a counter that several processes update at the same time without losing a single update. You will put it in shared memory with `mmap` and protect it with a semaphore that works across processes.

## Instructions

```c
struct counter {
    sem_t lock;  /* process-shared semaphore used as a lock: 1 = free, 0 = taken */
    long value;  /* protected by lock */
};

struct counter *counter_create(void);
int counter_add(struct counter *c, long delta);
int counter_destroy(struct counter *c);
```

`counter_create` allocates a `struct counter` with `mmap`, using `PROT_READ | PROT_WRITE` and `MAP_SHARED | MAP_ANONYMOUS` (pass `-1` as the file descriptor and `0` as the offset). It initializes the lock with `sem_init(&c->lock, 1, 1)`, sets `value` to `0`, and returns the counter. On failure it returns `NULL`, with `errno` set by the call that failed (check `mmap`'s result against `MAP_FAILED`, not `NULL`).

`counter_add` takes the lock with `sem_wait`, adds `delta` to `value`, and releases the lock with `sem_post`. If `sem_wait` fails with `EINTR` (a signal arrived while waiting), try again. Return `0` on success, `-1` with `errno` set on failure.

`counter_destroy` destroys the lock with `sem_destroy` and removes the mapping with `munmap`. Return `0` on success, `-1` with `errno` set on failure.

The tests fork children that call `counter_add` thousands of times at once and check that the total is exact. They also check that the memory really is shared, that the lock starts free and is always released, that `counter_add` waits while another process holds the lock and keeps waiting when a signal interrupts it, that `counter_create` returns `NULL` with `errno` set to `ENOMEM` when `mmap` fails, and that `counter_destroy` unmaps the counter.

## Things to know

- After `fork`, the child gets a **copy** of the parent's memory: what it writes to ordinary variables, `malloc`ed memory or a `MAP_PRIVATE` mapping, the parent never sees. Only a `MAP_SHARED` mapping created before the `fork` is the same memory in both.
- `c->value += delta` is three steps: load, add, store. If two processes interleave them, one update is lost. The lock makes the three steps happen as one.
- A semaphore with value 1 works as a lock: `sem_wait` takes it (1 to 0, or sleeps while it is 0), `sem_post` gives it back (0 to 1, waking a waiter).
- The second argument of `sem_init` must be `1` for a semaphore shared between processes. With `0` it may seem to work, but a process sleeping in `sem_wait` can miss the wake-up from another process. The semaphore must also live in the shared mapping itself.
- `sem_init`, `sem_wait`, `sem_post` and `sem_destroy` return `-1` and set `errno` on failure, like system calls. (`pthread_*` functions, which you will meet later, return an error number instead.)
- No System V IPC (`shmget`, `semget`) here: shared anonymous mappings are simpler, and the guest kernel does not have System V IPC anyway.

## Useful man pages

`man 2 mmap`, `man 2 munmap`, `man 3 sem_init`, `man 3 sem_wait`, `man 3 sem_post`, `man 7 sem_overview`
