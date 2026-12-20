# Count Lines

Write a tiny `wc`: count the lines, words and bytes of a file while reading it through a small fixed-size buffer. Programs that process data as a stream like this work on inputs of any size, even ones that never fit in memory.

## Instructions

```c
struct counts {
    size_t lines;
    size_t words;
    size_t bytes;
};

int count_fd(int fd, struct counts *counts);
int count_file(const char *path, struct counts *counts);
```

`count_fd` reads from the already open descriptor `fd`, from its current position until end of file, and fills in `*counts`:

- `bytes`: every byte read.
- `lines`: the number of `'\n'` bytes, plus one if the input does not end with `'\n'` (a last line without a newline is still a line). So `"a\nb\n"` and `"a\nb"` both have 2 lines, and an empty input has 0. (`wc -l` would say 1 for `"a\nb"`.)
- `words`: runs of characters that are not white space. White space is what `isspace` from `<ctype.h>` says: space, `'\t'`, `'\n'`, `'\v'`, `'\f'` and `'\r'`. Every other byte is part of a word, including the bytes from `0x80` to `0xff` that UTF-8 uses for letters such as `é`.

Read through a fixed-size buffer, such as `char buf[4096]`. Do not load the whole input into memory. `count_fd` must not close `fd`: it belongs to the caller.

`count_file` opens `path`, counts it with `count_fd`, and closes it again.

Both return `0` on success, and `-1` on failure with `errno` still set by the system call that failed: for example `EBADF` when `count_fd` gets a descriptor that is not open, `ENOENT` when `count_file` gets a missing file, and `EISDIR` when it gets a directory (which opens fine, but cannot be read).

## Things to know

- Each `read` gives you a chunk, and chunk boundaries fall anywhere, for example in the middle of a word. Never count a chunk on its own. Keep your state (am I inside a word? what was the last byte?) in variables that live across reads.
- `read` can return fewer bytes than the buffer holds before the end of the input, especially from a pipe. Only `0` means the end.
- A descriptor has an owner: whoever opened it closes it. A function that is handed an `fd` reads from it and leaves it open, so the caller can still use it (or close it) afterwards.
- `count_file` is a thin wrapper: open, call `count_fd`, close. If `count_fd` fails, save `errno` before `close`, which could change it.
- Pass `isspace` an `unsigned char` value: a plain `char` can be negative, and a negative argument is undefined behavior.

## Useful man pages

`man 2 open`, `man 2 read`, `man 2 close`, `man 3 isspace`, `man 1 wc`
