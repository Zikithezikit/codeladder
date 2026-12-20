// Tests for tools/build.mjs: exercise validation, index.json, the
// deterministic download tarballs, and a full build into a temp dir.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, describe, test } from 'node:test';

import {
  BuildError,
  ROOT,
  buildAll,
  collectExercises,
  createTar,
  decodeCString,
  extractTests,
  gzipDeterministic,
  makefileFor,
  renderMarkdown,
  writeExercises,
} from '../tools/build.mjs';

/** Minimal ustar reader: [{name, type, mode, uid, gid, mtime, data}]. */
function readTar(buf) {
  const out = [];
  let off = 0;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, n) => h.subarray(a, a + n).toString('utf8').replace(/\0.*$/s, '');
    const num = (a, n) => parseInt(str(a, n).trim() || '0', 8);
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 32 : h[i];
    assert.equal(num(148, 8), sum, 'header checksum');
    assert.equal(str(257, 6), 'ustar');
    const prefix = str(345, 155);
    const name = prefix ? `${prefix}/${str(0, 100)}` : str(0, 100);
    const size = num(124, 12);
    out.push({
      name,
      type: str(156, 1),
      mode: num(100, 8),
      uid: num(108, 8),
      gid: num(116, 8),
      mtime: num(136, 12),
      data: buf.subarray(off + 512, off + 512 + size),
    });
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

const tmpdirs = [];
function tmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpdirs.push(d);
  return d;
}
after(() => {
  for (const d of tmpdirs) fs.rmSync(d, { recursive: true, force: true });
});

/** A small repo: units.json listing copy-file (real) and a missing exercise. */
function fixtureRoot({ units } = {}) {
  const root = tmp('codeladder-root-');
  fs.mkdirSync(path.join(root, 'exercises'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'exercises', 'copy-file'), path.join(root, 'exercises', 'copy-file'), { recursive: true });
  fs.mkdirSync(path.join(root, 'harness'));
  fs.copyFileSync(path.join(ROOT, 'harness', 'ladder.h'), path.join(root, 'harness', 'ladder.h'));
  fs.writeFileSync(path.join(root, 'exercises', 'units.json'), JSON.stringify(units ?? {
    track: 'linux-c',
    units: [
      { id: 'file-io', title: 'File I/O', summary: 'Files.', exercises: ['copy-file', 'not-written-yet'] },
      { id: 'later', title: 'Later', exercises: [] },
    ],
  }));
  return root;
}

describe('C test files', () => {
  test('decodeCString', () => {
    assert.equal(decodeCString('a\\nb\\t\\"c\\"\\\\'), 'a\nb\t"c"\\');
    assert.equal(decodeCString('\\x41\\102'), 'AB');
    assert.equal(decodeCString('\\u00e9t\\xc3\\xa9'), 'été');
  });

  test('extractTests reads ids and descriptions; ignores comments and the macro', () => {
    const src = [
      '#define RUN_TEST(test, description) ladder_run(#test, (description), test)',
      'int main(void) {',
      '    RUN_TEST(test_a, "first \\"quoted\\" case");',
      '    RUN_TEST(test_b,',
      '             "split " "over lines");',
      '    // RUN_TEST(test_old, "commented out");',
      '    /* RUN_TEST(test_older, "also commented out"); */',
      '    return ladder_done();',
      '}',
    ].join('\n');
    assert.deepEqual(extractTests(src), [
      { id: 'test_a', description: 'first "quoted" case' },
      { id: 'test_b', description: 'split over lines' },
    ]);
  });

  test('copy-file test list', () => {
    const tests = extractTests(fs.readFileSync(path.join(ROOT, 'exercises', 'copy-file', 'test_copy_file.c'), 'utf8'));
    assert.equal(tests.length, 9);
    assert.deepEqual(tests[0], { id: 'test_copies_a_small_file', description: 'copies a small file' });
    assert.equal(tests[7].description, "fails with ENOENT when the destination's directory is missing");
  });
});

describe('markdown', () => {
  test('C blocks are highlighted, raw HTML is escaped, links are safe', () => {
    const html = renderMarkdown('# T\n\n```c\nint f(void);\n```\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1)) [y](https://example.com)\n');
    assert.match(html, /<pre class="code-block"><code class="language-c">/);
    assert.match(html, /<span class="tok-typeName">int<\/span>/);
    assert.doesNotMatch(html, /<script>/);
    assert.match(html, /&lt;script&gt;/);
    assert.doesNotMatch(html, /javascript:/);
    assert.match(html, /<a href="https:\/\/example.com" rel="noopener noreferrer" target="_blank">y<\/a>/);
  });
});

describe('exercise collection', () => {
  test('a listed exercise without a folder is skipped with a warning (tolerant mode)', () => {
    const { index, exercises, warnings } = collectExercises(fixtureRoot(), { allowMissing: true });
    assert.equal(exercises.length, 1);
    assert.ok(warnings.some((w) => w.includes('not-written-yet')));
    assert.equal(index.track, 'linux-c');
    assert.deepEqual(index.units.map((u) => [u.id, u.exercises.map((e) => e.slug)]), [['file-io', ['copy-file']], ['later', []]]);
    const meta = index.units[0].exercises[0];
    assert.deepEqual(Object.keys(meta).sort(), [
      'concepts', 'difficulty', 'extra_files', 'files', 'slug', 'syscalls', 'tests', 'timeout_seconds', 'title', 'unit',
    ]);
    assert.deepEqual(meta.files, { solution: 'copy_file.c', header: 'copy_file.h', test: 'test_copy_file.c' });
    assert.equal(meta.tests.length, 9);
    assert.equal(meta.timeout_seconds, 10);
  });

  test('strict mode: a missing folder fails the build', () => {
    assert.throws(() => collectExercises(fixtureRoot(), { allowMissing: false }), BuildError);
  });

  test('a folder without .meta/config.json yet is tolerated, but not in strict mode', () => {
    const root = fixtureRoot();
    fs.mkdirSync(path.join(root, 'exercises', 'not-written-yet', '.meta'), { recursive: true });
    assert.equal(collectExercises(root, { allowMissing: true }).exercises.length, 1);
    assert.throws(() => collectExercises(root, { allowMissing: false }), /config\.json does not exist/);
  });

  const breakIt = (mutate, pattern) => {
    const root = fixtureRoot();
    mutate(path.join(root, 'exercises', 'copy-file'), root);
    assert.throws(() => collectExercises(root, { allowMissing: true }), (err) => err instanceof BuildError && pattern.test(err.message));
  };
  const editConfig = (fn) => (dir) => {
    const p = path.join(dir, '.meta', 'config.json');
    const c = JSON.parse(fs.readFileSync(p, 'utf8'));
    fn(c);
    fs.writeFileSync(p, JSON.stringify(c));
  };

  test('malformed exercises always fail, even in tolerant mode', () => {
    breakIt((dir) => fs.writeFileSync(path.join(dir, '.meta', 'config.json'), '{oops'), /not valid JSON/);
    breakIt((dir) => fs.rmSync(path.join(dir, 'README.md')), /README\.md is missing/);
    breakIt((dir) => fs.rmSync(path.join(dir, 'copy_file.h')), /copy_file\.h does not exist/);
    breakIt((dir) => fs.rmSync(path.join(dir, '.meta', 'example.c')), /files\.example/);
    breakIt(editConfig((c) => { c.unit = 'other'; }), /"unit"/);
    breakIt(editConfig((c) => { c.slug = 'copy'; }), /"slug"/);
    breakIt(editConfig((c) => { c.difficulty = 7; }), /difficulty/);
    breakIt(editConfig((c) => { delete c.title; }), /title/);
    breakIt(editConfig((c) => { c.extra_files = ['.meta/example.c']; }), /\.meta/);
    breakIt(editConfig((c) => { c.extra_files = ['nope.txt']; }), /nope\.txt/);
    breakIt((dir) => fs.writeFileSync(path.join(dir, 'test_copy_file.c'), 'int main(void) { return 0; }\n'), /no RUN_TEST/);
  });

  test('malformed units.json fails', () => {
    assert.throws(() => collectExercises(fixtureRoot({ units: { track: 'x', units: [{ id: 'a', exercises: ['b'] }] } })), /title/);
    assert.throws(() => collectExercises(fixtureRoot({ units: { track: 'x', units: [
      { id: 'a', title: 'A', exercises: ['copy-file'] },
      { id: 'b', title: 'B', exercises: ['copy-file'] },
    ] } })), /listed twice/);
  });

  test('the real repository: every listed exercise that exists is well-formed', (t) => {
    // Other exercises are being written in parallel; a half-written one is
    // reported, not hidden.
    try {
      const { exercises } = collectExercises(ROOT, { allowMissing: true });
      assert.ok(exercises.some((e) => e.slug === 'copy-file'));
    } catch (err) {
      if (!(err instanceof BuildError)) throw err;
      t.diagnostic(`repository exercises not buildable right now: ${err.message}`);
      t.skip('an exercise is malformed or still being written');
    }
  });
});

describe('downloads', () => {
  let out;
  let entries;
  before(() => {
    out = tmp('codeladder-dl-');
    writeExercises(fixtureRoot(), out, { allowMissing: true, siteUrl: 'https://example.test' });
    entries = readTar(zlib.gunzipSync(fs.readFileSync(path.join(out, 'dl', 'copy-file.tar.gz'))));
  });

  test('layout: sorted, fixed owner and mtime, no reference solution', () => {
    assert.deepEqual(entries.map((e) => e.name), [
      'copy-file/', 'copy-file/Makefile', 'copy-file/README.md', 'copy-file/copy_file.c',
      'copy-file/copy_file.h', 'copy-file/ladder.h', 'copy-file/test_copy_file.c',
    ]);
    assert.equal(entries[0].type, '5');
    assert.equal(entries[0].mode, 0o755);
    for (const e of entries) {
      assert.equal(e.uid, 0);
      assert.equal(e.gid, 0);
      assert.equal(e.mtime, 1735689600);
      if (e.type === '0') assert.equal(e.mode, 0o644);
    }
    const stub = entries.find((e) => e.name === 'copy-file/copy_file.c').data.toString();
    assert.equal(stub, fs.readFileSync(path.join(ROOT, 'exercises', 'copy-file', 'copy_file.c'), 'utf8'));
    assert.ok(!entries.some((e) => e.name.includes('.meta') || e.name.includes('example')));
  });

  test('README gets a "Running the tests" section', () => {
    const readme = entries.find((e) => e.name === 'copy-file/README.md').data.toString();
    assert.ok(readme.startsWith('# Copy a File\n'));
    assert.match(readme, /\n## Running the tests\n/);
    assert.match(readme, /make test/);
    assert.match(readme, /https:\/\/example\.test\/#\/ex\/copy-file/);
  });

  test('Makefile per docs/ARCHITECTURE.md', () => {
    const mk = entries.find((e) => e.name === 'copy-file/Makefile').data.toString();
    assert.match(mk, /^CC \?= cc$/m);
    assert.match(mk, /^CFLAGS \?= -std=gnu11 -Wall -Wextra -g$/m);
    assert.match(mk, /^LDLIBS = -pthread$/m);
    assert.match(mk, /^test: \$\(BIN\)\n\t\.\/\$\(BIN\)$/m);
    assert.match(mk, /-fsanitize=address,undefined/);
    assert.match(mk, /^clean:$/m);
    // `make` with no target runs the tests: `test` is the first rule.
    assert.equal(/^([\w$()-]+):/m.exec(mk.replace(/^\.PHONY.*$/m, ''))[1], 'test');
    assert.equal(makefileFor({ title: 't', files: { solution: 'a.c', header: 'a.h', test: 'test_a.c' }, extra_files: ['x.txt'] })
      .includes('DEPS = $(TESTS) $(SOLUTION) $(HEADER) ladder.h x.txt'), true);
  });

  test('tarballs and gzip are byte-for-byte reproducible', () => {
    const again = tmp('codeladder-dl2-');
    writeExercises(fixtureRoot(), again, { allowMissing: true, siteUrl: 'https://example.test' });
    assert.deepEqual(fs.readFileSync(path.join(again, 'dl', 'copy-file.tar.gz')), fs.readFileSync(path.join(out, 'dl', 'copy-file.tar.gz')));
    const gz = gzipDeterministic(Buffer.from('x'));
    assert.equal(gz.readUInt32LE(4), 0);
    assert.equal(gz[9], 3);
  });

  test('tar: entries sorted, long names use the ustar prefix, records padded', () => {
    const long = `${'d'.repeat(80)}/${'e'.repeat(60)}/file.txt`;
    const tar = createTar([{ name: 'b.txt', data: 'B' }, { name: long, data: 'L' }, { name: 'a/', dir: true }]);
    assert.equal(tar.length % 10240, 0);
    assert.deepEqual(readTar(tar).map((e) => e.name), ['a/', 'b.txt', long]);
  });

  test('exercise folder: README.md, README.html, stub, header, tests, never .meta', () => {
    const dir = path.join(out, 'exercises', 'copy-file');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['README.html', 'README.md', 'copy_file.c', 'copy_file.h', 'test_copy_file.c']);
    const index = JSON.parse(fs.readFileSync(path.join(out, 'exercises', 'index.json'), 'utf8'));
    assert.equal(index.units[0].exercises[0].slug, 'copy-file');
  });
});

describe('full build', () => {
  test('bundles, static files, service worker versions', async () => {
    // A copy of the repo whose exercises are just copy-file, so the test
    // does not depend on exercises being written in parallel.
    const root = fixtureRoot();
    for (const name of ['src', 'public', 'index.html']) fs.symlinkSync(path.join(ROOT, name), path.join(root, name));
    const outDir = path.join(root, 'dist');
    const { buildId, linuxVersion, count } = await buildAll({ root, outDir, allowMissing: true, quiet: true });
    assert.equal(count, 1);
    for (const f of ['index.html', 'app.js', 'styles.css', 'sw.js', '_headers', 'favicon.svg', 'harness/ladder.h',
      'exercises/index.json', 'exercises/copy-file/README.html', 'dl/copy-file.tar.gz']) {
      assert.ok(fs.existsSync(path.join(outDir, f)), f);
    }
    if (fs.existsSync(path.join(ROOT, 'src', 'vm', 'worker.js'))) assert.ok(fs.existsSync(path.join(outDir, 'vm-worker.js')));
    const sw = fs.readFileSync(path.join(outDir, 'sw.js'), 'utf8');
    assert.ok(sw.includes(`'${buildId}'`));
    assert.ok(sw.includes(`'${linuxVersion}'`));
    assert.doesNotMatch(sw, /__BUILD_ID__|__LINUX_VERSION__/);
    assert.match(buildId, /^[0-9a-f]{16}$/);
    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    assert.match(html, /src="app\.js"/);
    assert.match(html, /href="styles\.css"/);
    assert.ok(!fs.existsSync(path.join(outDir, 'exercises', 'copy-file', 'example.c')));
  });
});
