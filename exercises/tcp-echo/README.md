# TCP Echo Server

Write the three building blocks of every TCP program: a server socket that listens, a client that connects, and a server loop that answers one client. Everything happens on `127.0.0.1`, the loopback interface, so no network is needed.

## In this lesson

- The two sides of TCP: a listening socket on the server, a connecting socket on the client
- Internet addresses, and why ports go in network byte order
- `bind`, `listen` and the backlog, and asking the kernel which port you got
- `connect` and `accept`: one new socket per connection
- Restarting a server on the same port: `TIME_WAIT` and `SO_REUSEADDR`

## Two sides of a connection

A socket pair is born connected. A TCP connection has to be set up: one program waits for clients at a known address, and another program goes there and knocks. The two sides make different calls:

```flow
{server} --socket(), bind(), listen()--> [listening socket]
[client] --socket(), connect()--> [listening socket] --accept()--> [connected socket]
```

Both sides start with the same call:

```call
fd = socket(AF_INET, SOCK_STREAM, 0)
fd: a new socket descriptor, or `-1` with `errno` set
AF_INET: the address family: IPv4
SOCK_STREAM: a reliable byte stream, which for IPv4 means TCP
0: the protocol; `0` picks the usual one, TCP
```

A fresh socket is not connected to anything and has no address yet. What happens next decides whether it becomes a server or a client.

## An address: host and port

An IPv4 socket address is a 4-byte host address plus a 2-byte port, which tells the programs on one host apart. You describe it in a `struct sockaddr_in`:

```c
struct sockaddr_in addr;
memset(&addr, 0, sizeof addr);
addr.sin_family = AF_INET;
addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
addr.sin_port = htons(port);
```

Zero the whole struct first, so that every field you do not set, the `sin_zero` padding at its end included, holds a known `0` instead of leftover stack bytes. `INADDR_LOOPBACK` is `127.0.0.1`, the address on which a machine talks to itself.

The numbers in the struct are in **network byte order**, big-endian: the most significant byte first. Most machines, including x86 and RISC-V, store integers the other way around, so you convert going in and coming out:

```flow
[port `8080` in your program] --htons()--> [`sin_port`] --ntohs()--> [port `8080` again]
```

The names read as "host to network, short" (16 bits) and "host to network, long" (32 bits). Forget `htons` on a little-endian machine and port `8080` (`0x1F90`) becomes `36895` (`0x901F`). Nothing fails: your server just listens on the wrong port.

## bind, listen and the backlog

The calls that take an address all take the generic `struct sockaddr *`, so you cast: `sa` below stands for `(struct sockaddr *)&addr`.

```call
r = bind(fd, sa, sizeof addr)
r: `0`, or `-1` with `errno` set
fd: the socket to name
sa: the address: host and port
sizeof addr: how many bytes `sa` points to
```

`bind` gives the socket its address. It fails with `EADDRINUSE` when another socket already has that port. Port `0` asks the kernel to pick any free port, which is what tests and throwaway servers want.

```call
r = listen(fd, 16)
r: `0`, or `-1` with `errno` set
fd: the bound socket; from now on it only takes connections
16: the backlog: how many finished connections may wait
```

After `listen`, the kernel answers clients on its own. It completes each connection and queues it, up to the backlog, until the program picks it up. That is why a client's `connect` can succeed before the server has called `accept`.

If you bound to port `0`, ask which port you got:

```call
r = getsockname(fd, sa, &len)
r: `0`, or `-1` with `errno` set
fd: the socket to ask about
sa: where the kernel writes the address
&len: in: the size of `addr`; out: the address's size
```

The port comes back in network byte order, so read it with `ntohs(addr.sin_port)`.

## connect and accept

The client needs no `bind`: `connect` gives its socket a free port of its own.

```call
r = connect(fd, sa, sizeof addr)
r: `0` once connected, or `-1` with `errno` set
fd: the client's new socket
sa: the server's address and port
sizeof addr: how many bytes `sa` points to
```

On the server, `accept` takes the next connection off the queue, waiting if there is none:

```call
c = accept(lfd, NULL, NULL)
c: a **new** connected socket, or `-1` with `errno` set
lfd: the listening socket
NULL: where to store the client's address; not needed
NULL: the size of that address; not needed
```

A listening socket never carries data. Each `accept` returns a new socket for one client, and the listening socket stays open for the next one. From there on, the connection works just like the socket pair in the last lesson:

```flow
[client socket] <--send() and recv()--> [accepted socket]
```

## Demo: a server that greets its client

This program plays both parts in one process. It listens on a port, connects to itself, accepts, and tells the client which port the client came from. One process can do that only because `connect` does not wait for `accept`.

```c greet.c
/* greet.c: one process plays server and client. */
#include <arpa/inet.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    struct sockaddr_in addr, peer;
    socklen_t len = sizeof addr;
    char buf[64];

    memset(&addr, 0, sizeof addr);
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons(argc > 1 ? atoi(argv[1]) : 0);

    int lfd = socket(AF_INET, SOCK_STREAM, 0);
    if (bind(lfd, (struct sockaddr *)&addr, len) == -1) {
        perror("greet: bind");
        return 1;
    }
    listen(lfd, 4);
    getsockname(lfd, (struct sockaddr *)&addr, &len);
    printf("listening on port %d\n", ntohs(addr.sin_port));

    int cfd = socket(AF_INET, SOCK_STREAM, 0);
    connect(cfd, (struct sockaddr *)&addr, len);

    len = sizeof peer;
    int conn = accept(lfd, (struct sockaddr *)&peer, &len);
    int n = snprintf(buf, sizeof buf, "hello, port %d\n",
                     ntohs(peer.sin_port));
    send(conn, buf, n, 0);
    close(conn);                /* the server hangs up */

    n = recv(cfd, buf, sizeof buf - 1, 0);
    buf[n > 0 ? n : 0] = '\0';
    printf("client got: %s", buf);
    close(cfd);
    close(lfd);
    return 0;
}
```

1. The address is built as in the section above. The port comes from the command line, or is `0` so the kernel picks one.
2. `bind` is the call the failure cases below show, so it is the only one the demo checks. Your own functions must check every call.
3. `getsockname` overwrites `addr` with the real address, kernel-picked port included. `printf` turns the port back with `ntohs`.
4. The client connects to that same `addr`. The connection waits in the backlog, so `connect` returns at once.
5. `accept` hands the server a new socket, `conn`, and fills `peer` with the client's address. Its port is one the kernel gave the client.
6. The server sends a greeting on `conn` and closes it. The client's `recv` still gets the bytes: they were already on their way.

Compile it, run it, and look at the port it used with `netstat -tan`, which lists TCP sockets with numeric addresses (`2>/dev/null` drops its warning that this Linux has no IPv6). Then run it on the same port again, and once on port `80`:

```console
$ gcc -Wall -Wextra -o greet greet.c
$ ./greet
listening on port 39455
client got: hello, port 59898
$ ./greet 41235
listening on port 41235
client got: hello, port 44184
$ netstat -tan 2>/dev/null | grep 41235
tcp        0      0 127.0.0.1:41235         127.0.0.1:44184         TIME_WAIT
$ ./greet 41235
greet: bind: Address already in use
$ ./greet 80
greet: bind: Permission denied
```

The program exited, yet its port is still busy. Ports below 1024 are reserved for root on most systems, which is why port `80` fails too.

## Restarting on the same port

When a TCP connection closes, the side that closed first keeps a record of it in the `TIME_WAIT` state for about a minute, so that late packets of the old connection cannot be mistaken for a new one. In the demo the server closed first, so the record sits on port `41235`, and a plain `bind` to that port fails with `EADDRINUSE` until it expires.

A server that crashes and restarts cannot wait a minute. The socket option `SO_REUSEADDR` lets `bind` ignore those leftovers. Set it after `socket` and before `bind`:

```call
r = setsockopt(s, level, name, &v, n)
r: `0`, or `-1` with `errno` set
s: the new socket
level: `SOL_SOCKET`: an option of the socket layer itself
name: `SO_REUSEADDR`: bind even if old connections linger
&v: points to an `int` set to `1`, meaning on
n: `sizeof v`
```

```c
int one = 1;
setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
```

It does not let two sockets listen on one port: while a server really listens there, `bind` still fails with `EADDRINUSE`.

## Your turn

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
5. If `bound_port` is not `NULL`, ask the kernel which port you got with `getsockname` and store it there with `ntohs`, in host byte order. With `port` `0` the kernel picks a free one.

Return the socket. On failure return `-1` with `errno` set by the call that failed (`EADDRINUSE` when the port is taken), after closing the socket.

`tcp_connect` creates a socket and `connect`s it to `127.0.0.1` at `port`. Return the socket, or `-1` with `errno` set by the call that failed (`ECONNREFUSED` when nothing listens there), after closing the socket.

`tcp_echo_one` serves one client:

- `accept` a connection on `listen_fd`.
- `recv` and send back everything until `recv` returns `0`, then close the connection and return `0`. Do not close `listen_fd`.
- Send with `MSG_NOSIGNAL` and keep sending until each chunk is out. Retry after `EINTR`.
- On failure return `-1` with `errno` set by the call that failed, after closing the connection. `accept` on a socket that is not listening fails with `EINVAL`; `recv` fails with `ECONNRESET` when the client aborted the connection.

The tests check the address and options of the listening socket, the errors, that no socket is left open after an error or after serving a client, clients that send in pieces or 512 KiB, two clients waiting at once, a client that aborts, and listening on the same port again right after a connection on it closed.

## Things to know

- TCP is a byte stream, like the socket pair before: `recv` returns whatever has arrived, which may be part of what the client sent, or several sends at once.
- `ECONNREFUSED` means the other host answered "nobody listens on this port". The socket that failed to connect is useless: close it, and use a new one for the next try.
- `ECONNRESET` means the peer aborted the connection with a reset (RST), for example by closing with unread data or with a zero `SO_LINGER` time. A normal close (FIN) makes `recv` return `0` instead.
- Close the accepted connection when you are done. Left open, it leaks a descriptor, and the client never sees the end of the echo. The tests check that no descriptor is left open after each call.
- When two clients wait in the backlog, each `tcp_echo_one` call serves the next one in order.

## Summary

- A TCP server makes a socket, `bind`s it to an address, `listen`s, and `accept`s. A client makes a socket and `connect`s.
- Addresses go in a zeroed `struct sockaddr_in`, in network byte order: `htons` and `htonl` going in, `ntohs` coming out.
- Port `0` lets the kernel choose; `getsockname` tells you what it chose.
- The kernel queues finished connections up to the backlog, so `connect` succeeds before `accept`. Each `accept` returns a new socket; the listening one never carries data.
- The side that closes first leaves the port in `TIME_WAIT` for about a minute. `SO_REUSEADDR` lets a restarted server bind anyway.

This is the last lesson of the ladder. You can now open, read and write files, start and wait for processes, handle signals, share memory between processes and threads, and talk over pipes and sockets: the calls every Linux program is built from.

## Useful man pages

`man 2 socket`, `man 2 bind`, `man 2 listen`, `man 2 accept`, `man 2 connect`, `man 2 getsockname`, `man 2 setsockopt`, `man 7 ip`, `man 7 tcp`, `man 7 socket`, `man 3 htons`
