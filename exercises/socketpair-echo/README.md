# Echo Over a Socket Pair

Write a tiny echo service and a client that talks to it in a child process. A socket pair is like a pipe that works in both directions, and it is your first socket: `send`, `recv` and `shutdown` work the same way on network connections.

## Instructions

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

The tests feed `echo_serve` input in several pieces and 256 KiB of it, interrupt it with a signal, hang up on it, and check that it leaves `fd` open. They check that `echo_through_child` leaves no socket open and no child behind, also when `fork` fails (`EAGAIN`), and that its child ends with `_exit` (a pending `stdio` buffer must not be written twice).

## Things to know

- `socketpair` gives two connected sockets: what you send on one, you receive on the other, in both directions. A pipe only goes one way.
- On a stream socket, message boundaries do not exist. Three `send` calls can arrive as one `recv`, and one `send` can arrive as several. `recv` returns what has arrived so far; only `0` means the other side will send no more.
- `shutdown(fd, SHUT_WR)` tells the other side "no more data from me" (it reads end of file) while you can still receive. `close` would end both directions, and you could not read the reply. `shutdown` acts on the socket itself, so it reaches the peer even if another process still has a copy of the descriptor.
- Sending to a socket whose peer has closed raises `SIGPIPE`, which kills the process by default. `MSG_NOSIGNAL` turns that into an `EPIPE` error you can handle. Servers must never die because one client hung up.
- The client sends the whole message before it reads anything. That only works while the message fits in the socket buffers (a few hundred KiB): with more, the service blocks sending its echo because nobody reads, and the client blocks sending because the service no longer reads. The tests keep `echo_through_child` messages at 32 KiB or less.

## Useful man pages

`man 2 socketpair`, `man 2 send`, `man 2 recv`, `man 2 shutdown`, `man 7 unix`, `man 2 fork`
