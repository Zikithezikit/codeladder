int run(const char *path) {
    char buf[16];
    int fds[2];
    int status;
    pipe(fds);
    int pid = fork();
    if (pid == 0) {
        dup2(fds[1], 1);
        execlp(path, path, (char *)0);
        _exit(127);
    }
    close(fds[1]);
    read(fds[0], buf, sizeof buf);
    write(1, buf, 3);
    waitpid(pid, &status, 0);
    printf("%d\n", status);
    char *p = malloc(10);
    free(p);
    memcpy(buf, "abc", 3);
    return (int)strlen(buf);
}
