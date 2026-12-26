// What "Run tests" leaves in the terminal: the lines `make test` would have
// printed for the same run, in the harness's human format (harness/ladder.h:
// ladder_human_result, which also prints a RUN line before each test, the failure reports and ladder_done).

import { summaryText } from './format.js';

const TAG_WIDTH = 8;
const STATUS_TAG = { pass: 'OK', fail: 'FAILED', crash: 'CRASHED', timeout: 'TIMEOUT' };

const tagLine = (tag, description) => `[ ${tag.padEnd(TAG_WIDTH)} ] ${description}`;

/** Output from the learner's program must not steer the terminal. */
function plain(text) {
  // eslint-disable-next-line no-control-regex
  return String(text ?? '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

/** The lines the harness prints for one failed check, before the test's tag. */
function failureLines(f) {
  const where = f.line > 0 ? [`    line ${f.line}: ${f.expr}`] : [];
  const pair = (expected, actual) => [`      expected: ${expected}`, `      actual:   ${actual}`];
  switch (f.kind) {
    case 'bool':
      return [...where, `      expected it to be ${f.expected}`];
    case 'null':
      return [...where, '      expected NULL'];
    case 'notnull':
      return [...where, '      expected a non-NULL pointer'];
    case 'syscall':
      return [...where, `      returned -1, errno = ${f.errno?.actual ?? f.actual.replace(/^-1 /, '')}`];
    case 'errno': {
      const expected = f.errno?.expected ?? f.expected.replace(/^-1 /, '');
      const actual = /^-1 /.test(f.actual)
        ? `-1 with errno = ${f.errno?.actual ?? f.actual.replace(/^-1 /, '')}`
        : `${f.actual} (no error)`;
      return [...where, ...pair(`-1 with errno = ${expected}`, actual)];
    }
    case 'setup':
      return [...where, `      the test could not set up its files: ${f.actual.replace(/^-1 /, '')}`];
    case 'exit': {
      const code = /^exit\((-?\d+)\)$/.exec(f.actual)?.[1] ?? '-1';
      return [
        `    the test process ended with status ${code} before the test finished`,
        '    (did the code under test call exit() or _exit()? with make sanitize,',
        '    look for a sanitizer report above)',
      ];
    }
    case 'escaped':
      return [];
    case 'file':
      return [...where, ...pair(f.expected, f.actual === 'NULL' ? '(file missing)' : f.actual)];
    default: // int, oct, str, mem
      return [...where, ...pair(f.expected, f.actual)];
  }
}

/** A warning line as the harness prints it (ladder_warn). */
function warningLine({ kind, detail }) {
  const d = plain(detail);
  switch (kind) {
    case 'fd-leak':
      return `    warning: file descriptor ${d} was left open`;
    case 'zombie':
      return `    warning: child process ${d} exited but was never waited for (zombie)`;
    case 'memory-leak':
      return "    warning: heap memory was never freed (see LeakSanitizer's report above)";
    default:
      return `    warning: child process ${d} was still running when the test ended`;
  }
}

function testLines(test) {
  const lines = [tagLine('RUN', test.description)];
  const output = plain(test.output).replace(/\n+$/, '');
  if (output) lines.push(output);
  for (const warning of test.warnings ?? []) lines.push(warningLine(warning));
  if (test.failure && test.status === 'fail') lines.push(...failureLines(test.failure));
  if (test.status === 'crash') {
    lines.push(`    the test process was killed by ${test.signal?.name ?? 'a signal'}`);
  } else if (test.status === 'timeout') {
    lines.push(test.seconds
      ? `    still running after ${test.seconds} seconds (an infinite loop? blocked in read() or wait()?`
      : '    still running when the time limit stopped the tests (an infinite loop? blocked in read() or wait()?',
    '    a mutex or semaphore that was never released?)');
  }
  lines.push(tagLine(STATUS_TAG[test.status], test.description));
  return lines;
}

/**
 * The transcript of a test run as plain lines joined by "\n": the command,
 * then the compiler's output, or one block per test and the summary.
 * `result` is from src/runner/run.js; `exercise` gives the time limit when
 * the run itself was cut off.
 */
export function transcriptFor(result, exercise) {
  const lines = ['$ make test'];
  if (result.compile && !result.compile.ok && result.compile.output) {
    lines.push(plain(result.compile.output).replace(/\n+$/, ''));
    return lines.join('\n');
  }
  const ran = (result.tests ?? []).filter((test) => test.status in STATUS_TAG);
  for (const test of ran) lines.push(...testLines(test));
  if (result.status === 'timeout') {
    lines.push('', `stopped after ${result.timeLimitSeconds ?? exercise?.timeout_seconds} seconds`);
  } else if (result.status === 'compile-error') {
    lines.push('the program did not compile');
  } else if (result.status === 'crashed' || result.status === 'internal-error') {
    lines.push(summaryText(result).text);
  } else {
    const { passed, failed } = result.summary;
    lines.push('', `${passed} passed, ${failed} failed`);
    if (failed === 0 && passed > 0) lines.push('All tests passed. Well done!');
  }
  return lines.join('\n');
}
