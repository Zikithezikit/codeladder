static void *work(void *a) { return a; }
int f(void) {
    pthread_t t;
    pthread_create(&t, 0, work, 0);
    return 0;
}
