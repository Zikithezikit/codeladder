import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTar } from '../src/vm/tar.js';

function withTmp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'vm-tar-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('archive is block aligned and ends with two zero blocks', () => {
  const tar = createTar({ 'a.c': 'int x;\n' });
  assert.equal(tar.length % 512, 0);
  assert.equal(tar.length, 512 + 512 + 1024);
  assert.ok(tar.subarray(tar.length - 1024).every((b) => b === 0));
});

test('header checksum and fields are valid ustar', () => {
  const tar = createTar({ 'hello.txt': 'hi' }, { mtime: 1700000000 });
  const h = tar.subarray(0, 512);
  const field = (off, len) => new TextDecoder().decode(h.subarray(off, off + len)).replace(/\0.*$/s, '');
  assert.equal(field(0, 100), 'hello.txt');
  assert.equal(field(257, 6), 'ustar');
  assert.equal(parseInt(field(124, 12), 8), 2);
  assert.equal(parseInt(field(136, 12), 8), 1700000000);
  assert.equal(parseInt(field(100, 8), 8), 0o644);
  const stored = parseInt(field(148, 8), 8);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
  assert.equal(stored, sum);
});

test('system tar extracts files, contents and modes', () => {
  const bin = new Uint8Array(1500);
  for (let i = 0; i < bin.length; i++) bin[i] = (i * 7) & 0xff;
  const longDir = 'd'.repeat(60) + '/' + 'e'.repeat(60);
  const files = [
    { name: 'run.sh', data: 'echo hi\n', mode: 0o755 },
    { name: 'copy_file.c', data: '#include "copy_file.h"\n// caf\u00e9 \u2713\n' },
    { name: 'empty.txt', data: '' },
    { name: 'data.bin', data: bin },
    { name: 'exact512', data: 'x'.repeat(512) },
    { name: 'sub/dir/nested.txt', data: 'nested\n' },
    { name: `${longDir}/${'f'.repeat(90)}.c`, data: 'long name\n' },
  ];
  const tar = createTar(files);
  withTmp((dir) => {
    writeFileSync(join(dir, 'a.tar'), tar);
    const out = join(dir, 'out');
    execFileSync('mkdir', [out]);
    execFileSync('tar', ['-xf', join(dir, 'a.tar'), '-C', out]);
    for (const f of files) {
      const want = typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : Buffer.from(f.data);
      assert.deepEqual(readFileSync(join(out, f.name)), want, f.name);
    }
    assert.equal(statSync(join(out, 'run.sh')).mode & 0o777, 0o755);
    assert.equal(statSync(join(out, 'copy_file.c')).mode & 0o777, 0o644);
    assert.ok(statSync(join(out, 'sub/dir')).isDirectory());
    const list = execFileSync('tar', ['-tf', join(dir, 'a.tar')], { encoding: 'utf8' }).trim().split('\n');
    assert.ok(list.includes('sub/'));
    assert.ok(list.includes('sub/dir/'));
    assert.ok(list.includes(`${longDir}/${'f'.repeat(90)}.c`));
  });
});

test('accepts a Map and Uint8Array contents', () => {
  const tar = createTar(new Map([['b.h', new TextEncoder().encode('#pragma once\n')]]));
  withTmp((dir) => {
    writeFileSync(join(dir, 'a.tar'), tar);
    const text = execFileSync('tar', ['-xOf', join(dir, 'a.tar'), 'b.h'], { encoding: 'utf8' });
    assert.equal(text, '#pragma once\n');
  });
});

test('rejects unsafe or invalid names', () => {
  for (const name of ['/etc/passwd', '../x', 'a/../b', '', 'dir/', 'a//b', './a']) {
    assert.throws(() => createTar({ [name]: 'x' }), /invalid file name/, name);
  }
  assert.throws(() => createTar({ ['x'.repeat(101)]: 'x' }), /too long/);
  assert.throws(() => createTar([{ name: 'a', data: 'x' }, { name: 'a', data: 'y' }]), /duplicate/);
  assert.throws(() => createTar({ a: 42 }), /string or a Uint8Array/);
});
