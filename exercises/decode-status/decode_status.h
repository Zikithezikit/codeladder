#ifndef DECODE_STATUS_H
#define DECODE_STATUS_H

/* What happened to a child, as reported by waitpid. */
enum child_state {
    CHILD_EXITED,    /* it called exit or _exit (or returned from main) */
    CHILD_KILLED,    /* a signal ended it */
    CHILD_STOPPED,   /* a signal stopped (paused) it; seen with WUNTRACED */
    CHILD_CONTINUED  /* SIGCONT resumed it; seen with WCONTINUED */
};

struct child_status {
    enum child_state state;
    int exit_code;   /* CHILD_EXITED: the exit code (0-255); otherwise 0 */
    int signal;      /* CHILD_KILLED: the signal that ended it;
                        CHILD_STOPPED: the signal that stopped it; otherwise 0 */
    int core_dumped; /* CHILD_KILLED: 1 if the kernel wrote a core dump; otherwise 0 */
};

/*
 * Decode a wait status, the int that waitpid stores through its second
 * argument, into *out. Fields that do not apply to the state are set to 0.
 *
 * Returns 0 on success. Returns -1 with errno set to EINVAL if status is
 * not a wait status (none of the four states); *out is then left
 * unchanged.
 */
int decode_status(int status, struct child_status *out);

#endif
