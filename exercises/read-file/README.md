# Read a Whole File

Write `read_file`, which loads a whole file into memory. You will meet the most important fact about `read`: it gives you *some* of the data each time, and only a return value of `0` means you have it all.

## Instructions

```c
char *read_file(const char *path, size_t *length);
```

- Open `path` for reading and `read` until the end of the file.
- Return the contents in a buffer from `malloc` (or `realloc`), followed by an extra `'\0'` byte so text files can be used as C strings. The caller frees it.
- Store the number of bytes read in `*length`. It does not count the extra `'\0'`, and it is the only way to know the size when the file contains `'\0'` bytes itself.
- An empty file gives an empty string (not `NULL`) and a length of `0`.
- On failure return `NULL`, with `errno` still set by the call that failed. Free your buffer and close the descriptor on every path.

## Things to know

- `read(fd, buf, n)` returns the number of bytes it put in `buf`, which may be anything from `1` to `n`. Fewer than `n` does not mean the end of the file: a pipe, a terminal or a slow device hands over whatever it has right now.
- Only a return value of `0` means end of file. `-1` means an error (check `errno`). So the reading loop is: read, add what you got, repeat until `0`.
- You do not know the size in advance. Start with a buffer, and grow it with `realloc` (doubling it is a good rule) when it is full. Keep one byte free for the final `'\0'`, and store it yourself: `malloc` and `realloc` do not clear memory, so the byte after your data holds whatever was there before (the tests try to make it junk, so a missing `'\0'` shows up).
- Do not trust a file's reported size: files in `/proc` report a size of `0` but are full of text, and pipes have no size at all. The tests read both.
- Opening a directory with `O_RDONLY` succeeds; `read` then fails with `EISDIR`. Your error path must still free the buffer and close the descriptor.
- `realloc` may move the buffer. Assign its result to a separate variable first: if it returns `NULL`, the old buffer is still yours to free.

## Useful man pages

`man 2 open`, `man 2 read`, `man 2 close`, `man 3 malloc`, `man 3 realloc`
