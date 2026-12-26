// Tests for src/runner/run.js with outputs recorded from the real guest
// (test/fixtures/guest-output/*.json, exercises/copy-file) and a fake VM.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

register('./fixtures/mentor-stub-hooks.mjs', import.meta.url);
const { runExercise, parseJobOutput, runScript, buildJobFiles, perTestTimeout, COMPILE_ALLOWANCE_SECONDS, FLOOD_CHARS } =
  await import('../src/runner/run.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'guest-output', `${name}.json`), 'utf8'));

const TESTS = [
  ['test_copies_a_small_file', 'copies a small file'],
  ['test_copies_an_empty_file', 'copies an empty file'],
  ['test_copies_a_file_larger_than_one_read', 'copies a file larger than one read()'],
  ['test_copies_binary_data_with_zero_bytes', 'copies binary data, including zero bytes'],
  ['test_replaces_the_old_contents_of_the_destination', 'replaces the old contents of the destination'],
  ['test_creates_the_destination_with_mode_0644', 'creates the destination with mode 0644'],
  ['test_fails_with_enoent_when_the_source_is_missing', 'fails with ENOENT when the source is missing'],
  ['test_fails_when_the_destination_directory_is_missing', "fails with ENOENT when the destination's directory is missing"],
  ['test_fails_with_eisdir_when_the_source_is_a_directory', 'fails with EISDIR when the source is a directory'],
].map(([id, description]) => ({ id, description }));

const exercise = {
  slug: 'copy-file',
  title: 'Copy a File',
  files: { solution: 'copy_file.c', header: 'copy_file.h', test: 'test_copy_file.c' },
  timeout_seconds: 10,
  extra_files: [],
  tests: TESTS,
  contents: {
    'copy_file.h': '/* header */\n',
    'test_copy_file.c': '/* tests */\n',
    'ladder.h': '/* harness */\n',
  },
};

/** A fake LinuxVM that answers runJob with a recorded fixture. */
function fakeVM(answer) {
  const jobs = [];
  return {
    jobs,
    async runJob(job) {
      jobs.push(job);
      if (answer instanceof Error) throw answer;
      return { timedOut: answer.status === 137, crashed: false, durationMs: 1234, ...answer };
    },
  };
}

const run = async (name) => {
  const f = fixture(name);
  const vm = fakeVM({ status: f.status, output: f.output });
  const result = await runExercise(vm, exercise, f.source);
  return { result, vm, f };
};

const byId = (result, id) => result.tests.find((t) => t.id === id);

/** A fixture recorded with another exercise: parsed with the tests its START records name. */
const parseFixture = (name) => {
  const f = fixture(name);
  return parseJobOutput(f.output, f.status, {}, f.source);
};

describe('job files', () => {
  test('run.sh matches RUN_SH in tools/check_exercises.py', () => {
    const py = fs.readFileSync(path.join(ROOT, 'tools', 'check_exercises.py'), 'utf8');
    const m = /RUN_SH = """\\\n([\s\S]*?)"""/.exec(py);
    assert.ok(m, 'RUN_SH not found in check_exercises.py');
    const expected = m[1].replace('{test}', 'test_copy_file.c').replace('{solution}', 'copy_file.c').replace('{per_test}', '5');
    assert.equal(runScript(exercise), expected);
  });

  test('per-test timeout is half of timeout_seconds, at least 2', () => {
    assert.equal(perTestTimeout({ timeout_seconds: 10 }), 5);
    assert.equal(perTestTimeout({ timeout_seconds: 7 }), 3);
    assert.equal(perTestTimeout({ timeout_seconds: 3 }), 2);
    assert.equal(perTestTimeout({}), 5);
  });

  test('the stub is replaced by the source; header, tests, harness and extras are included', () => {
    const ex = { ...exercise, extra_files: ['data.bin'], contents: { ...exercise.contents, 'data.bin': new Uint8Array([1, 2]) } };
    const files = buildJobFiles(ex, 'int x;\n');
    assert.deepEqual(Object.keys(files).sort(), ['copy_file.c', 'copy_file.h', 'data.bin', 'ladder.h', 'run.sh', 'test_copy_file.c']);
    assert.equal(files['copy_file.c'], 'int x;\n');
    assert.deepEqual(files['data.bin'], new Uint8Array([1, 2]));
  });

  test('missing contents is an internal error, not an exception', async () => {
    const vm = fakeVM({ status: 0, output: '' });
    const result = await runExercise(vm, { ...exercise, contents: {} }, 'x');
    assert.equal(result.status, 'internal-error');
    assert.match(result.error, /copy_file\.h/);
    assert.equal(vm.jobs.length, 0);
  });

  test('the job time limit is timeout_seconds plus the compile allowance', async () => {
    const { vm } = await run('example');
    assert.equal(vm.jobs[0].timeoutSeconds, 10 + COMPILE_ALLOWANCE_SECONDS);
    assert.ok(vm.jobs[0].files['run.sh'].includes('LADDER_TIMEOUT=5 ./test'));
  });

  test('the result names the job time limit, not just the exercise limit', async () => {
    const { result } = await run('job-timeout');
    assert.equal(result.status, 'timeout');
    assert.equal(result.timeLimitSeconds, 10 + COMPILE_ALLOWANCE_SECONDS);
  });
});

describe('recorded guest outputs', () => {
  test('reference solution: passed', async () => {
    const { result } = await run('example');
    assert.equal(result.status, 'passed');
    assert.deepEqual(result.summary, { passed: 9, failed: 0, total: 9 });
    assert.equal(result.compile.ok, true);
    assert.deepEqual(result.compile.diagnostics, []);
    assert.equal(result.durationMs, 1234);
    for (const t of result.tests) {
      assert.equal(t.status, 'pass');
      assert.equal(t.failure, null);
      assert.deepEqual(t.warnings, []);
      assert.equal(t.output, '');
    }
    assert.deepEqual(result.tests.map((t) => t.description), TESTS.map((t) => t.description));
  });

  test('stub: every test fails with a syscall/errno failure', async () => {
    const { result } = await run('stub');
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.summary, { passed: 0, failed: 9, total: 9 });
    const first = byId(result, 'test_copies_a_small_file');
    assert.equal(first.status, 'fail');
    assert.deepEqual(first.failure, {
      line: 13,
      kind: 'syscall',
      expr: 'copy_file("in.txt", "out.txt")',
      expected: 'success',
      actual: '-1 0',
      errno: { expected: null, actual: '0' },
      hint: null,
    });
    const enoent = byId(result, 'test_fails_with_enoent_when_the_source_is_missing');
    assert.equal(enoent.failure.kind, 'errno');
    assert.deepEqual(enoent.failure.errno, { expected: 'ENOENT', actual: '0' });
  });

  test('compile error: diagnostics, tests not run', async () => {
    const { result } = await run('compile-error');
    assert.equal(result.status, 'compile-error');
    assert.equal(result.compile.ok, false);
    assert.equal(result.compile.output, "copy_file.c:6: error: ';' expected (got 'char')");
    assert.deepEqual(result.compile.diagnostics.map((d) => [d.file, d.line, d.severity]), [['copy_file.c', 6, 'error']]);
    assert.ok(result.tests.every((t) => t.status === 'not-run'));
    assert.deepEqual(result.summary, { passed: 0, failed: 0, total: 9 });
  });

  test('missing header and invalid type are compile errors', async () => {
    for (const name of ['missing-header', 'invalid-type']) {
      const { result } = await run(name);
      assert.equal(result.status, 'compile-error', name);
      assert.equal(result.compile.diagnostics.length, 1, name);
    }
  });

  test('compiler warning, tests pass: warning kept with its hint', async () => {
    const { result } = await run('warning-pass');
    assert.equal(result.status, 'passed');
    assert.equal(result.compile.ok, true);
    assert.equal(result.compile.diagnostics.length, 1);
    const [d] = result.compile.diagnostics;
    assert.equal(d.severity, 'warning');
    assert.equal(d.line, 28);
    assert.equal(d.hint.id, 'implicit-declaration');
  });

  test('crash: SIGSEGV with the signal hint', async () => {
    const { result } = await run('crash');
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.summary, { passed: 7, failed: 2, total: 9 });
    const t = byId(result, 'test_copies_a_file_larger_than_one_read');
    assert.equal(t.status, 'crash');
    assert.deepEqual(t.signal, { number: 11, name: 'SIGSEGV' });
    assert.equal(t.hint.id, 'signal-SIGSEGV');
  });

  test('one test hangs: per-test timeout', async () => {
    const { result } = await run('hang-one');
    assert.equal(result.status, 'failed');
    const t = byId(result, 'test_fails_with_enoent_when_the_source_is_missing');
    assert.equal(t.status, 'timeout');
    assert.equal(t.seconds, 5);
    assert.equal(t.hint.id, 'timeout');
    assert.deepEqual(result.summary, { passed: 8, failed: 1, total: 9 });
  });

  test('whole job killed by the time limit (status 137)', async () => {
    const { result } = await run('job-timeout');
    assert.equal(result.status, 'timeout');
    assert.equal(byId(result, 'test_copies_a_small_file').status, 'timeout');
    // started when the limit hit: also a timeout; its output has the shell's "Killed"
    const second = byId(result, 'test_copies_an_empty_file');
    assert.equal(second.status, 'timeout');
    assert.match(second.output, /Killed/);
    assert.equal(byId(result, 'test_copies_a_file_larger_than_one_read').status, 'not-run');
    assert.deepEqual(result.summary, { passed: 0, failed: 2, total: 9 });
  });

  test('fd leak: warnings with hints, tests still pass', async () => {
    const { result } = await run('fd-leak');
    assert.equal(result.status, 'passed');
    const t = byId(result, 'test_copies_a_small_file');
    assert.equal(t.warnings.length, 1);
    assert.equal(t.warnings[0].kind, 'fd-leak');
    assert.match(t.warnings[0].detail, /^3 -> \/work\/job\/tmp\/ladder-\w+\/in\.txt$/);
    assert.equal(t.warnings[0].hint.id, 'warning-fd-leak');
    assert.equal(byId(result, 'test_fails_with_enoent_when_the_source_is_missing').warnings.length, 0);
  });

  test('zombie warnings', async () => {
    const { result } = await run('zombie');
    assert.equal(result.status, 'passed');
    for (const t of result.tests) {
      assert.equal(t.warnings.length, 1);
      assert.equal(t.warnings[0].kind, 'zombie');
      assert.equal(t.warnings[0].hint.id, 'warning-zombie');
    }
  });

  test('code under test calls exit(): FAIL record of kind exit', async () => {
    const { result } = await run('exit-call');
    const t = byId(result, 'test_fails_with_enoent_when_the_source_is_missing');
    assert.equal(t.status, 'fail');
    assert.equal(t.failure.kind, 'exit');
    assert.equal(t.failure.actual, 'exit(2)');
  });

  test('output printed without a newline is kept and the record still parsed', async () => {
    const { result } = await run('noisy');
    assert.equal(result.status, 'passed');
    assert.equal(byId(result, 'test_copies_a_small_file').output, 'copying in.txt');
    assert.equal(byId(result, 'test_fails_with_eisdir_when_the_source_is_a_directory').output, 'copying folder');
  });

  test('wrong contents: file, int and mem failures', async () => {
    const { result } = await run('wrong-contents');
    assert.equal(result.status, 'failed');
    const small = byId(result, 'test_copies_a_small_file').failure;
    assert.equal(small.kind, 'file');
    assert.equal(small.expr, 'contents of "out.txt"');
    assert.equal(small.expected, '"hello, world\\n"');
    assert.equal(small.actual, '"hello, world"');
    const big = byId(result, 'test_copies_a_file_larger_than_one_read').failure;
    assert.deepEqual([big.kind, big.expected, big.actual], ['int', '1048583', '1048326']);
    const mem = byId(result, 'test_copies_binary_data_with_zero_bytes').failure;
    assert.equal(mem.kind, 'mem');
    assert.equal(mem.line, 56);
    // bytes from 0x7f up are escaped by the harness, so records stay ASCII
    assert.equal(mem.expected, '"A\\x00B\\x00\\x00\\n\\xffC"');
    assert.equal(mem.actual, '"A\\x00B\\x00\\x00\\n\\xff"');
  });

  test('unreadable destination (mode 0222): UNREADABLE EACCES, and an oct failure for the mode', async () => {
    const { result } = await run('unreadable');
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.summary, { passed: 4, failed: 5, total: 9 });
    const small = byId(result, 'test_copies_a_small_file').failure;
    assert.deepEqual([small.kind, small.expected, small.actual], ['file', '"hello, world\\n"', 'UNREADABLE EACCES']);
    const mode = byId(result, 'test_creates_the_destination_with_mode_0644').failure;
    assert.deepEqual([mode.kind, mode.expr, mode.expected, mode.actual], ['oct', 'st.st_mode & 0777', '0644', '0222']);
    const big = byId(result, 'test_copies_a_file_larger_than_one_read').failure;
    assert.deepEqual([big.kind, big.expected, big.actual], ['notnull', 'not NULL', 'NULL']);
  });

  test('a directory where a file should be: UNREADABLE EISDIR, not an empty file', () => {
    const r = parseFixture('rewrites-first-chunk');
    const f = byId(r, 'test_writes_an_empty_message').failure;
    assert.deepEqual([f.kind, f.expr, f.expected, f.actual], ['file', 'contents of "empty.txt"', '""', 'UNREADABLE EISDIR']);
  });

  test('values over 160 bytes: a window around the first difference, lengths and offset', () => {
    const r = parseFixture('rewrites-first-chunk');
    assert.deepEqual(r.summary, { passed: 10, failed: 2, total: 12 });
    const f = byId(r, 'test_writes_a_long_message_without_adding_anything').failure;
    assert.equal(f.kind, 'file');
    assert.match(f.expected, /^\.\.\."[a-z]{112}"\.\.\. \(200000 bytes\)$/);
    assert.match(f.actual, /^\.\.\."[a-z]{112}"\.\.\. \(200000 bytes\), first difference at byte 4096$/);
    // the window starts 48 bytes before the difference: the first 48 bytes agree
    assert.equal(f.expected.slice(4, 52), f.actual.slice(4, 52));
    assert.notEqual(f.expected.slice(52, 53), f.actual.slice(52, 53));
  });

  test('tcp-echo without htonl(): EADDRNOTAVAIL named, with its hint', () => {
    const r = parseFixture('tcp-byte-order');
    assert.equal(r.status, 'failed');
    assert.deepEqual(r.summary, { passed: 1, failed: 11, total: 12 });
    const listen = byId(r, 'test_listens_on_a_port_the_kernel_picks').failure;
    assert.equal(listen.kind, 'syscall');
    assert.equal(listen.actual, '-1 EADDRNOTAVAIL');
    assert.deepEqual(listen.errno, { expected: null, actual: 'EADDRNOTAVAIL' });
    assert.equal(listen.hint.id, 'errno-EADDRNOTAVAIL');
    const refused = byId(r, 'test_connect_fails_with_econnrefused').failure;
    assert.deepEqual([refused.kind, refused.expected, refused.actual], ['str', '"ECONNREFUSED"', '"ENETUNREACH"']);
  });

  test('a write loop that never ends: SIGXFSZ from the guest\'s ulimit -f, named', () => {
    const r = parseFixture('file-size-limit');
    assert.deepEqual(r.summary, { passed: 11, failed: 1, total: 12 });
    const t = byId(r, 'test_writes_a_long_message_without_adding_anything');
    assert.equal(t.status, 'crash');
    assert.deepEqual(t.signal, { number: 25, name: 'SIGXFSZ' });
    assert.equal(t.hint.id, 'signal-SIGXFSZ');
  });
});

describe('parseJobOutput edge cases', () => {
  const US = '\x1f';
  const rec = (...f) => `@@LADDER${US}${f.join(US)}\n`;
  const ok = '@@COMPILE\n@@COMPILED 0\n';
  const two = { tests: [{ id: 'a', description: 'A' }, { id: 'b', description: 'B' }] };

  test('carriage returns and a leading newline are tolerated', () => {
    const out = `\n${ok}${rec('START', 'a', 'A')}${rec('PASS', 'a')}${rec('START', 'b', 'B')}${rec('PASS', 'b')}${rec('DONE', 2, 0)}`;
    const r = parseJobOutput(out.replace(/\n/g, '\r\n'), 0, two);
    assert.equal(r.status, 'passed');
  });

  test('errno names and hints for errno failures', () => {
    const out = ok + rec('START', 'a', 'A') + rec('FAIL', 'a', 7, 'errno', 'f()', '-1 ENOENT', '-1 EACCES') + rec('DONE', 0, 1);
    const r = parseJobOutput(out, 1, { tests: [{ id: 'a', description: 'A' }] });
    const f = r.tests[0].failure;
    assert.deepEqual(f.errno, { expected: 'ENOENT', actual: 'EACCES' });
    assert.equal(f.hint.id, 'errno-EACCES');
    const out2 = ok + rec('START', 'a', 'A') + rec('FAIL', 'a', 7, 'errno', 'f()', '-1 ENOENT', '3') + rec('DONE', 0, 1);
    assert.deepEqual(parseJobOutput(out2, 1, {}).tests[0].failure.errno, { expected: 'ENOENT', actual: null });
  });

  test('a test that ends without a record while the run goes on (exit(0)) fails', () => {
    const out = ok + rec('START', 'a', 'A') + rec('START', 'b', 'B') + rec('PASS', 'b') + rec('DONE', 2, 0);
    const r = parseJobOutput(out, 0, two);
    assert.equal(r.status, 'failed');
    assert.equal(r.tests[0].status, 'fail');
    assert.equal(r.tests[0].failure.kind, 'exit');
  });

  test('the test program dies (no DONE): crashed', () => {
    const out = `${ok}${rec('START', 'a', 'A')}Segmentation fault\n`;
    const r = parseJobOutput(out, 139, two);
    assert.equal(r.status, 'crashed');
    assert.equal(r.tests[0].status, 'crash');
    assert.equal(r.tests[1].status, 'not-run');
  });

  test('the VM crashed (status -1)', () => {
    assert.equal(parseJobOutput('', -1, two).status, 'crashed');
    assert.equal(parseJobOutput(`${ok}${rec('START', 'a', 'A')}`, -1, two).status, 'crashed');
  });

  test('time limit during compilation', () => {
    const r = parseJobOutput('@@COMPILE\n', 137, two);
    assert.equal(r.status, 'timeout');
    assert.ok(r.tests.every((t) => t.status === 'not-run'));
  });

  test('archive not unpacked (254) and garbage are internal errors', () => {
    assert.equal(parseJobOutput('', 254, two).status, 'internal-error');
    const r = parseJobOutput('sh: ./run.sh: not found\n', 127, two);
    assert.equal(r.status, 'internal-error');
    assert.match(r.error, /127/);
  });

  test('tests missing from the output are not-run and fail the run', () => {
    const out = ok + rec('START', 'a', 'A') + rec('PASS', 'a') + rec('DONE', 1, 0);
    const r = parseJobOutput(out, 0, two);
    assert.equal(r.status, 'failed');
    assert.equal(r.tests[1].status, 'not-run');
    assert.deepEqual(r.summary, { passed: 1, failed: 0, total: 2 });
  });

  test('tests unknown to the exercise are added from START records', () => {
    const out = ok + rec('START', 'x', 'extra test') + rec('PASS', 'x') + rec('DONE', 1, 0);
    const r = parseJobOutput(out, 0, {});
    assert.deepEqual(r.tests.map((t) => [t.id, t.description, t.status]), [['x', 'extra test', 'pass']]);
    assert.equal(r.status, 'passed');
  });

  const failOf = (actual, kind = 'syscall', expected = 'success') =>
    parseJobOutput(ok + rec('START', 'a', 'A') + rec('FAIL', 'a', 1, kind, 'f()', expected, actual) + rec('DONE', 0, 1), 1, {})
      .tests[0].failure;
  const crashOf = (...fields) =>
    parseJobOutput(ok + rec('START', 'a', 'A') + rec('CRASH', 'a', ...fields) + rec('DONE', 0, 1), 1, {}).tests[0];

  test('an errno the harness cannot name ("errno <n>") is passed to the mentor as a number', () => {
    const f = failOf('-1 errno 200');
    // the stand-in mentor has no name for 200, so the number is kept
    assert.deepEqual(f.errno, { expected: null, actual: '200' });
    assert.equal(f.hint.id, 'errno-200');
    assert.deepEqual(failOf('-1 errno 200', 'errno', '-1 ENOENT').errno, { expected: 'ENOENT', actual: '200' });
  });

  test('"E?" from older harnesses: no errno, no hint', () => {
    const f = failOf('-1 E?');
    assert.deepEqual(f.errno, { expected: null, actual: null });
    assert.equal(f.hint, null);
  });

  test('setup failures (the harness could not prepare the test) keep their errno', () => {
    const f = failOf('-1 EMFILE', 'setup');
    assert.equal(f.kind, 'setup');
    assert.equal(f.expr, 'f()');
    assert.deepEqual(f.errno, { expected: null, actual: 'EMFILE' });
    assert.equal(f.hint.id, 'errno-EMFILE');
  });

  test('signals the harness cannot name are explained by number', () => {
    for (const name of ['SIG?', 'signal 25', '']) {
      const t = crashOf(25, name);
      assert.equal(t.status, 'crash');
      assert.equal(t.hint.id, 'signal-25', name); // the stand-in mentor was asked for 25
      assert.deepEqual(t.signal, { number: 25, name: 'signal 25' }, name);
    }
    const rt = crashOf(36, 'SIGRTMIN+2');
    assert.deepEqual(rt.signal, { number: 36, name: 'SIGRTMIN+2' });
    assert.equal(rt.hint.id, 'signal-SIGRTMIN+2');
  });

  test('unknown errno names get no hint (mentor returns null)', () => {
    const out = ok + rec('START', 'a', 'A') + rec('FAIL', 'a', 1, 'syscall', 'f()', 'success', '-1 EWEIRD') + rec('DONE', 0, 1);
    assert.equal(parseJobOutput(out, 1, {}).tests[0].failure.hint, null);
  });

  test('a thrown runJob becomes crashed', async () => {
    const r = await runExercise(fakeVM(new Error('worker died')), exercise, 'x');
    assert.equal(r.status, 'crashed');
    assert.equal(r.error, 'worker died');
    assert.equal(r.tests.length, 9);
  });

  test("a part of Linux that didn't download is not the learner's mistake", async () => {
    const compiled = (output, filesMissing) =>
      runExercise(fakeVM({ status: 0, output: `@@COMPILE\n${output}\n@@COMPILED 1\n`, filesMissing }), exercise, 'x');
    for (const output of ['./run.sh: line 3: tcc: I/O error', "ladder.h:92: error: include file 'dirent.h' not found"]) {
      const r = await compiled(output, true);
      assert.equal(r.status, 'crashed');
      assert.match(r.error, /Linux didn't download/);
      assert.equal(r.compile.output, '');
      assert.equal((await compiled(output, false)).status, 'compile-error');
    }
    const noScript = { status: 127, output: "sh: can't open '/etc/codeladder/run-job': I/O error\n" };
    assert.match((await runExercise(fakeVM({ ...noScript, filesMissing: true }), exercise, 'x')).error, /Linux didn't download/);
    assert.equal((await runExercise(fakeVM(noScript), exercise, 'x')).status, 'internal-error');
    const tests = await runExercise(fakeVM({ ...fixture('warning-pass'), filesMissing: true }), exercise, 'x');
    assert.equal(tests.status, 'passed', 'tests that ran count');
    // Files come ahead of need: this compile didn't miss the one that failed.
    const mistake = await compiled("copy_file.c:4: error: 'count' undeclared", true);
    assert.equal(mistake.status, 'compile-error');
    assert.equal(mistake.compile.diagnostics.length, 1);
  });

  test("a compile that didn't finish in time is not the learner's endless loop", async () => {
    const killed = (output) => runExercise(fakeVM({ status: 137, output, timedOut: true }), exercise, 'x');
    const r = await killed('@@COMPILE\nKilled\n');
    assert.equal(r.status, 'crashed');
    assert.match(r.error, /^the compiler didn't finish in time/);
    assert.equal((await killed(`${ok}Killed\n`)).status, 'timeout');
  });

  test('runJob reporting crashed:true', async () => {
    const vm = { runJob: async () => ({ status: -1, output: '', crashed: true, timedOut: false, durationMs: 5 }) };
    const r = await runExercise(vm, exercise, 'x');
    assert.equal(r.status, 'crashed');
    assert.match(r.error, /restarted/);
    assert.equal(r.outputFlood, undefined);
  });

  // What the real VM gave for an endless printf() loop: about 850 KB of the
  // loop's output, then the guest kernel's console message, then silence
  // until the client restarted the VM.
  const flooded = (lines, tail = '[    7.039225] Disabling IRQ #1\n') =>
    ok + rec('START', TESTS[0].id, TESTS[0].description) + rec('PASS', TESTS[0].id) +
    rec('START', TESTS[1].id, TESTS[1].description) + 'read returned -1\n'.repeat(lines) + tail;
  const crashedWith = (output, extra = {}) =>
    runExercise({ runJob: async () => ({ status: -1, output, crashed: true, timedOut: false, durationMs: 50000, ...extra }) },
      exercise, 'x');

  test('a VM stall under endless output is the code under test\'s problem, not a VM error', async () => {
    const r = await crashedWith(flooded(1000));
    assert.equal(r.status, 'crashed');
    assert.equal(r.error, undefined);
    assert.equal(r.outputFlood, true);
    assert.equal(byId(r, TESTS[0].id).status, 'pass');
    const t = byId(r, TESTS[1].id);
    assert.equal(t.status, 'crash');
    assert.equal(t.hint.id, 'output-flood');
    assert.doesNotMatch(t.output, /Disabling IRQ/); // kernel console lines are not the test's output
    assert.match(t.output, /^read returned -1\n/);
    assert.match(r.raw, /Disabling IRQ #1/);
  });

  test('a flood is also recognized by its size or by truncated output alone', async () => {
    const lines = Math.ceil(FLOOD_CHARS / 'read returned -1\n'.length);
    const big = await crashedWith(flooded(lines, ''));
    assert.equal(big.outputFlood, true);
    assert.equal(big.error, undefined);
    const truncated = await crashedWith(flooded(10, ''), { truncated: true });
    assert.equal(truncated.outputFlood, true);
    assert.equal(truncated.truncated, true);
    // a small output without the kernel message is an ordinary VM failure
    const small = await crashedWith(flooded(10, ''));
    assert.equal(small.outputFlood, undefined);
    assert.match(small.error, /restarted/);
  });

  test('a stall before the tests ran (compiling) is never blamed on the code', async () => {
    const r = await crashedWith(`@@COMPILE\n${'x'.repeat(FLOOD_CHARS)}\n[    7.0] Disabling IRQ #1\n`);
    assert.equal(r.outputFlood, undefined);
    assert.match(r.error, /restarted/);
  });
});
