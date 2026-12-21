// Parser for clmux's console protocol (docs/ARCHITECTURE.md, "The
// console protocol"). clmux frames its replies with the ASCII record
// separator (RS, 0x1e), one frame per line:
//
//   <RS>CLVERSION <n>      the protocol version clmux speaks, just before
//   <RS>CLREADY            clmux is up and reading commands
//   <RS>CLPONG <id>        reply to "PING <id>"
//   <RS>CLBEGIN <id>       a job's output starts after this line
//   <RS>CLEND <id> <status>  ... and ends before this line
//   <RS>CLPAUSE 1|0        learner processes stopped / running again
//   <RS>CLTOUT <base64>    output of the shell's terminal
//   <RS>CLTOPEN <id>       the shell "TOPEN <id>" asked for runs
//   <RS>CLTEXIT            the shell ended
//   <RS>CLPUT <id> <status>  "PUT <id>" is done
//   <RS>CLFILE <dir> <name> p|t <base64>|-  the watched file (on WATCH,
//                          then each time it changed); p: exactly what the
//                          last PUT wrote to it, t: anything else
//   <RS>CLFG 1 <name> | CLFG 0  a program is / is no longer in the foreground
//
// Between CLBEGIN and CLEND only the job frames (and CLVERSION, which marks
// clmux starting again, like CLREADY) count: clmux sends nothing else during
// a job, so anything else there is the job's own output.
// Terminal bytes only ever arrive base64-encoded, and are handed on
// decoded, never parsed again.
//
// The console is a tty, so every "\n" arrives as "\r\n"; the parser turns
// "\r\n" into "\n" (other "\r" are kept). Text can arrive split anywhere,
// even inside a frame or between "\r" and "\n".

export const RS = '\x1e';

/** The CLVERSION this page speaks (image/guest/clmux.c, PROTOCOL_VERSION). */
export const PROTOCOL_VERSION = 2;

const JOB_FRAME = /^CL(READY|PONG|BEGIN|END)(?: (\S+))?(?: (-?\d+))?$/;
// Like CLREADY, it marks clmux starting, so it counts inside a job too.
const VERSION_FRAME = /^CLVERSION (\d+)$/;
const B64 = '[A-Za-z0-9+/]*={0,2}';
const SHELL_FRAMES = {
  TOUT: new RegExp(`^CLTOUT (${B64})$`),
  FILE: new RegExp(`^CLFILE (\\S+) (\\S+) ([pt]) (-|${B64})$`),
  FG: /^CLFG (?:1 (\S+)|0)$/,
  PAUSE: /^CLPAUSE ([01])$/,
  PUT: /^CLPUT (\S+) (-?\d+)$/,
  TOPEN: /^CLTOPEN (\S+)$/,
  TEXIT: /^CLTEXIT$/,
};
// The longest line (RS included) each frame can be; anything longer after
// an RS is not a frame. CLTOUT carries 3072 bytes, CLFILE up to 200 000.
const MAX_FRAME = 96;
const MAX_LONG_FRAME = { 'CLTOUT ': 4200, 'CLFILE ': 270_000 };

export class ConsoleParser {
  /**
   * @param {object} handlers
   *   onVersion(n)                   CLVERSION (a number)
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
   *   onPause(paused)                CLPAUSE (true: stopped)
   *   onShellOutput(bytes)           CLTOUT, decoded (a Uint8Array)
   *   onShellOpen(id)                CLTOPEN
   *   onShellExit()                  CLTEXIT
   *   onPut(id, status)              CLPUT
   *   onFile(dir, name, data, fromPage)
   *                                  CLFILE; data is a Uint8Array, or
   *                                  null for a file over the limit;
   *                                  fromPage: the tag is p (the file is
   *                                  what the last PUT wrote to it)
   *   onForeground(busy, name)       CLFG (name is '' when not busy)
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
    // A long frame (a CLFILE) still arriving: add to it without scanning
    // it all again. (The general path below would only wait as well.)
    if (this.pending.length > MAX_FRAME && !text.includes('\n') &&
        this.pending.length + text.length <= this._limit(this.pending, 0)) {
      this.pending += text;
      return;
    }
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
        if (buf.length - rs <= this._limit(buf, rs)) {
          // Possibly a frame cut in the middle: wait for the rest.
          this.pending = buf.slice(rs);
          pos = buf.length;
          break;
        }
        this._text(RS);
        pos = rs + 1;
        continue;
      }
      if (nl - rs > this._limit(buf, rs) || !this._frame(buf.slice(rs + 1, nl))) {
        // Not ours (a program printed an RS): it is plain text.
        this._text(RS);
        pos = rs + 1;
        continue;
      }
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

  /** The longest frame line (RS included) that can start at buf[rs]. */
  _limit(buf, rs) {
    if (this.jobId !== null) return MAX_FRAME;
    return MAX_LONG_FRAME[buf.slice(rs + 1, rs + 8)] ?? MAX_FRAME;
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

  /** Handle one frame line (without RS); false if it is not a frame. */
  _frame(line) {
    const v = VERSION_FRAME.exec(line);
    if (v) {
      this.handlers.onVersion?.(Number(v[1]));
      return true;
    }
    const m = JOB_FRAME.exec(line);
    if (m) {
      this._jobFrame(m[1], m[2], m[3]);
      return true;
    }
    if (this.jobId !== null) return false;
    const h = this.handlers;
    let f;
    if ((f = SHELL_FRAMES.TOUT.exec(line))) {
      const bytes = decodeBase64(f[1]);
      if (!bytes) return false;
      h.onShellOutput?.(bytes);
    } else if ((f = SHELL_FRAMES.FILE.exec(line))) {
      const data = f[4] === '-' ? null : decodeBase64(f[4]);
      if (data === undefined) return false;
      h.onFile?.(f[1], f[2], data, f[3] === 'p');
    } else if ((f = SHELL_FRAMES.FG.exec(line))) {
      h.onForeground?.(f[1] !== undefined, f[1] ?? '');
    } else if ((f = SHELL_FRAMES.PAUSE.exec(line))) {
      h.onPause?.(f[1] === '1');
    } else if ((f = SHELL_FRAMES.PUT.exec(line))) {
      h.onPut?.(f[1], Number(f[2]));
    } else if ((f = SHELL_FRAMES.TOPEN.exec(line))) {
      h.onShellOpen?.(f[1]);
    } else if (SHELL_FRAMES.TEXIT.test(line)) {
      h.onShellExit?.();
    } else {
      return false;
    }
    return true;
  }

  _jobFrame(kind, id, status) {
    const h = this.handlers;
    switch (kind) {
      case 'READY':
        // clmux (re)started; a job in progress is lost.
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
        // clmux prints "\n" before CLEND so that the frame starts a line;
        // that newline is not part of the job's output.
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

/** base64 to bytes; undefined if it is not valid base64. */
function decodeBase64(text) {
  let bin;
  try {
    bin = atob(text);
  } catch {
    return undefined;
  }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
