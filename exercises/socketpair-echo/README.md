# Echo Over a Socket Pair

Write a tiny echo service and a client that talks to it in a child process. A socket pair is your first socket: a pipe that works in both directions. The calls you learn here, `send`, `recv` and `shutdown`, work the same way on network connections.

## In this lesson

- What a socket is, and how this unit moves from a socket pair to TCP
- `socketpair`: two sockets that are already connected to each other
- `send` and `recv`, and why a stream has no message boundaries
- `shutdown`: telling the other side you are done, while you still listen
- A demo where a child counts what its parent sends and answers back
- What happens when you send to a peer that has gone away

## Sockets: two-way channels

A pipe carries bytes one way. Many conversations need both ways: a client asks, a server answers. A **socket** is one end of such a conversation. The kernel creates it, and you reach it through a file descriptor, like a file or a pipe end.

Two connected sockets make a channel. What you send on one end comes out of the other, in both directions:

```flow
[process A] <--socket--> {connection in the kernel} <--socket--> [process B]
```

Every socket has a **family**, which says where the other end may be, and a **type**, which says how data travels. This unit uses two families. `AF_UNIX` connects processes on the same machine. `AF_INET` connects programs over IPv4, possibly across the world. Both use the type `SOCK_STREAM`: a reliable, ordered stream of bytes.

This lesson starts with the easy case: a pair of sockets that the kernel creates already connected, so you need no addresses. The next lesson builds a real TCP server, where a client has to find the server through an address and a port.

## A connected pair: socketpair

```call
r = socketpair(AF_UNIX, type, 0, sv)
r: `0` on success, `-1` with `errno` set
AF_UNIX: the family: both ends on this machine
type: `SOCK_STREAM` here, a two-way byte stream
0: the protocol: `0` picks the default
sv: an `int sv[2]` that it fills in
```

`socketpair` creates two sockets and connects them to each other. Unlike `pipe`, neither end is special: you can send and receive on `sv[0]` and on `sv[1]`. Since it makes two new descriptors, it needs two free slots in the descriptor table.

Like a pipe, a socket pair has no name, so another process reaches it only by inheriting it. Call `socketpair` first and `fork` second. Then each process keeps one end and closes the other:

```flow
[parent] <--sv[0]--> {socket pair} <--sv[1]--> [child]
```

Closing the unused ends matters as much as with pipes. `recv` returns `0` only when the other socket can send no more: every copy of it is closed, or it was shut down (see below). A parent that kept its copy of `sv[1]` would wait forever for the end of the child's reply, because the parent itself could still send on it.

## send and recv

```call
n = send(fd, buf, len, MSG_NOSIGNAL)
n: bytes sent, maybe fewer than `len`; `-1` on error
fd: a connected socket
buf: the bytes to send
len: how many
MSG_NOSIGNAL: a flag: no `SIGPIPE` (see below)
```

```call
n = recv(fd, buf, size, 0)
n: bytes received; `0` at end of input, `-1` on error
fd: a connected socket
buf: where the bytes go
size: the most to receive
0: no flags: plain `read`
```

With flags `0`, `send` and `recv` do the same as `write` and `read`. The last argument is what makes them worth using: flags change how a single call behaves.

A stream socket has no message boundaries. Three `send` calls can come out of one `recv`, and one big `send` can come out of several. `recv` returns what has arrived so far, and only `0` means the other side will send no more. So a receiver loops until `0`, and a sender loops until every byte is out, exactly as with files and pipes.

## Saying "no more" with shutdown

A client that sends a request and then waits for the answer has a problem. It must tell the server "that is the whole request", but it still needs its socket to read the reply. `close` would end both directions at once.

```call
r = shutdown(fd, SHUT_WR)
r: `0` on success, `-1` with `errno` set
fd: a connected socket
SHUT_WR: stop sending; receiving still works
```

After `shutdown(fd, SHUT_WR)`, the peer's `recv` returns `0` once it has read everything you sent, and your own `recv` keeps working:

```flow
[client] --request, then shutdown--> [server]
[server] --reply, then close--> [client]
```

`shutdown` acts on the socket itself, not on one descriptor. So it reaches the peer even when another process still holds a copy of the same socket.

## Demo: a child that counts bytes

In this program the parent sends its command-line arguments to a child over a socket pair. The child counts the bytes until end of input, then sends the total back on the same socket. With `-k`, the parent "forgets" its `shutdown`, so you can watch what goes wrong.

```c tally.c
/* tally.c: a child counts the bytes its parent sends. */
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    int keep = argc > 1 && strcmp(argv[1], "-k") == 0;
    int sv[2];
    char buf[256];
    ssize_t n;

    if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == -1) {
        perror("tally: socketpair");
        return 1;
    }
    pid_t pid = fork();
    if (pid == -1) {
        perror("tally: fork");
        return 1;
    }
    if (pid == 0) {                 /* child: the counter */
        long total = 0;
        close(sv[0]);
        while ((n = recv(sv[1], buf, sizeof buf, 0)) > 0)
            total += n;
        int len = snprintf(buf, sizeof buf, "%ld bytes\n",
                           total);
        send(sv[1], buf, len, MSG_NOSIGNAL);
        _exit(0);
    }
    close(sv[1]);                   /* parent: the client */
    for (int i = 1 + keep; i < argc; i++)
        send(sv[0], argv[i], strlen(argv[i]), MSG_NOSIGNAL);
    if (!keep)
        shutdown(sv[0], SHUT_WR);   /* "that is all" */
    while ((n = recv(sv[0], buf, sizeof buf, 0)) > 0)
        fwrite(buf, 1, n, stdout);
    close(sv[0]);
    waitpid(pid, NULL, 0);
    return 0;
}
```

1. `socketpair` comes before `fork`, so both processes inherit both sockets. Each then closes the end it does not use: the child keeps `sv[1]`, the parent keeps `sv[0]`.
2. The child's loop adds up whatever each `recv` returns. It does not care how the arguments were split into chunks on the way, and it stops only at `0`.
3. The child answers on the same socket it read from, and the parent reads the answer from the same socket it wrote to. That is the two-way part.
4. The parent's `shutdown` is what lets the child's loop end. Its `recv` loop then reads the reply until the child's `_exit` closes the other end.
5. To stay short, the demo ignores what `send` returns. A real program checks for `-1` and loops until the whole buffer is out.

Compile it and try it. The third run uses `timeout` to stop the program after two seconds, and the last one leaves only one free descriptor slot:

```console
$ gcc -Wall -Wextra -o tally tally.c
$ ./tally sockets go both ways
17 bytes
$ ./tally
0 bytes
$ timeout 2 ./tally -k never counted
Terminated
$ echo $?
143
$ (ulimit -n 4; ./tally one)
tally: socketpair: Too many open files
```

Seventeen bytes is the four words without spaces: the stream kept no boundaries between them. With no arguments, the child sees end of input at once and answers `0 bytes`. With `-k`, the child waits for more input that never comes, and the parent waits for an answer that never comes, until `timeout` kills it with `SIGTERM` (`Terminated`, status `143` = `128 + 15`; GNU `timeout` prints nothing and reports `124` instead unless you add `--preserve-status`). The last run fails with `EMFILE`: descriptors 0 to 2 are taken, and `socketpair` needs two more.

## When the peer is gone

If the other end has been closed, nobody can ever read what you send. By default the kernel then sends your process `SIGPIPE`, and that signal kills it, the same rule as for a pipe with no reader. For a server that is a disaster: one client that hangs up early would take down the service for everyone.

The flag `MSG_NOSIGNAL` turns this off for one `send`. The call fails with `EPIPE` instead, and your code decides what to do.

## Your turn

```c
int echo_serve(int fd);
ssize_t echo_through_child(const char *msg, size_t len, char *reply, size_t size);
```

`echo_serve` is the service:

- Loop: `recv` what has arrived on `fd`, then `send` all of it back. Stop when `recv` returns `0` (end of input) and return `0`. Do not close `fd`.
- Send with `send(fd, buf, n, MSG_NOSIGNAL)`, and keep sending until the whole chunk is out.
- Retry after `EINTR`. On other errors return `-1` with `errno` set by the failing call. When the client has gone away, `send` fails with `EPIPE`.

`echo_through_child` is the client:

1. Create a connected pair with `socketpair(AF_UNIX, SOCK_STREAM, 0, sv)` and `fork`.
2. The child closes `sv[0]`, calls `echo_serve(sv[1])` and ends with `_exit(0)` if it returned `0`, `_exit(1)` otherwise.
3. The parent closes `sv[1]`, sends all `len` bytes of `msg` on `sv[0]` (the same `MSG_NOSIGNAL` send loop as the service), then calls `shutdown(sv[0], SHUT_WR)`.
4. It reads the reply until `recv` returns `0`. The first `size` bytes go into `reply`; read the rest too, and throw it away.
5. It closes `sv[0]` and waits for the child.

Return the total number of bytes received, even when that is more than `size`. On failure return `-1` with `errno` set, after closing what you opened and waiting for the child if one was started.

The tests feed `echo_serve` input in several pieces, binary data with zero bytes, and 256 KiB of it. They interrupt it with a signal, hang up on it (`EPIPE`), pass a closed descriptor (`EBADF`), and check that it leaves `fd` open. They check that `echo_through_child` handles an empty message, 32 KiB and a reply longer than `size`, and leaves no socket open and no child behind, also when `fork` fails (`EAGAIN`). Its child must end with `_exit`: a pending `stdio` buffer must not be written twice.

## Things to know

- The client sends the whole message before it reads anything. That only works while the message fits in the socket buffers (a few hundred KiB). With more, the service blocks sending its echo because nobody reads, and the client blocks sending because the service no longer reads. The tests keep `echo_through_child` messages at 32 KiB or less.
- The 256 KiB `echo_serve` test does not have that problem: one process sends while another reads the echo at the same time.
- The signal test installs its handler without `SA_RESTART`, so the waiting `recv` fails with `EINTR`. Giving up there is a bug: go around the loop again.
- In the child, use `_exit`, not `exit` or `return`. `exit` would flush a copy of the parent's `stdio` buffers, and returning would run the caller's code in the child.
- When `fork` fails, close both sockets before you return. Save `errno` before cleanup calls that might change it.

## Summary

- A socket is one end of a two-way channel, reached through a file descriptor. Its family says where the peer may be; `SOCK_STREAM` means an ordered stream of bytes.
- `socketpair` makes two sockets that are already connected. Call it before `fork`, then have each process close the end it does not use.
- `send` and `recv` are `write` and `read` with flags. A stream keeps no message boundaries, so loop on both sides, and treat only `0` from `recv` as end of input.
- `shutdown(fd, SHUT_WR)` ends your sending side but keeps receiving, which is how a client says "that is my whole request".
- Sending to a closed peer raises `SIGPIPE`. With `MSG_NOSIGNAL`, `send` fails with `EPIPE` instead, and a server survives clients that hang up.

Next, [TCP Echo Server](#/ex/tcp-echo) does the same echo over TCP, where the client has to find the server by address and port.

## Useful man pages

`man 2 socketpair`, `man 2 send`, `man 2 recv`, `man 2 shutdown`, `man 7 unix`, `man 2 fork`
