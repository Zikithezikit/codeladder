# Sum an Array with Threads

Write `parallel_sum`, which adds up an array by splitting it between several threads. Threads run in the same process and share its memory, so there is no pipe to set up: the challenge is to give each thread its own work and its own place for the result.

## Instructions

```c
int parallel_sum(const long *values, size_t count, int nthreads, long *sum);
```

1. If `nthreads < 1`, fail with `EINVAL`.
2. Split `values` into `nthreads` consecutive parts whose sizes differ by at most one. With `count = 10` and `nthreads = 3` the parts have 4, 3 and 3 numbers. When `count < nthreads`, some parts are empty; that is fine.
3. Start one thread per part with `pthread_create`. Give each thread a pointer to its own struct describing its part, with a field where it stores its partial sum.
4. Join every thread with `pthread_join`, add up the partial sums, store the total in `*sum` and return `0`.

On failure return `-1`, leave `*sum` unchanged, and set `errno`: `EINVAL` for a bad `nthreads`, `ENOMEM` if `malloc` fails, or the error number `pthread_create` returned (`EAGAIN` when no more threads can be created). Join the threads that did start before you return, also on that error path.

The tests try one thread, more threads than numbers, an empty array, 200000 numbers, check that no thread is left running, and make thread creation fail.

## Things to know

- `pthread_create(&thread, NULL, function, arg)` runs `function(arg)` in a new thread. `function` takes and returns a `void *`; pass the address of a struct to give it everything it needs.
- Do not pass the address of a loop variable or of one struct you reuse for every thread: the threads would all see whatever it holds when they get around to reading it. Use an array with one struct per thread, and keep it alive until the threads are joined.
- When every thread writes only its own struct, there is nothing to protect: no two threads touch the same memory. That is the simplest correct design for parallel work.
- `pthread_join` waits for a thread to end. Until then its result is not ready, and a thread that is never joined keeps its resources, like a zombie process.
- `pthread_*` functions do **not** set `errno`: they return `0` or an error number. Here you translate it into the usual `-1` plus `errno` convention.
- The program is linked with `-pthread` (the tests do it for you).

## Useful man pages

`man 3 pthread_create`, `man 3 pthread_join`, `man 7 pthreads`, `man 3 malloc`
