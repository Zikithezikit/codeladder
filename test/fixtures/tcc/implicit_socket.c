int f(void) {
    int s = socket(2, 1, 0);
    int sv[2];
    socketpair(1, 1, 0, sv);
    return s;
}
