# Sum an Array with Threads

Write `parallel_sum`, which adds up an array by splitting it between several threads. Threads run in the same process and share its memory, so there is no pipe to set up: the challenge is to give each thread its own work and its own place for the result.

## In this lesson

- What a thread is, and what the threads of one process share
- Starting a thread with `pthread_create`, and handing it its work through a pointer
- Waiting for a thread with `pthread_join`
- One struct per thread: why no thread needs a lock here
- Errors from `pthread_*` functions: returned numbers, not `errno`

## What a thread is

So far, every program you wrote did one thing at a time. Its code ran in a single line of execution: one instruction after another, with one stack of local variables. That line of execution is a **thread**. Every process starts with exactly one, the main thread, which runs `main`.

A process can start more threads. Each new thread runs a function of your choice, at the same time as the others. On a machine with several CPUs, the threads really do run in parallel; on one CPU, the kernel lets them take turns.

The big difference from `fork` is what gets copied: nothing. A child process gets a copy of its parent's memory, so a change in one is invisible to the other. Threads live inside one process and see the same memory:

```flow
[thread 1: own stack] <--> {one process: globals, heap, open files} <--> [thread 2: own stack]
```

All threads share the global variables, the heap that `malloc` uses, the open file descriptors and the process ID. Each thread has its own stack (so its own local variables), its own registers and its own `errno`. The kernel lists them in `/proc/<pid>/task`, one entry per thread.

Sharing memory makes threads cheap to talk to: a thread can just write its result somewhere the others can read it. It also makes them easy to break, when two threads write the same variable at the same moment. This lesson avoids that problem; the next one solves it.

## Starting a thread

```call
err = pthread_create(&t, NULL, f, p)
err: `0` on success, or an error number
&t: where to store the new thread's ID
NULL: default attributes
f: the function the new thread runs
p: the one argument passed to `f`
```

When `pthread_create` returns `0`, a new thread exists and will run `f(p)`. It may already be running, or it may not have started yet; the calling thread does not wait, and goes on with its next line. The thread ends when `f` returns. The function must have exactly this shape:

```c
void *f(void *p);
```

One `void *` in, one `void *` out. That looks narrow, but a pointer can point at anything. To give a thread several inputs, and a place to put its answer, define a struct, fill it in, and pass its address. Inside the thread, assign `p` to a pointer of the right type and use the fields.

## Waiting for a thread

```call
err = pthread_join(t, &res)
err: `0` on success, or an error number
t: the thread to wait for
&res: where to store what `f` returned; `NULL` if you do not need it
```

`pthread_join` blocks until thread `t` has ended. Only then is its work finished, and only then is it safe to read its result. Joining also lets the system free what the thread used. A thread that ends but is never joined holds on to those resources, much like a zombie process that nobody waits for.

Joining matters for one more reason. When `main` returns, or any thread calls `exit`, the whole process ends, and every thread in it stops wherever it was. Join your threads before you read their results or leave.

## One struct per thread

Here is a classic mistake: one struct reused for every thread.

```c
struct job job;
for (int i = 0; i < n; i++) {
    job.word = words[i];              /* wrong */
    pthread_create(&t[i], NULL, f, &job);
}
```

Every thread gets the same address. By the time a thread reads `job.word`, the loop may already have changed it, so two threads scan the same word and one word is never scanned. Passing `&i`, the address of the loop variable, fails the same way. The fix is an array with one struct per thread, which stays alive until every thread has been joined.

With a struct of its own, each thread reads only its own inputs and writes only its own result field. No two threads touch the same memory, so there is nothing to lock. For dividing up an array, that looks like this:

```flow
[numbers 0-3] --thread 0--> [part 0: sum]
[numbers 4-6] --thread 1--> [part 1: sum]
[numbers 7-9] --thread 2--> [part 2: sum]
[part sums] --join, then add--> {total}
```

The threads only read the shared array, which is safe. The main thread adds the partial sums after the joins, when no other thread is running.

## Demo: count vowels in parallel

This program starts one thread per command-line word. Each thread counts the vowels in its word and stores the count in its own struct. After joining them all, `main` prints the results.

```c vowels.c
/* vowels.c: one thread per word counts its vowels. */
#include <pthread.h>
#include <stdio.h>
#include <string.h>

struct job {
    const char *word;   /* input: the word to scan */
    int vowels;         /* output: set by the thread */
};

static void *count_vowels(void *arg) {
    struct job *job = arg;
    int n = 0;
    for (const char *p = job->word; *p != '\0'; p++)
        if (strchr("aeiouAEIOU", *p) != NULL)
            n++;
    job->vowels = n;
    return NULL;
}

int main(int argc, char *argv[]) {
    struct job jobs[16];
    pthread_t tids[16];
    int n = argc - 1;

    if (n < 1 || n > 16) {
        fprintf(stderr, "usage: vowels word...\n");
        return 2;
    }
    for (int i = 0; i < n; i++) {
        jobs[i].word = argv[i + 1];
        int err = pthread_create(&tids[i], NULL,
                                 count_vowels, &jobs[i]);
        if (err != 0) {
            fprintf(stderr, "vowels: pthread_create: %s\n",
                    strerror(err));
            return 1;
        }
    }
    for (int i = 0; i < n; i++) {
        pthread_join(tids[i], NULL);
        printf("%s: %d\n", jobs[i].word, jobs[i].vowels);
    }
    return 0;
}
```

1. `struct job` holds everything one thread needs: the word to read, and the field where the thread puts its answer.
2. `count_vowels` has the `void *f(void *)` shape. Its first line turns the `void *` back into a `struct job *`. It counts in a local variable, on its own stack, and stores the result in its own struct at the end.
3. `main` keeps one `struct job` and one `pthread_t` per word, in arrays. Thread `i` gets `&jobs[i]`, an address no other thread receives.
4. `pthread_create` reports failure in its return value, so the program passes `err` to `strerror`. `perror` would print whatever `errno` happened to hold.
5. The second loop joins each thread before it reads that thread's `vowels`. The lines come out in argument order, whichever thread finished first.

Compile it with `-pthread`, run it, and check one count with `tr`. Then run it with no words, and last with a process limit that leaves no room for new threads:

```console
$ gcc -Wall -Wextra -pthread -o vowels vowels.c
$ ./vowels banana sky education
banana: 3
sky: 0
education: 5
$ echo education | tr -cd aeiou | wc -c
5
$ ./vowels
usage: vowels word...
$ echo $?
2
$ (ulimit -u 1; ./vowels banana sky)
vowels: pthread_create: Resource temporarily unavailable
$ echo $?
1
```

`ulimit -u` limits how many processes your user may run, and on Linux every thread counts as one. You already run more than one, so `pthread_create` fails with `EAGAIN`, the same error `fork` gives under that limit.

## When a thread cannot start

The demo gives up by returning from `main`. That is fine for a program: ending the process ends every thread it had started. A function that someone else calls cannot do that. If the third `pthread_create` fails, two threads are already running and reading the caller's data. The function has to join those two before it returns, or they would outlive the call.

The error itself needs translating too. `pthread_*` functions do not report errors in `errno`: they return `0` or an error number such as `EAGAIN`. Most of this course uses the system-call convention instead, `-1` with the reason in `errno`. To follow it, store the returned number in `errno` yourself, after the cleanup, and return `-1`.

## Your turn

```c
int parallel_sum(const long *values, size_t count, int nthreads, long *sum);
```

- If `nthreads < 1`, fail with `EINVAL`.
- Split `values` into `nthreads` consecutive parts whose sizes differ by at most one. With `count = 10` and `nthreads = 3`, the parts have 4, 3 and 3 numbers. When `count < nthreads`, some parts are empty; that is fine.
- Start one thread per part with `pthread_create`. Give each thread a pointer to its own struct describing its part, with a field where it stores its partial sum.
- Join every thread with `pthread_join`, add up the partial sums, store the total in `*sum` and return `0`.
- On failure, return `-1`, leave `*sum` unchanged, and set `errno`: `EINVAL` for a bad `nthreads`, `ENOMEM` if `malloc` fails, or the error number `pthread_create` returned (`EAGAIN` when no more threads can be created). Join the threads that did start before you return, also on that error path.

The tests try one thread, four threads, parts that cannot all be the same size (10 numbers with 3 and with 7 threads), more threads than numbers, an empty array and 200000 numbers with 7 threads. They check that no thread is left running afterwards, that `0` and `-2` threads give `EINVAL`, and they make thread creation fail to check for `EAGAIN` with `*sum` unchanged.

## Things to know

- `nthreads` is only known at run time, so allocate the structs and the `pthread_t` array with `malloc` or `calloc`. Keep them until every thread is joined, then free them, on the error paths too.
- The empty-array test passes `values` as `NULL` with `count` 0. Every part is then empty, so never read through the pointer, and the sum is `0`.
- The numbers are only read: `values` is `const`, and the tests check that the array is unchanged afterwards.
- To see whether a thread is still running, the tests count the entries in `/proc/self/task`. After your function returns, only the main thread may be left.
- To make thread creation fail, the tests lower `RLIMIT_NPROC`, the limit behind `ulimit -u`, to 1. Every `pthread_create` then returns `EAGAIN`.
- The program is linked with `-pthread` (the tests do it for you).

## Summary

- A thread is one line of execution inside a process. The threads of a process share its memory and open files; each has its own stack and its own `errno`.
- `pthread_create` starts a thread running `f(p)`. Pass a pointer to a struct to give it inputs and a place for its result.
- `pthread_join` waits for a thread to end and frees what it used. Read a thread's result only after joining it, and join every thread you start, on error paths too.
- Give every thread its own struct, never a shared one or the address of a loop variable. When no two threads write the same memory, no lock is needed.
- `pthread_*` functions return `0` or an error number; they do not report it in `errno`. Use `strerror(err)` to print it, or store it in `errno` to report it the usual way.

Next, [Guard a Bank with a Mutex](#/ex/mutex-counter) lets several threads change the same data, and protects it with a mutex.

## Useful man pages

`man 3 pthread_create`, `man 3 pthread_join`, `man 7 pthreads`, `man 3 malloc`
