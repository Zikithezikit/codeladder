# TCP Echo Server

Write the three building blocks of every TCP program: a server socket that listens, a client that connects, and a server loop that answers one client. Everything happens on `127.0.0.1`, the loopback interface, so no network is needed.

## Instructions

```c
int tcp_listen(uint16_t port, uint16_t *bound_port);
int tcp_connect(uint16_t port);
int tcp_echo_one(int listen_fd);
```

`tcp_listen` creates the server socket:

1. `socket(AF_INET, SOCK_STREAM, 0)`.
2. Turn on `SO_REUSEADDR` with `setsockopt` (an `int` set to `1`).
3. `bind` it to a `struct sockaddr_in` with `sin_family = AF_INET`, `sin_addr.s_addr = htonl(INADDR_LOOPBACK)` and `sin_port = htons(port)`. Zero the struct first.
4. `listen(fd, 16)`.
5. If `bound_port` is not `NULL`, ask the kernel which port you got with `getsockname` and store it with `ntohs`. With `port` `0` the kernel picks a free one.

Return the socket. On failure return `-1` with `errno` set by the call that failed (`EADDRINUSE` when the port is taken), after closing the socket.

`tcp_connect` creates a socket and `connect`s it to `127.0.0.1` at `port`. Return the socket, or `-1` with `errno` set (`ECONNREFUSED` when nothing listens there), after closing the socket.

`tcp_echo_one` serves one client: `accept` a connection on `listen_fd`, `recv` and send back everything until `recv` returns `0`, then close the connection and return `0`. Do not close `listen_fd`. Send with `MSG_NOSIGNAL` and keep sending until each chunk is out; retry after `EINTR`. On failure return `-1` with `errno` set, after closing the connection. `accept` on a socket that is not listening fails with `EINVAL`; `recv` fails with `ECONNRESET` when the client aborted the connection.

The tests check the address and options of the listening socket, the errors, that no socket is left open after an error or after serving a client, clients that send in pieces or 512 KiB, two clients waiting at once, a client that aborts, and listening on the same port again right after a connection on it closed.

## Things to know

- A listening socket never carries data. `accept` returns a **new** socket for each connection; the listening one stays open for the next client.
- The kernel completes connections on its own and queues them, up to the `listen` backlog, until you `accept` them. So `connect` succeeds before the server calls `accept`.
- Addresses and ports in socket structures are in network byte order (big-endian). Convert with `htons`/`htonl` going in and `ntohs` coming out. Forgetting it on a little-endian machine turns port `8080` into `36895`.
- When a connection closes, the side that closed first keeps it in `TIME_WAIT` for about a minute, and that blocks `bind` on the port. `SO_REUSEADDR` allows the bind anyway, which every server needs to restart quickly. It does not let two sockets listen on one port.
- TCP is a byte stream, like the socket pair before: `recv` returns whatever has arrived, which may be part of what the client sent, or several sends at once.
- `ECONNREFUSED` means the other host answered "nobody listens on this port". The socket that failed to connect is useless: close it, and use a new one for the next try. `ECONNRESET` means the peer aborted the connection with a reset (RST), for example by closing with unread data or with a zero `SO_LINGER` time. A normal close (FIN) makes `recv` return `0` instead.

## Useful man pages

`man 2 socket`, `man 2 bind`, `man 2 listen`, `man 2 accept`, `man 2 connect`, `man 2 getsockname`, `man 7 ip`, `man 7 tcp`, `man 7 socket`, `man 3 htons`
