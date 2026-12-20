struct p { int a; };
int f(void) {
    struct p a, b;
    a.a = 1; b.a = 2;
    return a + b;
}
