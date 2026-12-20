/* Correct code: every path out of the critical section unlocks. */
#include <errno.h>
#include <pthread.h>

struct account {
    pthread_mutex_t lock;
    long balance;
};

int account_init(struct account *a) {
    int err = pthread_mutex_init(&a->lock, NULL);
    if (err != 0) {
        errno = err;
        return -1;
    }
    a->balance = 0;
    return 0;
}

int withdraw(struct account *a, long amount) {
    pthread_mutex_lock(&a->lock);
    if (a->balance < amount) {
        pthread_mutex_unlock(&a->lock);
        errno = EAGAIN;
        return -1;
    }
    a->balance -= amount;
    pthread_mutex_unlock(&a->lock);
    return 0;
}

long balance(struct account *a) {
    long b;
    pthread_mutex_lock(&a->lock);
    b = a->balance;
    pthread_mutex_unlock(&a->lock);
    return b;
}
