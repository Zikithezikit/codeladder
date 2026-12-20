// Turn an exercise + the student's code into a job for the Linux guest,
// and the job's output into a result for the UI. See docs/ARCHITECTURE.md,
// "In the browser: src/vm/ and src/runner/".
//
//   const result = await runExercise(vm, exercise, sourceCode);
//
// `exercise` is the exercise's entry from dist/exercises/index.json plus
// `contents`, the text (or bytes) of the files the job needs:
//   { slug, files: {solution, header, test}, timeout_seconds, extra_files,
//     tests: [{id, description}],
//     contents: { [header]: '...', [test]: '...', 'ladder.h': '...', [extra]: ... } }
// src/ui/data.js (loadExerciseFiles) fetches them.
//
// The result follows the contract in docs/ARCHITECTURE.md, with a few
// extra fields the UI uses: result.raw (the whole job output),
// result.error (internal errors), test.hint (crash/timeout explanation),
// test.seconds (per-test time limit on timeouts), failure.errno
// ({expected, actual} errno names) and failure.hint.
import { parseDiagnostics } from '../mentor/diagnostics.js';
import { explainErrno, explainSignal, explainTimeout, explainWarning } from '../mentor/hints.js';

export const US = '\x1f';
const MARK = `@@LADDER${US}`;

/** Seconds the job gets on top of the exercise's limit, for compiling. */
export const COMPILE_ALLOWANCE_SECONDS = 15;

/** Per-test limit given to the harness: half the exercise limit, at least 2 s. */
export function perTestTimeout(exercise) {
  const total = Number(exercise?.timeout_seconds) || 10;
  return Math.max(2, Math.floor(total / 2));
}

/** run.sh, exactly as tools/check_exercises.py's RUN_SH. */
export function runScript(exercise) {
  const { test, solution } = exercise.files;
  return `mkdir -p tmp
echo "@@COMPILE"
if tcc -Wall -o test ${test} ${solution} -lpthread 2>&1; then
  echo "@@COMPILED 0"
else
  echo "@@COMPILED 1"
  exit 0
fi
TMPDIR=$PWD/tmp LADDER_FORMAT=machine LADDER_TIMEOUT=${perTestTimeout(exercise)} ./test
`;
}

/** The job's files: {name: string | Uint8Array}. Throws if one is missing. */
export function buildJobFiles(exercise, source) {
  const { files, contents = {} } = exercise;
  const need = [files.header, files.test, 'ladder.h', ...(exercise.extra_files ?? [])];
  const missing = need.filter((name) => contents[name] === undefined || contents[name] === null);
  if (missing.length) throw new Error(`exercise files not loaded: ${missing.join(', ')}`);
  const job = {};
  for (const name of need) job[name] = contents[name];
  job[files.solution] = source;
  job['run.sh'] = runScript(exercise);
  return job;
}

// ---------------------------------------------------------------- mentor glue

function safeHint(fn, ...args) {
  try {
    const hint = typeof fn === 'function' ? fn(...args) : null;
    return hint && typeof hint === 'object' ? hint : null;
  } catch (err) {
    console.warn('mentor hint failed', err);
    return null;
  }
}

/** Minimal TinyCC diagnostic parser, used only if the mentor's throws. */
function fallbackDiagnostics(output) {
  const out = [];
  for (const line of output.split('\n')) {
    const m = /^(.*?):(\d+):\s*(error|warning):\s*(.*)$/.exec(line);
    if (m) out.push({ file: m[1], line: Number(m[2]), severity: m[3], message: m[4], hint: null });
  }
  return out;
}

function diagnose(output, sources) {
  try {
    const diags = parseDiagnostics(output, sources ? { sources } : undefined);
    if (Array.isArray(diags)) return diags;
  } catch (err) {
    console.warn('parseDiagnostics failed', err);
  }
  return fallbackDiagnostics(output);
}

const ERRNO_RE = /\bE[A-Z0-9]{2,}\b/;

/** Errno names in a syscall/errno failure: "-1 ENOENT" -> "ENOENT"; "-1 0" -> "0". */
function errnoOf(value) {
  const s = String(value ?? '');
  const m = ERRNO_RE.exec(s);
  if (m) return m[0];
  if (/^-1 0$/.test(s.trim())) return '0';
  return null;
}

// -------------------------------------------------------------------- parsing

function newTest(id, description) {
  return {
    id,
    description: description || id,
    status: 'not-run',
    output: '',
    failure: null,
    signal: null,
    warnings: [],
    hint: null,
    seconds: null,
  };
}

/**
 * Parse the output of run.sh.
 *   output:   text between CLBEGIN and CLEND
 *   status:   run.sh's exit status (137 = killed by the time limit, -1 = VM crashed)
 *   exercise: for the test list (ids and descriptions)
 *   source:   the student's code, so compiler hints can be more specific
 * Returns the result without durationMs.
 */
export function parseJobOutput(output, status, exercise = {}, source = null) {
  const text = String(output ?? '').replace(/\r\n/g, '\n').replace(/^\n/, '');
  const lines = text.split('\n');
  const known = exercise.tests ?? [];
  const tests = new Map(known.map((t) => [t.id, newTest(t.id, t.description)]));
  const testFor = (id, description) => {
    if (!tests.has(id)) tests.set(id, newTest(id, description));
    const t = tests.get(id);
    if (description && t.description === t.id) t.description = description;
    return t;
  };

  let phase = 'pre'; // 'pre' -> 'compile' -> 'tests'
  let compiledCode = null;
  const compileLines = [];
  const preamble = [];
  let current = null; // the test whose output we are collecting
  const ended = new Set(); // tests with a final record
  let done = null;

  const addOutput = (t, s) => {
    if (t) t.output += s;
    else if (phase === 'tests') preamble.push(s);
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const last = i === lines.length - 1;
    if (phase !== 'tests') {
      if (phase === 'pre' && line === '@@COMPILE') {
        phase = 'compile';
        continue;
      }
      const m = /^@@COMPILED (\d+)$/.exec(line);
      if (phase === 'compile' && m) {
        compiledCode = Number(m[1]);
        phase = 'tests';
        continue;
      }
      if (phase === 'compile') compileLines.push(line);
      else preamble.push(line);
      continue;
    }

    const at = line.indexOf(MARK);
    if (at < 0) {
      if (!(last && line === '')) addOutput(current, `${line}\n`);
      continue;
    }
    if (at > 0) addOutput(current, line.slice(0, at)); // printed without a newline
    const f = line.slice(at).split(US);
    const kind = f[1];
    const id = f[2];
    switch (kind) {
      case 'START': {
        current = testFor(id, f.slice(3).join(' '));
        current.status = 'running';
        break;
      }
      case 'PASS': {
        const t = testFor(id);
        if (t.status !== 'fail') t.status = 'pass';
        ended.add(id);
        break;
      }
      case 'FAIL': {
        const t = testFor(id);
        t.status = 'fail';
        ended.add(id);
        const failure = {
          line: Number(f[3]) || 0,
          kind: f[4] ?? '',
          expr: f[5] ?? '',
          expected: f[6] ?? '',
          actual: f.slice(7).join(US),
          errno: null,
          hint: null,
        };
        if (failure.kind === 'syscall' || failure.kind === 'errno') {
          const expected = errnoOf(failure.expected);
          const actual = errnoOf(failure.actual);
          failure.errno = { expected, actual };
          if (actual && actual !== '0') failure.hint = safeHint(explainErrno, actual);
        }
        if (!t.failure) t.failure = failure;
        break;
      }
      case 'CRASH': {
        const t = testFor(id);
        t.status = 'crash';
        ended.add(id);
        t.signal = { number: Number(f[3]) || 0, name: f[4] || `signal ${f[3]}` };
        t.hint = safeHint(explainSignal, t.signal.name);
        break;
      }
      case 'TIMEOUT': {
        const t = testFor(id);
        t.status = 'timeout';
        ended.add(id);
        t.seconds = Number(f[3]) || null;
        t.hint = safeHint(explainTimeout, t.seconds);
        break;
      }
      case 'WARN': {
        const t = testFor(id);
        const warnKind = f[3] ?? '';
        t.warnings.push({ kind: warnKind, detail: f.slice(4).join(' '), hint: safeHint(explainWarning, warnKind) });
        break;
      }
      case 'DONE': {
        done = { passed: Number(f[2]) || 0, failed: Number(f[3]) || 0 };
        current = null;
        break;
      }
      default:
        addOutput(current, `${line.slice(at)}\n`);
    }
  }

  const compileOutput = compileLines.join('\n').replace(/\n+$/, '');
  const compile = {
    ok: compiledCode === 0,
    output: compileOutput,
    diagnostics: compileOutput
      ? diagnose(compileOutput, source != null && exercise?.files?.solution ? { [exercise.files.solution]: String(source) } : null)
      : [],
  };
  const timedOut = status === 137;
  const vmCrashed = status === -1;

  let overall;
  let error = null;
  if (compiledCode === null) {
    // run.sh never reported the compiler's result.
    if (timedOut) overall = 'timeout';
    else if (vmCrashed) overall = 'crashed';
    else {
      overall = 'internal-error';
      error = status === 254 ? 'The guest could not unpack the job.' : `The job ended unexpectedly (status ${status}).`;
    }
  } else if (compiledCode !== 0) {
    overall = 'compile-error';
  } else if (timedOut) {
    overall = 'timeout';
  } else if (vmCrashed || done === null) {
    overall = 'crashed';
  } else {
    overall = null; // decided by the tests below
  }

  // Tests that started but never got a final record.
  for (const t of tests.values()) {
    if (t.status !== 'running') continue;
    if (overall === 'timeout') {
      t.status = 'timeout';
      t.hint = safeHint(explainTimeout, null);
    } else if (overall === 'crashed') {
      t.status = 'crash';
    } else {
      // The run went on, so the test process ended early without a PASS:
      // the code under test called exit(0) or _exit(0).
      t.status = 'fail';
      t.failure = {
        line: 0,
        kind: 'exit',
        expr: 'exit()',
        expected: 'return',
        actual: 'the test process exited before the test finished',
        errno: null,
        hint: null,
      };
    }
  }

  const list = [...tests.values()];
  const passed = list.filter((t) => t.status === 'pass').length;
  const failed = list.filter((t) => t.status === 'fail' || t.status === 'crash' || t.status === 'timeout').length;
  if (overall === null) overall = passed === list.length && list.length > 0 && failed === 0 ? 'passed' : 'failed';

  const result = {
    status: overall,
    compile,
    tests: list,
    summary: { passed, failed, total: list.length },
    raw: text,
  };
  if (preamble.length && preamble.some((s) => s.trim())) result.preamble = preamble.join('\n').trim();
  if (error) result.error = error;
  return result;
}

// ------------------------------------------------------------------------ run

const nowMs = () => (globalThis.performance?.now ? performance.now() : Date.now());

/**
 * Compile and test `source` for `exercise` in the Linux guest.
 *   options.compileAllowanceSeconds  extra seconds for tcc (default 15)
 * Never throws: problems become status 'internal-error' or 'crashed'.
 */
export async function runExercise(vm, exercise, source, options = {}) {
  const started = nowMs();
  const allowance = options.compileAllowanceSeconds ?? COMPILE_ALLOWANCE_SECONDS;
  const empty = (status, error) => ({
    status,
    error,
    compile: { ok: false, output: '', diagnostics: [] },
    tests: (exercise?.tests ?? []).map((t) => newTest(t.id, t.description)),
    summary: { passed: 0, failed: 0, total: exercise?.tests?.length ?? 0 },
    raw: '',
    durationMs: Math.round(nowMs() - started),
  });

  let files;
  try {
    files = buildJobFiles(exercise, String(source ?? ''));
  } catch (err) {
    return empty('internal-error', err?.message ?? String(err));
  }

  let out;
  try {
    out = await vm.runJob({ files, timeoutSeconds: (Number(exercise.timeout_seconds) || 10) + allowance });
  } catch (err) {
    return empty('crashed', err?.message ?? String(err));
  }
  if (!out || typeof out !== 'object') return empty('internal-error', 'The VM returned no result.');

  const status = out.crashed ? -1 : Number(out.status);
  const result = parseJobOutput(out.output ?? '', status, exercise, source);
  if (out.truncated) result.truncated = true;
  if (out.crashed && !result.error) {
    result.error = 'Linux stopped responding and was restarted.';
  }
  result.durationMs = Math.round(Number.isFinite(out.durationMs) ? out.durationMs : nowMs() - started);
  return result;
}
