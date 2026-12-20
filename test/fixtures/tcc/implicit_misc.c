int f(const char *p) {
    sigaction(2, 0, 0);
    kill(1, 15);
    mmap(0, 4096, 3, 1, -1, 0);
    poll(0, 0, 10);
    opendir(p);
    strerror(2);
    lseek(0, 0, 0);
    mkfifo(p, 0600);
    mkdir(p, 0700);
    return 0;
}
