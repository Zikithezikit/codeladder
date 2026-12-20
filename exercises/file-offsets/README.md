# Fixed-Size Records

Store and fetch fixed-size records by number, the way simple databases do: record `i` lives at byte offset `i * RECORD_SIZE`, so you can jump straight to it instead of reading everything before it.

## Instructions

```c
#define RECORD_SIZE 32

int write_record(int fd, off_t index, const char *record);
int read_record(int fd, off_t index, char *record);
off_t count_records(int fd);
```

`fd` is a file the caller opened (and will close). A record is `RECORD_SIZE` raw bytes, not a string: it may contain `'\0'` bytes.

- `write_record` writes the `RECORD_SIZE` bytes at `record` as record number `index`. Writing past the end of the file extends it. Returns `0`, or `-1` on failure.
- `read_record` reads record number `index` into the `RECORD_SIZE` bytes at `record`. Returns `1` if it read a whole record, `0` if the file ends before the end of that record, or `-1` on failure.
- `count_records` returns the number of whole records in the file. A partial record at the end does not count. Returns `-1` on failure.
- None of the three may change the descriptor's file offset: after the call, a plain `read` or `write` on `fd` continues where it would have before.
- On failure, leave `errno` as the system call set it. For example, a pipe cannot seek, so all three fail with `ESPIPE`; a negative `index` fails with `EINVAL`.

## Things to know

- `lseek(fd, offset, whence)` moves the file offset and returns the new one. `SEEK_SET` counts from the start, `SEEK_CUR` from the current offset, `SEEK_END` from the end of the file. So `lseek(fd, 0, SEEK_CUR)` tells you where you are, and `lseek(fd, 0, SEEK_END)` tells you the file's size (and moves you there: remember where you were and go back).
- `pread(fd, buf, n, offset)` and `pwrite(fd, buf, n, offset)` read and write at an explicit offset **without** touching the file offset. They are the right tool when several parts of a program share a descriptor.
- Seeking past the end of a file and writing there leaves a **hole**: the bytes in between read back as zeros, and most filesystems do not even store them on disk.
- Reading at or past the end of a file is not an error: `pread` returns `0`.
- Pipes, terminals and sockets have no positions. `lseek`, `pread` and `pwrite` on them fail with `ESPIPE` ("illegal seek").
- `off_t` is the type for file sizes and offsets; it is signed, and 64 bits wide on 64-bit Linux. Compute `index * RECORD_SIZE` as an `off_t`, not an `int`: the tests read record 100 million, which starts 3.2 GB into the file.

## Useful man pages

`man 2 lseek`, `man 2 pread`, `man 2 pwrite`, `man 2 read`, `man 2 write`
