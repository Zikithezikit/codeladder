// Parser for the guest agent's console protocol (docs/ARCHITECTURE.md,
// "Running a job"). The agent frames its replies with the ASCII record
// separator (RS, 0x1e), one frame per line:
//
//   <RS>CLREADY            the agent is up and reading commands
//   <RS>CLPONG <id>        reply to "PING <id>"
//   <RS>CLBEGIN <id>       a job's output starts after this line
//   <RS>CLEND <id> <status>  ... and ends before this line
//
// The console is a tty, so every "\n" arrives as "\r\n"; the parser turns
// "\r\n" into "\n" (other "\r" are kept). Text can arrive split anywhere,
// even inside a frame or between "\r" and "\n".

export const RS = '\x1e';

const FRAME = /^CL(READY|PONG|BEGIN|END)(?: (\S+))?(?: (-?\d+))?$/;
// A frame line is short; anything longer after an RS is not a frame.
const MAX_FRAME = 96;

export class ConsoleParser {
  /**
   * @param {object} handlers
   *   onReady()                      CLREADY
   *   onPong(id)                     CLPONG
   *   onBegin(id)                    CLBEGIN
   *   onEnd(id, status, output, truncated)
   *                                  CLEND; output is the text between
   *                                  CLBEGIN and CLEND (see below), cut
   *                                  after maxJobOutput characters
   *   onJobText(id, text)            job output as it streams
   *   onText(text)                   console text outside of any job
   *                                  (boot messages and the like)
   * @param {object} [options]
   * @param {number} [options.maxJobOutput=4194304]  keep at most this many
   *   characters of a job's output (a runaway printf loop must not eat
   *   the page's memory)
   */
  constructor(handlers = {}, options = {}) {
    this.handlers = handlers;
    this.maxJobOutput = options.maxJobOutput ?? 4 * 1024 * 1024;
    this.jobLength = 0;
    this.truncated = false;
    this.pending = '';    // unprocessed text (an incomplete frame, or a lone "\r")
    this.jobId = null;    // id of the job between CLBEGIN and CLEND
    this.jobOutput = [];
  }

  /** Feed decoded console text. */
  push(text) {
    let buf = this.pending + text;
    this.pending = '';
    // A trailing "\r" may be the first half of "\r\n": keep it for later.
    let hold = '';
    if (buf.endsWith('\r')) {
      hold = '\r';
      buf = buf.slice(0, -1);
    }
    buf = buf.replace(/\r\n/g, '\n');

    let pos = 0;
    while (pos < buf.length) {
      const rs = buf.indexOf(RS, pos);
      if (rs < 0) {
        this._text(buf.slice(pos));
        pos = buf.length;
        break;
      }
      if (rs > pos) this._text(buf.slice(pos, rs));
      const nl = buf.indexOf('\n', rs + 1);
      if (nl < 0) {
        if (buf.length - rs <= MAX_FRAME) {
          // Possibly a frame cut in the middle: wait for the rest.
          this.pending = buf.slice(rs);
          pos = buf.length;
          break;
        }
        this._text(RS);
        pos = rs + 1;
        continue;
      }
      const m = nl - rs <= MAX_FRAME ? FRAME.exec(buf.slice(rs + 1, nl)) : null;
      if (!m) {
        // Not ours (a program printed an RS): it is plain text.
        this._text(RS);
        pos = rs + 1;
        continue;
      }
      this._frame(m[1], m[2], m[3]);
      pos = nl + 1;
    }
    this.pending += hold;
  }

  /** Forget any partial state (after a reboot). */
  reset() {
    this.pending = '';
    this.jobId = null;
    this.jobOutput = [];
    this.jobLength = 0;
    this.truncated = false;
  }

  _text(text) {
    if (!text) return;
    if (this.jobId !== null) {
      const room = this.maxJobOutput - this.jobLength;
      if (text.length > room) {
        this.truncated = true;
        text = text.slice(0, Math.max(0, room));
      }
      if (!text) return;
      this.jobLength += text.length;
      this.jobOutput.push(text);
      this.handlers.onJobText?.(this.jobId, text);
    } else {
      this.handlers.onText?.(text);
    }
  }

  _frame(kind, id, status) {
    const h = this.handlers;
    switch (kind) {
      case 'READY':
        // The agent (re)started; a job in progress is lost.
        this.jobId = null;
        this.jobOutput = [];
        this.jobLength = 0;
        this.truncated = false;
        h.onReady?.();
        break;
      case 'PONG':
        h.onPong?.(id ?? '');
        break;
      case 'BEGIN':
        this.jobId = id ?? '';
        this.jobOutput = [];
        this.jobLength = 0;
        this.truncated = false;
        h.onBegin?.(this.jobId);
        break;
      case 'END': {
        let output = this.jobOutput.join('');
        // The agent prints "\n" before CLEND so that the frame starts a
        // line; that newline is not part of the job's output.
        if (output.endsWith('\n') && !this.truncated) output = output.slice(0, -1);
        const truncated = this.truncated;
        this.jobId = null;
        this.jobOutput = [];
        this.jobLength = 0;
        this.truncated = false;
        h.onEnd?.(id ?? '', status === undefined ? NaN : Number(status), output, truncated);
        break;
      }
    }
  }
}
