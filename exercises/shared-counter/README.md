# A Counter Shared Between Processes

Build a counter that several processes update at the same time without losing a single update. You will put it in shared memory with `mmap` and protect it with a semaphore that works across processes.

## In this lesson

- Why a child made by `fork` gets a copy of its parent's memory, not the same memory
- Mapping memory with `mmap`, and what `MAP_SHARED | MAP_ANONYMOUS` changes
- Lost updates: why `value += delta` is not safe when two processes do it
- A semaphore used as a lock: `sem_init`, `sem_wait` and `sem_post`
- Cleaning up with `sem_destroy` and `munmap`, and waiting again after `EINTR`

## After fork, memory is a copy

Pipes and FIFOs move bytes from one process to another through the kernel: one side calls `write`, the other calls `read`. Memory works differently. After `fork`, the child has its own copy of everything the parent had: globals, the stack, `malloc`ed blocks. When the child changes a variable, it changes its copy, and the parent never sees it.

```flow
[parent: x = 0] --fork() copies--> [child: x = 0]
[child sets x = 1] --parent still sees--> [x = 0]
```

The kernel can hand out the same memory to both processes, but you have to ask for it, and you have to ask **before** the `fork`. Memory you map with `MAP_SHARED` stays the same pages in the parent and in every child forked afterward:

```flow
[parent] <--same pages--> {shared mapping} <--same pages--> [child]
```

## Mapping memory with mmap

`mmap` puts a new region of memory into your address space and returns its address. Think of it as a lower-level `malloc`: you say how big and what kind, and the kernel says where.

```call
m = mmap(NULL, n, prot, flags, -1, 0)
m: the address of the new memory, or `MAP_FAILED` with `errno` set
NULL: no preferred address: let the kernel choose
n: how many bytes; the kernel rounds up to whole pages
prot: what you may do with the memory
flags: shared or private, and what backs it
-1: no file descriptor: nothing backs it
0: the offset into the file; must be `0` here
```

The same call can map a file into memory. Here you want plain memory with no file behind it, so the descriptor is `-1` and the offset `0`. Two arguments describe the memory:

```call
prot = PROT_READ | PROT_WRITE
PROT_READ: you may read the memory
PROT_WRITE: you may write it
```

```call
flags = MAP_SHARED | MAP_ANONYMOUS
MAP_SHARED: children forked later share it
MAP_ANONYMOUS: no file behind it; starts zeroed
```

`MAP_PRIVATE` is the other choice: a private mapping is copied by `fork` like any other memory. You pick one of the two.

Watch the error value. On failure `mmap` returns `MAP_FAILED`, which is `(void *) -1`, not `NULL`. A check for `NULL` lets the program carry on and crash on the first access. If no room is left for the mapping, or a limit on the address space forbids it, `mmap` fails with `ENOMEM`.

When you are done, `munmap(m, n)` removes the mapping. Pass the same length you mapped. Using the address afterward is an error, just like using memory after `free`.

## Lost updates

Now two processes share a `long`. Both run `value += 1`. That line looks like one step, but the processor does three: load `value` into a register, add one, store it back. If the kernel switches from one process to the other between those steps, the two interleave:

```flow
[A loads 5] --> [B loads 5] --> [A stores 6] --> [B stores 6]
```

Two additions happened and the value went up by one. Nothing failed; one update is simply gone. With thousands of additions in four processes, the total comes out short by a different amount each run. On one CPU it happens rarely, which makes it worse: the bug hides until it matters.

The cure is to let only one process at a time run the load, add and store. That needs a lock that every process can see.

## A semaphore as a lock

A semaphore is a counter that never goes below zero, with two operations. `sem_wait` takes one: if the count is above zero it goes down by one and the call returns; if it is zero the caller sleeps until it is not. `sem_post` gives one back: the count goes up by one, and a sleeping waiter wakes.

Start the count at `1` and you have a lock. `1` means free, `0` means taken:

```flow
[sem_wait(): 1 to 0] --> {add to value} --> [sem_post(): 0 to 1]
[another sem_wait()] --sleeps until the post--> [its turn]
```

A semaphore of type `sem_t` lives in ordinary memory, and you set it up with `sem_init`:

```call
r = sem_init(sem, pshared, value)
r: `0`, or `-1` with `errno` set
sem: the `sem_t` to set up
pshared: `1` if several processes use it
value: the starting count: `1` for a free lock
```

Two things make it work between processes. The `sem_t` itself must sit inside the shared mapping, or each process would have its own copy and lock only itself. And `pshared` must be `1`. When the count is zero, the waiter sleeps in the kernel, and `pshared` tells the kernel that a `sem_post` in a different process is allowed to wake it.

`sem_destroy(sem)` ends the semaphore's life. Call it once, when no process waits on it any more, and before the memory it lives in goes away.

## Demo: a child fills a table for its parent

This program shares a table between a parent and its child. The child fills it with square numbers, and the parent prints them. A semaphore here is not a lock: it starts at `0` and works as a "ready" signal. The parent sleeps on it until the child posts.

```c squares.c
#include <semaphore.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>

struct table {
    sem_t ready;  /* 0 until the child has filled sq */
    long sq[];    /* n entries follow the semaphore */
};

int main(int argc, char *argv[]) {
    long n = argc > 1 ? atol(argv[1]) : 6;
    size_t len = sizeof(struct table) + n * sizeof(long);
    int prot = PROT_READ | PROT_WRITE;
    int flags = MAP_SHARED | MAP_ANONYMOUS;
    int plain = 0;  /* ordinary memory: fork copies it */

    struct table *t = mmap(NULL, len, prot, flags, -1, 0);
    if (t == MAP_FAILED) {
        perror("squares: mmap");
        return 1;
    }
    sem_init(&t->ready, 1, 0);
    pid_t pid = fork();
    if (pid == 0) {
        for (long i = 0; i < n; i++)
            t->sq[i] = i * i;
        plain = 1;
        sem_post(&t->ready);
        _exit(0);
    }
    if (pid == -1 || sem_wait(&t->ready) == -1) {
        perror("squares");
        return 1;
    }
    for (long i = 0; i < n; i++)
        printf("%ld ", t->sq[i]);
    printf("\nplain = %d\n", plain);
    wait(NULL);
    sem_destroy(&t->ready);
    munmap(t, len);
    return 0;
}
```

1. `struct table` puts the semaphore and the data in one block, so a single mapping holds both. `len` is the size of that block for `n` entries.
2. The `mmap` call asks for `len` bytes of shared, anonymous, readable and writable memory. The result is compared with `MAP_FAILED`.
3. `sem_init(&t->ready, 1, 0)` sets up the semaphore inside the mapping, shared between processes, with a count of `0`: not ready yet.
4. The mapping exists before `fork`, so the child's `t` points at the same pages as the parent's. The child also sets `plain`, an ordinary variable, to show the difference.
5. The child's `sem_post` raises the count to `1` and wakes the parent, which has been sleeping in `sem_wait`. The child ends with `_exit`, as in the pipe lessons.
6. The parent prints the table, then reaps the child, destroys the semaphore and unmaps the memory, in that order: the semaphore must go before the memory it lives in.

Compile it and run it. Then ask for a table far bigger than the address space, and finally build a copy with `MAP_PRIVATE` instead of `MAP_SHARED`:

```console
$ gcc -Wall -Wextra -o squares squares.c
$ ./squares
0 1 4 9 16 25 
plain = 0
$ ./squares 10
0 1 4 9 16 25 36 49 64 81 
plain = 0
$ ./squares 100000000000000
squares: mmap: Cannot allocate memory
$ sed 's/MAP_SHARED/MAP_PRIVATE/' squares.c > private.c
$ gcc -Wall -Wextra -o private private.c
$ timeout 2 ./private
Terminated
$ echo $?
143
```

The parent sees every square the child wrote, but `plain` is still `0`: that variable was copied. A request for 800 TB fails with `ENOMEM`. The private version hangs until `timeout` kills it with `SIGTERM` (`Terminated`, status `143` = `128 + 15`; GNU `timeout` prints nothing and reports `124` instead unless you add `--preserve-status`). Its child posted to its own copy of the semaphore, so nothing ever woke the parent.

## Interrupted waits

A process sleeping in `sem_wait` can be interrupted by a signal. If a signal handler runs while it waits, `sem_wait` can give up and return `-1` with `errno` set to `EINTR`. That is not a real failure: the lock was never taken, and the right response is to call `sem_wait` again. Any other `errno` is a real error to pass on.

Whether it gives up depends on how the handler was installed. The next unit is about signals, where you will install such handlers yourself.

## Your turn

```c
struct counter {
    sem_t lock;  /* process-shared semaphore used as a lock: 1 = free, 0 = taken */
    long value;  /* protected by lock */
};

struct counter *counter_create(void);
int counter_add(struct counter *c, long delta);
int counter_destroy(struct counter *c);
```

- `counter_create` allocates a `struct counter` with `mmap`, using `PROT_READ | PROT_WRITE` and `MAP_SHARED | MAP_ANONYMOUS` (pass `-1` as the file descriptor and `0` as the offset). It initializes the lock with `sem_init(&c->lock, 1, 1)`, sets `value` to `0`, and returns the counter. On failure it returns `NULL`, with `errno` set by the call that failed. Check `mmap`'s result against `MAP_FAILED`, not `NULL`.
- `counter_add` takes the lock with `sem_wait`, adds `delta` (which may be negative) to `value`, and releases the lock with `sem_post`. If `sem_wait` fails with `EINTR` (a signal arrived while waiting), try again. Return `0` on success, `-1` with `errno` set on failure.
- `counter_destroy` destroys the lock with `sem_destroy` and removes the mapping with `munmap`. Return `0` on success, `-1` with `errno` set on failure.

The tests fork children that call `counter_add` thousands of times at once and check that the total is exact. They also check that the memory really is shared, that the lock starts free and is always released, that `counter_add` waits while another process holds the lock and keeps waiting when a signal interrupts it, that `counter_create` returns `NULL` with `errno` set to `ENOMEM` when `mmap` fails, and that `counter_destroy` unmaps the counter.

## Things to know

- `sizeof *c` is the length to pass to both `mmap` and `munmap`. Anonymous memory starts zeroed, but set `value` to `0` anyway: it says what you mean.
- With `pshared` set to `0` the counter may seem to work, but a process sleeping in `sem_wait` can miss the wake-up from another process.
- If `sem_init` fails after `mmap` succeeded, unmap the memory before returning `NULL`, and save and restore `errno` around `munmap` so the caller sees `sem_init`'s reason.
- `sem_init`, `sem_wait`, `sem_post` and `sem_destroy` return `-1` and set `errno` on failure, like system calls. (`pthread_*` functions, which you will meet later, return an error number instead.)
- `/proc/self/maps` lists every mapping of a process. A shared one shows `s` at the end of its permissions (`rw-s`), a private one `p`. The tests look there to check that your counter is shared.
- No System V IPC (`shmget`, `semget`) here: shared anonymous mappings are simpler, and the guest kernel does not have System V IPC anyway.

## Summary

- After `fork`, ordinary memory is copied. Only a `MAP_SHARED` mapping created before the `fork` is the same memory in both processes.
- `mmap` with `MAP_SHARED | MAP_ANONYMOUS`, `-1` and `0` gives you zeroed memory with no file behind it. It returns `MAP_FAILED`, not `NULL`, on failure; `munmap` removes the mapping.
- `value += delta` is a load, an add and a store. Two processes can interleave them and lose an update.
- A semaphore with count `1` is a lock: `sem_wait` takes it, `sem_post` gives it back. Between processes it needs `pshared` set to `1` and must live in the shared memory.
- `sem_wait` can fail with `EINTR` when a signal handler runs. Wait again.

That completes pipes and shared memory. Next, [Count Signals](#/ex/signal-counter) starts the unit on signals, the interruptions that make `EINTR` happen.

## Useful man pages

`man 2 mmap`, `man 2 munmap`, `man 3 sem_init`, `man 3 sem_wait`, `man 3 sem_post`, `man 3 sem_destroy`, `man 7 sem_overview`
