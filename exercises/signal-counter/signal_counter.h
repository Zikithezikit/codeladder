#ifndef SIGNAL_COUNTER_H
#define SIGNAL_COUNTER_H

/*
 * Start counting the signals SIGUSR1 and SIGUSR2.
 *
 * Installs a handler for both signals with sigaction(). The handler only
 * adds one to a counter. It is installed with the SA_RESTART flag, so a
 * blocking system call that one of these signals interrupts is restarted
 * instead of failing with EINTR. The dispositions the two signals had
 * before are saved for stop_counting(). Both counts start at 0.
 *
 * Returns 0 on success. On failure returns -1 and leaves errno set by
 * sigaction(); then neither signal's disposition is changed.
 */
int start_counting(void);

/*
 * The number of times sig (SIGUSR1 or SIGUSR2) was delivered since the
 * last start_counting(). For any other signal returns -1 and sets errno
 * to EINVAL.
 */
int signal_count(int sig);

/*
 * Stop counting: give SIGUSR1 and SIGUSR2 back the dispositions they had
 * before start_counting(). The counts keep their values.
 *
 * Returns 0 on success. On failure returns -1 and leaves errno set by
 * sigaction().
 */
int stop_counting(void);

#endif
