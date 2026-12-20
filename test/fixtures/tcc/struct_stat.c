int f(const char *path) {
    struct stat st;
    if (stat(path, &st) == -1) return -1;
    return (int)st.st_size;
}
