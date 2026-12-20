#!/usr/bin/env node
// Compile and run C files with the vendored in-browser compiler (xcc's
// cc.wasm) under Node's WASI, the same way the site does in a Web Worker.
//
//   node tools/run_xcc.mjs [--vendor vendor/xcc] <file.c|file.h> ...
//
// .c and .h files are copied into a scratch /work directory. The .c files
// are compiled together; the resulting program's stdout/stderr pass
// through, and the exit code is the program's (or 2 when compiling fails).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WASI } from 'node:wasi';

const args = process.argv.slice(2);
let vendor = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'vendor', 'xcc');
if (args[0] === '--vendor') {
  vendor = args[1];
  args.splice(0, 2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xcc-'));
const usr = path.join(tmp, 'usr');
const work = path.join(tmp, 'work');
fs.mkdirSync(work, { recursive: true });

const sysroot = JSON.parse(fs.readFileSync(path.join(vendor, 'sysroot.json'), 'utf8'));
for (const [rel, entry] of Object.entries(sysroot.files)) {
  const target = path.join(usr, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(
    target,
    entry.base64 !== undefined ? Buffer.from(entry.base64, 'base64') : entry.text,
  );
}

const sources = [];
for (const file of args) {
  const name = path.basename(file);
  fs.copyFileSync(file, path.join(work, name));
  if (name.endsWith('.c')) sources.push(`/work/${name}`);
}

async function runWasm(bytes, argv) {
  const wasi = new WASI({
    version: 'preview1',
    args: argv,
    env: { PWD: '/work', HOME: '/work' },
    preopens: { '/usr': usr, '/work': work, '/tmp': work },
    returnOnExit: true,
  });
  const module = await WebAssembly.compile(bytes);
  const instance = await WebAssembly.instantiate(module, wasi.getImportObject());
  return wasi.start(instance);
}

const cc = fs.readFileSync(path.join(vendor, 'cc.wasm'));
const ccArgs = ['cc', '-Wall', '-I/work', '-o', '/work/a.wasm', ...sources];
const ccStatus = await runWasm(cc, ccArgs);
if (ccStatus !== 0) {
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(2);
}
let status;
try {
  status = await runWasm(fs.readFileSync(path.join(work, 'a.wasm')), ['a.wasm']);
} catch (err) {
  console.error(`runtime trap: ${err.message}`);
  status = 3;
}
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(status);
