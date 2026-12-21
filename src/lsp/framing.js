// Language Server Protocol framing: "Content-Length: N\r\n\r\n" + N bytes
// of UTF-8 JSON. clangd reads and writes these on its stdin and stdout.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Frame one JSON message for clangd's stdin. Returns the header (with the
 * blank line) and the body as separate chunks: the patched clangd reads one
 * chunk per read call, so the header and the body arrive in different reads
 * (image/clangd/0001-wait-for-stdin.patch).
 *
 * @param {string} json
 * @returns {Uint8Array[]}
 */
export function frameMessage(json) {
  const body = encoder.encode(json);
  return [encoder.encode(`Content-Length: ${body.length}\r\n`), encoder.encode('\r\n'), body];
}

/**
 * Splits clangd's stdout, fed byte by byte (as emscripten's stdout device
 * delivers it) or in chunks, into JSON message strings.
 */
export class MessageReader {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.header = '';
    this.body = null; // Uint8Array being filled, once the header is complete
    this.filled = 0;
  }

  /** @param {number} byte */
  pushByte(byte) {
    if (this.body) {
      this.body[this.filled++] = byte;
      if (this.filled === this.body.length) this.finish();
      return;
    }
    this.header += String.fromCharCode(byte);
    if (this.header.length > 4096) this.header = this.header.slice(-64); // garbage: resync
    if (!this.header.endsWith('\r\n\r\n')) return;
    const m = /Content-Length:\s*(\d+)/i.exec(this.header);
    this.header = '';
    if (!m) return;
    const length = Number(m[1]);
    if (length === 0) {
      this.onMessage('');
      return;
    }
    this.body = new Uint8Array(length);
    this.filled = 0;
  }

  /** @param {Uint8Array} bytes */
  push(bytes) {
    for (const b of bytes) this.pushByte(b);
  }

  finish() {
    const text = decoder.decode(this.body);
    this.body = null;
    this.filled = 0;
    this.onMessage(text);
  }
}
