// A minimal ustar (POSIX.1-1988) archive writer, enough for job archives:
// regular files plus the directories that lead to them. The guest unpacks
// them with busybox tar.

const BLOCK = 512;
const encoder = new TextEncoder();

/**
 * Build a tar archive.
 *
 * @param {Object<string, Uint8Array|string>|Map<string, Uint8Array|string>|
 *         Array<{name: string, data: Uint8Array|string, mode?: number}>} files
 *   Relative paths ("a.c", "dir/b.txt") to contents; strings are UTF-8.
 * @param {object} [options]
 * @param {number} [options.mtime]  seconds since the epoch (default: now)
 * @param {number} [options.mode]   mode of regular files (default 0o644)
 * @returns {Uint8Array}
 */
export function createTar(files, options = {}) {
  const mtime = options.mtime ?? Math.floor(Date.now() / 1000);
  const fileMode = options.mode ?? 0o644;
  const entries = normalize(files);

  const parts = [];
  const dirs = new Set();
  for (const { name, data, mode } of entries) {
    const segments = name.split('/');
    for (let i = 1; i < segments.length; i++) {
      const dir = segments.slice(0, i).join('/') + '/';
      if (!dirs.has(dir)) {
        dirs.add(dir);
        parts.push(header(dir, 0, 0o755, mtime, '5'));
      }
    }
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    parts.push(header(name, bytes.length, mode ?? fileMode, mtime, '0'));
    parts.push(bytes);
    const pad = (BLOCK - (bytes.length % BLOCK)) % BLOCK;
    if (pad) parts.push(new Uint8Array(pad));
  }
  parts.push(new Uint8Array(2 * BLOCK)); // end of archive

  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function normalize(files) {
  let list;
  if (Array.isArray(files)) {
    list = files.map((f) => ({ name: f.name, data: f.data, mode: f.mode }));
  } else if (files instanceof Map) {
    list = [...files].map(([name, data]) => ({ name, data }));
  } else {
    list = Object.entries(files).map(([name, data]) => ({ name, data }));
  }
  const seen = new Set();
  for (const f of list) {
    if (typeof f.name !== 'string' || f.name === '' || f.name.startsWith('/') ||
        f.name.endsWith('/') || f.name.split('/').some((s) => s === '' || s === '.' || s === '..')) {
      throw new Error(`tar: invalid file name ${JSON.stringify(f.name)}`);
    }
    if (seen.has(f.name)) throw new Error(`tar: duplicate file name ${f.name}`);
    seen.add(f.name);
    if (typeof f.data !== 'string' && !(f.data instanceof Uint8Array)) {
      throw new Error(`tar: contents of ${f.name} must be a string or a Uint8Array`);
    }
  }
  return list;
}

function header(name, size, mode, mtime, type) {
  const h = new Uint8Array(BLOCK);
  const [prefix, base] = splitName(name);
  h.set(base, 0);                                // name
  octal(h, 100, 8, mode);                        // mode
  octal(h, 108, 8, 0);                           // uid
  octal(h, 116, 8, 0);                           // gid
  octal(h, 124, 12, size);                       // size
  octal(h, 136, 12, mtime);                      // mtime
  h.fill(0x20, 148, 156);                        // checksum (spaces for now)
  h[156] = type.charCodeAt(0);                   // typeflag
  h.set(encoder.encode('ustar\0'), 257);         // magic
  h.set(encoder.encode('00'), 263);              // version
  h.set(encoder.encode('root'), 265);            // uname
  h.set(encoder.encode('root'), 297);            // gname
  h.set(prefix, 345);                            // prefix
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += h[i];
  const chk = sum.toString(8).padStart(6, '0');
  h.set(encoder.encode(chk + '\0 '), 148);
  return h;
}

// ustar names: up to 100 bytes, or a prefix (up to 155 bytes) and a name
// (up to 100 bytes) split at a "/".
function splitName(name) {
  const bytes = encoder.encode(name);
  if (bytes.length <= 100) return [new Uint8Array(0), bytes];
  for (let i = bytes.length - 1; i > 0; i--) {
    if (bytes[i] !== 0x2f) continue;
    if (i <= 155 && bytes.length - i - 1 <= 100 && bytes.length - i - 1 > 0) {
      return [bytes.subarray(0, i), bytes.subarray(i + 1)];
    }
  }
  throw new Error(`tar: file name too long: ${name}`);
}

function octal(h, off, len, value) {
  if (!Number.isInteger(value) || value < 0 || value >= 8 ** (len - 1)) {
    throw new Error(`tar: value out of range: ${value}`);
  }
  h.set(encoder.encode(value.toString(8).padStart(len - 1, '0') + '\0'), off);
}
