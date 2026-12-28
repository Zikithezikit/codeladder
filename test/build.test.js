// Tests for tools/build.mjs: exercise validation, index.json, the
// deterministic download tarballs, and a full build into a temp dir.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, describe, test } from 'node:test';

import {
  ALLOW_MISSING_DEFAULT,
  BuildError,
  ROOT,
  allowMissingFrom,
  buildAll,
  bundledPackages,
  collectExercises,
  createTar,
  decodeCString,
  downloadReadme,
  extractDemos,
  extractTests,
  guestFiles,
  gzipDeterministic,
  highlightC,
  linuxFill,
  makefileFor,
  perTestSeconds,
  renderMarkdown,
  signatureParts,
  splitLesson,
  thirdPartyLicenses,
  writeExercises,
} from '../tools/build.mjs';
import { perTestTimeout } from '../src/runner/run.js';
import { headersFor, parseHeaders } from '../tools/serve.mjs';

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
    const source = fs.readFileSync(path.join(ROOT, 'exercises', 'copy-file', 'test_copy_file.c'), 'utf8');
    const tests = extractTests(source);
    assert.equal(tests.length, (source.match(/^\s*RUN_TEST\(/gm) ?? []).length);
    assert.ok(tests.length >= 9);
    assert.deepEqual(tests[0], { id: 'test_copies_a_small_file', description: 'copies a small file' });
    assert.ok(tests.every((t) => t.id.startsWith('test_') && t.description.length > 10));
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

describe('prototypes', () => {
  const parts = (code) => signatureParts(code).map(([from, to]) => code.slice(from, to));

  test('break after the name and between parameters', () => {
    assert.deepEqual(parts('int copy_file(const char *src, const char *dst);'),
      ['int copy_file(', 'const char *src,', 'const char *dst);']);
    assert.deepEqual(parts('struct counter *counter_create(void);'), ['struct counter *counter_create(', 'void);']);
  });

  test('a function pointer parameter stays whole', () => {
    assert.deepEqual(parts('int redirect(const char *path, void (*callback)(void *arg, int n), void *arg);'),
      ['int redirect(', 'const char *path,', 'void (*callback)(void *arg, int n),', 'void *arg);']);
  });

  test('other code has none', () => {
    assert.deepEqual(parts('struct bank {\n    long balance[16]; /* accounts (0, 1) */\n};\nputs("a, b");\n    int x = f(a, b);\n'), []);
  });

  test('highlighting marks each part and changes no text', () => {
    const code = '#define N 32\n\nint write_record(int fd, off_t index, const char *record);\nvoid done(void);\n';
    const html = highlightC(code);
    assert.equal(html.replace(/<[^>]+>/g, ''), code);
    assert.equal(html.match(/<span class="sig-part">/g).length, 6);
    assert.equal(html.match(/<span/g).length, html.match(/<\/span>/g).length);
    assert.match(html, /<span class="sig-part"><span class="tok-typeName">int<\/span> [^<]*(<span[^>]*>)?write_record/);
  });
});

const LESSON = `# Title

Hook line.

## In this lesson

- a thing

\`\`\`console
$ echo '## Demo: not a heading'
\`\`\`

## Idea

Learn text.

## Demo: x

Example text.

\`\`\`c x.c
int main(void) { return 0; }
\`\`\`

## After the demo

Still the example.

## Your turn

Exercise text.

## Summary

Done.
`;

describe('lesson steps and demos', () => {
  test('splitLesson puts each heading range in its step', () => {
    const { head, learn, example, exercise } = splitLesson(LESSON);
    assert.equal(head, '# Title\n\nHook line.\n\n');
    assert.match(learn, /^## In this lesson\n/);
    assert.match(learn, /## Idea\n\nLearn text\.\n\n$/);
    assert.match(learn, /echo '## Demo: not a heading'/);
    assert.doesNotMatch(learn, /## Demo: x/);
    assert.match(example, /^## Demo: x\n/);
    assert.match(example, /## After the demo\n\nStill the example\.\n\n$/);
    assert.doesNotMatch(example, /Your turn/);
    assert.match(exercise, /^## Your turn\n/);
    assert.match(exercise, /## Summary\n\nDone\.\n$/);
    assert.equal(head + learn + example + exercise, LESSON);
  });

  test('splitLesson leaves a missing section empty', () => {
    const noDemo = splitLesson('# T\n\n## A\n\ntext\n\n## Your turn\n\ngo\n');
    assert.equal(noDemo.example, '');
    assert.match(noDemo.learn, /## A/);
    assert.match(noDemo.exercise, /^## Your turn/);
    assert.deepEqual(splitLesson('# T\n\nhook\n'), { head: '# T\n\nhook\n', learn: '', example: '', exercise: '' });
  });

  test('extractDemos finds every c name.c block', () => {
    const md = `${LESSON}\n\`\`\`c second.c\n#include <stdio.h>\n\`\`\`\n\n\`\`\`c\nno_name();\n\`\`\`\n\n\`\`\`console\n$ ./x\n\`\`\`\n`;
    assert.deepEqual(extractDemos(md), [
      { name: 'x.c', source: 'int main(void) { return 0; }\n' },
      { name: 'second.c', source: '#include <stdio.h>\n' },
    ]);
    assert.deepEqual(extractDemos('# T\n'), []);
  });

  test('extractDemos fails on a repeated name or a name that is not a plain file name', () => {
    assert.throws(() => extractDemos('```c a.c\nx\n```\n\n```c a.c\ny\n```\n'), /a\.c.*twice/);
    assert.throws(() => extractDemos('```c ../a.c\nx\n```\n'), /plain file name/);
  });

  test('a lesson with a repeated demo name fails the build', () => {
    const root = fixtureRoot();
    const file = path.join(root, 'exercises', 'copy-file', 'README.md');
    fs.appendFileSync(file, '\n```c upper.c\nint x;\n```\n');
    assert.throws(() => collectExercises(root, { allowMissing: true }), /exercises\/copy-file.*upper\.c.*twice/s);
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
      'built', 'concepts', 'demos', 'difficulty', 'extra_files', 'files', 'slug', 'syscalls', 'tests', 'timeout_seconds', 'title', 'unit',
    ]);
    assert.deepEqual(meta.files, { solution: 'copy_file.c', header: 'copy_file.h', test: 'test_copy_file.c' });
    const fixtureTests = fs.readFileSync(path.join(ROOT, 'exercises', 'copy-file', 'test_copy_file.c'), 'utf8');
    assert.equal(meta.tests.length, (fixtureTests.match(/^\s*RUN_TEST\(/gm) ?? []).length);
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
    breakIt(editConfig((c) => { c.built = ' '; }), /"built"/);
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

  test('the line after a pass is optional, and every lesson here has a good one', () => {
    const root = fixtureRoot();
    editConfig((c) => { delete c.built; })(path.join(root, 'exercises', 'copy-file'));
    const { index } = collectExercises(root, { allowMissing: true });
    assert.equal(index.units[0].exercises[0].built, '');

    const { units } = JSON.parse(fs.readFileSync(path.join(ROOT, 'exercises', 'units.json'), 'utf8'));
    const seen = new Set();
    for (const slug of units.flatMap((u) => u.exercises)) {
      const { built } = JSON.parse(fs.readFileSync(path.join(ROOT, 'exercises', slug, '.meta', 'config.json'), 'utf8'));
      assert.match(built ?? '', /^[A-Z`].*[.!?]$/, `${slug}: whole sentences`);
      assert.ok(built.length <= 180, `${slug}: short enough to read at a glance`);
      assert.equal((built.match(/`/g) ?? []).length % 2, 0, `${slug}: backticks in pairs`);
      assert.ok(!seen.has(built), `${slug}: its own line`);
      seen.add(built);
    }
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

  test('Makefile: _GNU_SOURCE survives a CFLAGS override, in both compile rules', () => {
    const mk = entries.find((e) => e.name === 'copy-file/Makefile').data.toString();
    assert.match(mk, /^override CPPFLAGS \+= -D_GNU_SOURCE$/m);
    const rules = mk.split('\n').filter((l) => l.startsWith('\t$(CC)'));
    assert.equal(rules.length, 2);
    for (const r of rules) assert.match(r, /^\t\$\(CC\) \$\(CPPFLAGS\) \$\(CFLAGS\) /);
  });

  test('Makefile: LADDER_TIMEOUT is the per-test limit the website uses', () => {
    const meta = (t) => ({ title: 't', files: { solution: 'a.c', header: 'a.h', test: 'test_a.c' }, extra_files: [], timeout_seconds: t });
    for (const t of [1, 2, 3, 4, 5, 9, 10, 11, 15, 20, 30, 45, 60, 600]) {
      assert.equal(perTestSeconds(meta(t)), perTestTimeout(meta(t)), `timeout_seconds ${t}`);
      assert.match(makefileFor(meta(t)), new RegExp(`^LADDER_TIMEOUT \\?= ${perTestTimeout(meta(t))}$`, 'm'));
    }
    const mk = entries.find((e) => e.name === 'copy-file/Makefile').data.toString();
    assert.match(mk, /^LADDER_TIMEOUT \?= 5$/m); // copy-file: timeout_seconds 10
  });

  test('README: LADDER_ONLY is explained as a partial run', () => {
    const readme = downloadReadme('# T\n', {
      slug: 's', files: { solution: 'a.c', header: 'a.h', test: 'test_a.c' }, tests: [{ id: 'test_x' }],
    }, 'https://example.test');
    assert.match(readme, /`LADDER_ONLY=test_x \.\/test_a` runs only that test/);
    assert.match(readme, /without `LADDER_ONLY` set/);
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

  test('exercise folder: README.md, README.html, Makefile, stub, header, tests, never .meta', () => {
    const dir = path.join(out, 'exercises', 'copy-file');
    assert.deepEqual(fs.readdirSync(dir).sort(),
      ['Makefile', 'README.html', 'README.md', 'copy_file.c', 'copy_file.h', 'demo', 'test_copy_file.c']);
    // The terminal's folder gets the same Makefile as the download.
    const mk = entries.find((e) => e.name === 'copy-file/Makefile').data.toString();
    assert.equal(fs.readFileSync(path.join(dir, 'Makefile'), 'utf8'), mk);
    const index = JSON.parse(fs.readFileSync(path.join(out, 'exercises', 'index.json'), 'utf8'));
    assert.equal(index.units[0].exercises[0].slug, 'copy-file');
  });

  test('index.json lists demos, and each is written to demo/ as in the README', () => {
    const index = JSON.parse(fs.readFileSync(path.join(out, 'exercises', 'index.json'), 'utf8'));
    assert.deepEqual(index.units[0].exercises[0].demos, ['upper.c']);
    const readme = fs.readFileSync(path.join(ROOT, 'exercises', 'copy-file', 'README.md'), 'utf8');
    const [demo] = extractDemos(readme);
    assert.equal(demo.name, 'upper.c');
    assert.equal(fs.readFileSync(path.join(out, 'exercises', 'copy-file', 'demo', 'upper.c'), 'utf8'), demo.source);
    assert.ok(readme.includes(demo.source));
    assert.match(demo.source, /^\/\* upper\.c: copy stdin to stdout/);
  });

  test('README.html has the four step sections in order', () => {
    const html = fs.readFileSync(path.join(out, 'exercises', 'copy-file', 'README.html'), 'utf8');
    const steps = [...html.matchAll(/<section data-step="(\w+)">/g)].map((m) => m[1]);
    assert.deepEqual(steps, ['head', 'learn', 'example', 'exercise']);
    assert.equal((html.match(/<\/section>/g) ?? []).length, 4);
    const at = (needle) => html.indexOf(needle);
    assert.ok(at('<h1>Copy a File</h1>') < at('data-step="learn"'));
    assert.ok(at('data-step="learn"') < at('Opening both files') && at('Partial writes') < at('data-step="example"'));
    assert.ok(at('data-step="example"') < at('Demo: an uppercase filter') && at('Cleaning up after an error') < at('data-step="exercise"'));
    assert.ok(at('data-step="exercise"') < at('Your turn'));
  });
});

describe('third-party licenses', () => {
  test('bundledPackages finds each package root and its license files', () => {
    const cwd = tmp('codeladder-nm-');
    const pkg = (dir, json, files = {}) => {
      fs.mkdirSync(path.join(cwd, dir), { recursive: true });
      fs.writeFileSync(path.join(cwd, dir, 'package.json'), JSON.stringify(json));
      for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(cwd, dir, name), text);
    };
    pkg('node_modules/@scope/a', { name: '@scope/a', version: '1.0.0', license: 'MIT', repository: { url: 'git+https://example.test/a.git' } },
      { LICENSE: 'MIT text\n', 'README.md': 'not a license' });
    // A nested package.json without a name (e.g. dist/package.json with
    // only "type") is not the package root.
    pkg('node_modules/@scope/a/dist', { type: 'module' });
    fs.writeFileSync(path.join(cwd, 'node_modules/@scope/a/dist/index.js'), '');
    pkg('node_modules/b', { name: 'b', version: '2.0.0', license: 'ISC' }, { 'LICENSE.md': 'ISC text' });
    fs.writeFileSync(path.join(cwd, 'node_modules/b/index.js'), '');
    pkg('node_modules/c', { name: 'c', version: '3.0.0' });
    fs.writeFileSync(path.join(cwd, 'node_modules/c/index.js'), '');
    const packages = bundledPackages([
      'src/main.js', 'node_modules/b/index.js', 'node_modules/@scope/a/dist/index.js', 'node_modules/c/index.js',
    ], cwd);
    assert.deepEqual(packages.map((p) => [p.name, p.version, p.license, p.files.map((f) => f[0])]), [
      ['@scope/a', '1.0.0', 'MIT', ['LICENSE']],
      ['b', '2.0.0', 'ISC', ['LICENSE.md']],
      ['c', '3.0.0', 'unknown', []],
    ]);
    assert.equal(packages[0].homepage, 'https://example.test/a');
    const text = thirdPartyLicenses(packages.slice(0, 2));
    assert.match(text, /^- @scope\/a 1\.0\.0 \(MIT\)$/m);
    assert.match(text, /--- LICENSE\n\nMIT text\n/);
    assert.match(text, /linux\/SOURCES\.md/);
  });
});

describe('build modes', () => {
  test('strict by default; --allow-missing relaxes it; --strict wins', () => {
    assert.equal(ALLOW_MISSING_DEFAULT, false);
    assert.equal(allowMissingFrom(new Set(), {}), false);
    assert.equal(allowMissingFrom(new Set(['--allow-missing']), {}), true);
    assert.equal(allowMissingFrom(new Set(), { CODELADDER_ALLOW_MISSING: '1' }), true);
    assert.equal(allowMissingFrom(new Set(['--allow-missing', '--strict']), {}), false);
    assert.equal(allowMissingFrom(new Set(['--allow-missing']), { CODELADDER_STRICT: '1' }), false);
  });

  test('a strict build needs vendor/linux and the VM worker', async () => {
    const root = fixtureRoot({ units: { track: 'linux-c', units: [{ id: 'file-io', title: 'File I/O', exercises: ['copy-file'] }] } });
    for (const name of ['src', 'public', 'index.html']) fs.symlinkSync(path.join(ROOT, name), path.join(root, name));
    const outDir = path.join(root, 'dist');
    await assert.rejects(buildAll({ root, outDir, allowMissing: false, quiet: true }), (err) =>
      err instanceof BuildError && /vendor\/linux/.test(err.message));
    // With a guest but without the worker.
    const src = path.join(root, 'src-copy');
    fs.cpSync(path.join(ROOT, 'src'), src, { recursive: true });
    fs.rmSync(path.join(src, 'vm', 'worker.js'));
    fs.unlinkSync(path.join(root, 'src'));
    fs.renameSync(src, path.join(root, 'src'));
    fs.mkdirSync(path.join(root, 'vendor', 'linux'), { recursive: true });
    await assert.rejects(buildAll({ root, outDir, allowMissing: false, quiet: true }), (err) =>
      err instanceof BuildError && /worker\.js/.test(err.message));
  });
});

describe('vendor/linux licenses', () => {
  const dir = path.join(ROOT, 'vendor', 'linux');
  const sources = fs.readFileSync(path.join(dir, 'SOURCES.md'), 'utf8');

  test('SOURCES.md links only license files that exist, and every one of them', () => {
    const linked = new Set([...sources.matchAll(/\(licenses\/([^)\s]+)\)/g)].map((m) => m[1]));
    const shipped = fs.readdirSync(path.join(dir, 'licenses'), { withFileTypes: true })
      .map((entry) => entry.name + (entry.isDirectory() ? '/' : ''));
    assert.deepEqual([...linked].sort(), [...shipped].sort());
    for (const name of ['GPL-2.0.txt', 'LGPL-2.1.txt', 'GPL-3.0.txt', 'LGPL-3.0.txt', 'linux-COPYING.txt']) {
      assert.ok(shipped.includes(name), name);
    }
    assert.match(fs.readFileSync(path.join(dir, 'licenses', 'GPL-2.0.txt'), 'utf8'), /GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991/);
  });

  test('vendor/linux/licenses is image/licenses (what image/build.sh copies)', () => {
    const texts = (from) => Object.fromEntries(fs.readdirSync(from, { recursive: true }).sort()
      .filter((name) => fs.statSync(path.join(from, name)).isFile())
      .map((name) => [name, fs.readFileSync(path.join(from, name), 'utf8')]));
    assert.deepEqual(texts(path.join(dir, 'licenses')), texts(path.join(ROOT, 'image', 'licenses')));
  });

  test('strace is listed under its real license, and the source is described', () => {
    assert.match(sources, /^\| strace \| [^|]+ \| LGPL-2\.1-or-later/m);
    assert.match(sources, /^## Corresponding source$/m);
    assert.match(sources, /image\/build\.sh sources/);
  });
});

describe("the guest's files", () => {
  // TinyEMU's file list: a header, then "." closes a folder.
  const list = `Version: 1

100644 0 0 5 1767225600 motd 2
040755 0 0 1767225600 usr
040755 0 0 1767225600 bin
100755 0 0 70 1767225600.5 mandoc 3
120777 0 0 1767225600 man mandoc
120777 0 0 1767225600 less /usr/bin/gone
.
040755 0 0 1767225600 share
040755 0 0 1767225600 man
040755 0 0 1767225600 man2
100644 0 0 900 1767225600 open.2.gz 4
120777 0 0 1767225600 openat.2.gz open.2.gz
100644 0 0 900 1767225600 read.2.gz a
120777 0 0 1767225600 readv.2.gz ../man2/read.2.gz
.
100644 0 0 900 1767225600 mandoc.db b
.
.
.
`;

  test('guestFiles gives every file its id, and a link its file\'s', () => {
    assert.deepEqual(Object.fromEntries(guestFiles(list)), {
      motd: 2,
      'usr/bin/mandoc': 3,
      'usr/share/man/man2/open.2.gz': 4,
      'usr/share/man/man2/read.2.gz': 10,
      'usr/share/man/mandoc.db': 11,
      'usr/bin/man': 3,
      'usr/share/man/man2/openat.2.gz': 4,
      'usr/share/man/man2/readv.2.gz': 10,
    });
    assert.throws(() => guestFiles('Version: 1\n\nnonsense\n'), (err) => err instanceof BuildError && /nonsense/.test(err.message));
  });

  test("the service worker's list: all but the manual pages, and those the lessons name", () => {
    const lesson = (readme) => [{ slug: 'copy-file', readme }];
    assert.deepEqual(linuxFill(guestFiles(list), []), [[1, 3], [11, 11]]);
    assert.deepEqual(linuxFill(guestFiles(list), lesson('`man 2 openat`, `man 2 open` and man 2 read')), [[1, 4], [11, 11]]);
    assert.throws(() => linuxFill(guestFiles(list), lesson('`man 2 fork`')), (err) =>
      err instanceof BuildError && /copy-file.*man 2 fork/.test(err.message));
  });

  test('every manual page a lesson names is in vendor/linux', () => {
    const files = guestFiles(fs.readFileSync(path.join(ROOT, 'vendor', 'linux', 'rootfs', 'files', '1'.padStart(16, '0')), 'utf8'));
    const { exercises } = collectExercises(ROOT);
    const count = (ranges) => ranges.reduce((sum, [first, last]) => sum + last - first + 1, 0);
    assert.ok(count(linuxFill(files, exercises)) > count(linuxFill(files, [])) + 50);
    assert.ok(count(linuxFill(files, exercises)) < 500, 'far from all 1,900 pages');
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
    for (const f of ['index.html', 'app.js', 'styles.css', 'sw.js', '_headers', '404.html', 'icon.svg', 'icon.png', 'apple-touch-icon.png', 'logo.svg', 'harness/ladder.h',
      'exercises/index.json', 'exercises/copy-file/README.html', 'dl/copy-file.tar.gz', 'THIRD_PARTY_LICENSES.txt']) {
      assert.ok(fs.existsSync(path.join(outDir, f)), f);
    }
    const third = fs.readFileSync(path.join(outDir, 'THIRD_PARTY_LICENSES.txt'), 'utf8');
    for (const name of ['@codemirror/view', '@codemirror/state', '@lezer/common', '@lezer/highlight', 'style-mod', 'crelt',
      'w3c-keyname', '@marijn/find-cluster-break', '@xterm/xterm', '@xterm/addon-fit']) {
      assert.match(third, new RegExp(`^- ${name.replace(/[/.]/g, '\\$&')} \\S+ \\(MIT\\)$`, 'm'), name);
    }
    assert.ok((third.match(/Permission is hereby granted/g) ?? []).length >= 8);
    // The fonts come from the stylesheet's build, with their OFL text.
    for (const name of ['@fontsource-variable/atkinson-hyperlegible-next', '@fontsource-variable/atkinson-hyperlegible-mono']) {
      assert.match(third, new RegExp(`^- ${name.replace(/[/.]/g, '\\$&')} \\S+ \\(OFL-1\\.1\\)$`, 'm'), name);
    }
    assert.equal((third.match(/SIL OPEN FONT LICENSE Version 1\.1/g) ?? []).length, 2);
    const fonts = fs.readdirSync(path.join(outDir, 'fonts')).sort();
    assert.ok(fonts.length >= 4 && fonts.every((f) => /^atkinson-hyperlegible-(next|mono)-latin(-ext)?-wght-(normal|italic)-\w+\.woff2$/.test(f)), fonts.join(' '));
    const styles = fs.readFileSync(path.join(outDir, 'styles.css'), 'utf8');
    // Relative URLs, so the site also works under a sub-path.
    const used = [...styles.matchAll(/url\("?([^")]+)"?\)/g)].map((m) => m[1]).filter((u) => u.endsWith('.woff2'));
    assert.deepEqual(used.map((u) => u.replace(/^\.\/fonts\//, '')).sort(), fonts);
    assert.match(fs.readFileSync(path.join(outDir, 'styles.css'), 'utf8'), /\.xterm-helpers/, 'xterm.js stylesheet bundled');
    if (fs.existsSync(path.join(ROOT, 'src', 'vm', 'worker.js'))) assert.ok(fs.existsSync(path.join(outDir, 'vm-worker.js')));
    const sw = fs.readFileSync(path.join(outDir, 'sw.js'), 'utf8');
    assert.ok(sw.includes(`'${buildId}'`));
    assert.ok(sw.includes(`'${linuxVersion}'`));
    assert.doesNotMatch(sw, /'__[A-Z_]+__'/);
    for (const f of fonts) assert.ok(sw.includes(`'/fonts/${f}'`), `${f} in the service worker's shell`);
    // The install skips a file it can't get, so a wrong name would go unnoticed.
    const [, shell] = /const SHELL = \[(.+)\];/.exec(sw);
    for (const [, f] of shell.matchAll(/'\/([^']+)'/g)) assert.ok(fs.existsSync(path.join(outDir, f)), `${f}, in the service worker's shell`);
    const rules = parseHeaders(fs.readFileSync(path.join(outDir, '_headers'), 'utf8'));
    assert.equal(headersFor(rules, '/linux/rootfs/files/0000000000000001')['X-CodeLadder-Linux'], linuxVersion);
    assert.equal(headersFor(rules, '/app.js')['X-CodeLadder-Linux'], undefined);
    assert.match(buildId, /^[0-9a-f]{16}$/);
    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    assert.match(html, /src="app\.js"/);
    assert.match(html, /href="styles\.css"/);
    const preloaded = [...html.matchAll(/<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin>/g)].map((m) => m[1]);
    assert.equal(preloaded.length, 2);
    for (const f of preloaded) assert.ok(fs.existsSync(path.join(outDir, f)), f);
    assert.doesNotMatch(html, /__FONT_/);
    assert.ok(!fs.existsSync(path.join(outDir, 'exercises', 'copy-file', 'example.c')));
  });
});
