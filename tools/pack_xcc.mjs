#!/usr/bin/env node
// Pack a built xcc checkout into vendor/xcc for the browser and CI.
//
//   node tools/pack_xcc.mjs <xcc-checkout> <out-dir> <xcc-sha>
//
// Writes <out-dir>/cc.wasm, <out-dir>/sysroot.json and <out-dir>/LICENSE.
// sysroot.json maps paths under /usr (e.g. "include/stdio.h",
// "lib/wlibc.a") to {"text": ...} or {"base64": ...}. The browser worker
// and tools/run_xcc.mjs mount it at /usr, where xcc looks for headers and
// libraries.
import fs from 'node:fs';
import path from 'node:path';

const [src, out, sha] = process.argv.slice(2);
if (!src || !out || !sha) {
  console.error('usage: pack_xcc.mjs <xcc-checkout> <out-dir> <sha>');
  process.exit(1);
}

// Same rewrite as xcc's tool/pack_libs.js: relative includes become plain.
const fixIncludes = (text) =>
  text.replace(/^(#include\s+)"\..+\/([\w\d\-_.]+)"$/gm, '$1"$2"');

const files = {};
function addText(rel, abs) {
  files[rel] = { text: fixIncludes(fs.readFileSync(abs, 'utf8')) };
}
function walk(dir, prefix) {
  for (const name of fs.readdirSync(dir).sort()) {
    const abs = path.join(dir, name);
    const rel = `${prefix}/${name}`;
    if (fs.statSync(abs).isDirectory()) walk(abs, rel);
    else if (name.endsWith('.h')) addText(rel, abs);
  }
}
walk(path.join(src, 'include'), 'include');
addText('include/wasi.h', path.join(src, 'libsrc/_wasm/wasi.h'));
for (const lib of ['wcrt0.a', 'wlibc.a']) {
  files[`lib/${lib}`] = {
    base64: fs.readFileSync(path.join(src, 'lib', lib)).toString('base64'),
  };
}

fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(src, 'cc.wasm'), path.join(out, 'cc.wasm'));
fs.copyFileSync(path.join(src, 'LICENSE'), path.join(out, 'LICENSE'));
fs.writeFileSync(
  path.join(out, 'sysroot.json'),
  JSON.stringify({ xcc: sha, files }),
);
fs.writeFileSync(path.join(out, 'VERSION'), `${sha}\n`);
console.log(`packed ${Object.keys(files).length} sysroot files into ${out}`);
