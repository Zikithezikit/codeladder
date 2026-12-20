#include <stdio.h>
int f(FILE *fp, int fd) {
    return fp == fd;
}
