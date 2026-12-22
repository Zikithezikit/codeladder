// Pure text helpers for the UI (no DOM), unit-tested in test/ui-format.test.js.
//
// Rich text is returned as an array of segments: plain strings and
// {code: '...'} for inline code. src/ui/results.js turns them into nodes.

import { STEPS, isStep } from './steps.js';

/* global __SITE_URL__ */
export const SITE_URL = typeof __SITE_URL__ !== 'undefined' ? __SITE_URL__ : 'https://codeladder.pages.dev';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * '#/ex/copy-file/example' -> {name: 'exercise', slug: 'copy-file', step: 'example'};
 * '#/ex/copy-file', the address every link to a lesson uses, is its step Learn.
 */
export function parseRoute(hash) {
  const path = String(hash ?? '').replace(/^#\/?/, '').replace(/\/+$/, '');
  const [first, second, ...rest] = path.split('/');
  if (!first) return { name: 'home' };
  if (first === 'ex' && second && rest.length <= 1) {
    let slug = second;
    try {
      slug = decodeURIComponent(second);
    } catch {
      return { name: 'not-found' };
    }
    const step = rest.length ? rest[0] : STEPS[0];
    if (!isStep(step)) return { name: 'not-found' };
    return SLUG_RE.test(slug) ? { name: 'exercise', slug, step } : { name: 'not-found' };
  }
  if (first === 'about' && !second) return { name: 'about' };
  if (first === 'local' && !second) return { name: 'local' };
  return { name: 'not-found' };
}

/**
 * The element id an in-page link points at ('#main' -> 'main'), or null when
 * the hash is an app route ('', '#', '#/...'). In-page links must not be
 * treated as navigation: the router would show "Page not found".
 */
export function inPageAnchor(hash) {
  const h = String(hash ?? '');
  if (!h.startsWith('#') || h === '#' || h.startsWith('#/')) return null;
  try {
    return decodeURIComponent(h.slice(1));
  } catch {
    return null;
  }
}

/**
 * Where the site lives, for download links: the page's own base URL when
 * served over http(s), otherwise the production site.
 */
export function siteBase(baseURI = globalThis.document?.baseURI) {
  try {
    const url = new URL('.', baseURI);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href.replace(/\/$/, '');
  } catch {
    // fall through
  }
  return SITE_URL;
}

export function downloadUrl(slug, base = siteBase()) {
  return `${base}/dl/${slug}.tar.gz`;
}

/** The one-liner shown in the "Work locally" box. */
export function localCommand(slug, base = siteBase()) {
  return `curl -fsSL ${downloadUrl(slug, base)} | tar xz && cd ${slug} && make test`;
}

export function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(0)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The VM status chip text.
 *   status: LinuxVM status ('idle' | 'loading' | 'booting' | 'ready' | 'busy' | 'crashed')
 *   info:   {loadedBytes, seconds}
 */
export function vmStatusText(status, { loadedBytes = 0, seconds = 0 } = {}) {
  const t = `${seconds.toFixed(1)} s`;
  switch (status) {
    case 'loading':
      return loadedBytes > 0 ? `Linux: downloading ${formatBytes(loadedBytes)}... ${t}` : `Linux: starting... ${t}`;
    case 'booting':
      return loadedBytes > 0 ? `Linux: booting... ${t} (${formatBytes(loadedBytes)})` : `Linux: booting... ${t}`;
    case 'ready':
      return 'Linux: ready';
    case 'busy':
      return 'Linux: running tests...';
    case 'crashed':
      return 'Linux: stopped (restarts on the next run)';
    case 'unavailable':
      return 'Linux: not available in this browser';
    default:
      return 'Linux: not started';
  }
}

/** Shown when the browser cannot run the emulator at all. */
export const VM_UNAVAILABLE_TEXT =
  'Linux cannot run in this browser: it needs WebAssembly and Web Workers, which are missing or turned off ' +
  '(some security or lockdown modes do this). Try another browser, or work locally.';

/** A complete sentence ending in punctuation. */
function sentence(text) {
  const t = String(text ?? '').trim();
  if (!t) return '';
  const first = t[0].toUpperCase() + t.slice(1);
  return /[.!?]$/.test(first) ? first : `${first}.`;
}

/**
 * Explain an error from the Linux VM (src/vm/client.js, src/runner/run.js)
 * in complete sentences, with what the student can do about it.
 */
export function vmErrorText(error) {
  const e = String(error ?? '').trim();
  if (!e) return 'Linux stopped unexpectedly. It is not your code: run the tests again.';
  if (e === VM_UNAVAILABLE_TEXT) return e;
  if (/WebAssembly|wasm.*(compile|instantiat)|CompileError/i.test(e) && !/HTTP \d/.test(e)) {
    return 'Linux could not start because this browser does not allow WebAssembly ' +
      '(some security or lockdown modes turn it off). Try another browser, or work locally.';
  }
  if (/failed to fetch|networkerror|load failed|network|HTTP \d{3}/i.test(e)) {
    return 'Linux could not start because its files could not be downloaded. ' +
      'Check your internet connection and run the tests again.';
  }
  if (/cannot start the VM worker/i.test(e)) {
    return 'Linux could not start in this browser (it could not start a background worker). ' +
      'Run the tests again; if it keeps happening, try another browser or work locally.';
  }
  if (/did not finish booting in time/i.test(e)) {
    return 'Linux did not finish booting in time. Run the tests again; closing other busy tabs can help.';
  }
  const detail = e.replace(/^(the emulator stopped|the VM worker failed):\s*/i, '');
  if (detail !== e) return `The Linux emulator stopped unexpectedly (${detail.replace(/[.\s]+$/, '')}). It is not your code: run the tests again.`;
  return `${sentence(e)} Run the tests again.`;
}

/**
 * The warning shown when progress may not be saved, for
 * progress.problem() (src/progress.js); null when there is nothing to say.
 */
export function storageProblemText(problem) {
  switch (problem?.kind) {
    case 'newer':
      return 'Your saved progress was written by a newer version of CodeLadder. Reload the page to get it. ' +
        'Until then, nothing you do on this page is saved.';
    case 'unsaved':
      return 'Your browser did not let CodeLadder save your latest progress (its storage may be full). ' +
        'Export your progress to a file to keep it.';
    case 'corrupt':
      return problem.backupKey
        ? 'The progress saved in this browser could not be read, so it starts over. ' +
          `A copy of the unreadable data was kept in this browser's local storage under "${problem.backupKey}".`
        : 'The progress saved in this browser could not be read, so it starts over.';
    default:
      return null;
  }
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** One-line summary of a run result: {kind: 'ok'|'fail'|'error', text}. */
export function summaryText(result, { timeoutSeconds } = {}) {
  const { passed = 0, total = 0 } = result?.summary ?? {};
  switch (result?.status) {
    case 'passed': {
      const warned = (result.tests ?? []).filter((t) => t.warnings?.length).length;
      const all = total === 1 ? 'The test passed' : `All ${total} tests passed`;
      return warned
        ? { kind: 'ok', text: `${all}, but ${warned === 1 ? 'one test' : `${warned} tests`} left resources behind: see the warnings below.` }
        : { kind: 'ok', text: `${all}. Well done!` };
    }
    case 'failed':
      return { kind: 'fail', text: `${passed} of ${plural(total, 'test')} passed.` };
    case 'compile-error':
      return { kind: 'fail', text: 'Your code did not compile, so the tests did not run. Fix the errors below and run again.' };
    case 'timeout':
      return {
        kind: 'fail',
        text: `The tests were stopped after ${timeoutSeconds ? `${timeoutSeconds} seconds` : 'the time limit'}` +
          ` (${passed} of ${plural(total, 'test')} passed before that).`,
      };
    case 'crashed':
      if (result.outputFlood) {
        return { kind: 'fail', text: 'Your program printed without end, so Linux had to be restarted. Look for a loop that never stops (and remove debug prints inside loops).' };
      }
      return result.error
        ? { kind: 'error', text: vmErrorText(result.error) }
        : { kind: 'fail', text: `The test program stopped before all tests finished (${passed} of ${total} passed).` };
    default:
      return { kind: 'error', text: 'Something went wrong while running the tests. It is not your code: please try again.' };
  }
}

/**
 * Whether a failing test comes right after the outcome: the list then needs
 * no heading to be seen.
 */
export function failureLeads(result) {
  return !result?.compile?.diagnostics?.length &&
    (result?.tests ?? []).some((t) => ['fail', 'crash', 'timeout'].includes(t.status));
}

/** "/work/job/tmp/ladder-AbC123/in.txt" -> "in.txt" (relative to the test's directory). */
export function tidyPath(text) {
  return String(text ?? '').replace(/\/work\/job\/tmp\/ladder-[\w]+\//g, '').replace(/\/work\/job\//g, '');
}

export function warningText(w) {
  const detail = tidyPath(w.detail);
  switch (w.kind) {
    case 'fd-leak': {
      const m = /^(\d+) -> (.*)$/.exec(detail);
      return m
        ? ['File descriptor ', { code: m[1] }, ' was left open', m[2] ? [' (', { code: m[2] }, ')'] : '', '.'].flat()
        : ['A file descriptor was left open: ', { code: detail }, '.'];
    }
    case 'zombie':
      return ['Child process ', { code: detail }, ' exited but was never waited for (a zombie).'];
    case 'child-running':
      return ['A child process was still running when the test ended.'];
    case 'memory-leak':
      return ['Heap memory was allocated but never freed (LeakSanitizer).'];
    default:
      return [`${w.kind}: `, { code: detail }];
  }
}

const WARNING_TITLES = {
  'fd-leak': 'Leaked file descriptors',
  zombie: 'Zombie processes',
  'child-running': 'Child processes left running',
  'memory-leak': 'Leaked memory',
};

export function warningTitle(kind) {
  return WARNING_TITLES[kind] ?? kind;
}

function errnoPhrase(name) {
  if (!name) return null;
  if (name === '0') return ['errno ', { code: '0' }, ' (no error was set)'];
  return ['errno ', { code: name }];
}

/** "-1 ENOENT" / "3" / "-1 0" -> a description of what the call did. */
function outcome(value, errnoName) {
  const v = String(value ?? '').trim();
  if (/^-1\b/.test(v)) {
    const e = errnoPhrase(errnoName);
    return e ? ['returned ', { code: '-1' }, ' with ', ...e] : ['returned ', { code: '-1' }];
  }
  return ['returned ', { code: v || '?' }, ' (no error)'];
}

/**
 * What went wrong in a failed test, as segments. `failure` comes from
 * @@LADDER FAIL (docs/ARCHITECTURE.md): {line, kind, expr, expected, actual, errno}.
 */
export function failureText(failure) {
  if (!failure) return [];
  const { kind, expr, expected, actual } = failure;
  const e = failure.errno ?? {};
  switch (kind) {
    case 'syscall': {
      if (e.actual === '0') {
        return [{ code: expr }, ' should have succeeded, but it returned ', { code: '-1' },
          ' without an error: ', { code: 'errno' }, ' was ', { code: '0' },
          ', so no system call failed. (The starting stub returns ', { code: '-1' }, ' until you write the function.)'];
      }
      return [{ code: expr }, ' should have succeeded, but it ', ...outcome(actual, e.actual), '.'];
    }
    case 'errno':
      return [{ code: expr }, ' should have failed with ', { code: '-1' }, ' and ', ...(errnoPhrase(e.expected) ?? [{ code: expected }]),
        ', but it ', ...outcome(actual, e.actual), '.'];
    case 'bool':
      return ['Expected ', { code: expr }, ` to be ${expected}, but it was ${actual}.`];
    case 'null':
      return ['Expected ', { code: expr }, ' to be ', { code: 'NULL' }, ', but it was not.'];
    case 'notnull':
      return ['Expected ', { code: expr }, ' to be a valid pointer, but it was ', { code: 'NULL' }, '.'];
    case 'exit':
      if (/^exit\(\d+\)$/.test(actual)) {
        return ['Your code called ', { code: actual }, ', which ended the whole test process. ',
          'Functions report errors by returning a value; only a program\'s main (or a forked child) should exit.'];
      }
      return ['The test process ended before the test finished. Did your code call ', { code: 'exit' },
        ' or ', { code: '_exit' }, ' outside of a forked child?'];
    case 'escaped':
      return ['A child process your code created with ', { code: 'fork()' },
        ' returned from your function into the test instead of ending. After ', { code: 'fork()' },
        ', the child must finish with ', { code: '_exit()' }, ' (or replace itself with ', { code: 'exec' },
        '), or it goes on running the caller\'s code as a second copy of the program.'];
    case 'setup':
      return ['The test could not prepare its files (', { code: expr }, ' failed', actual ? [' with ', { code: String(actual).replace(/^-1 /, '') }] : '',
        '). This is usually not your code, unless it left many descriptors open or changed the permissions of the test directory.'].flat();
    case 'file': {
      const file = String(expr).replace(/^contents of /, '');
      if (actual === 'NULL') {
        return ['Expected the file ', { code: file }, ' to exist, but there is no such file.'];
      }
      const unreadable = /^UNREADABLE (\w+)/.exec(String(actual));
      if (unreadable) {
        if (unreadable[1] === 'EISDIR') {
          return ['Expected ', { code: file }, ' to be a file, but it is a directory.'];
        }
        return ['The file ', { code: file }, ' exists, but the test cannot read it (', { code: unreadable[1] },
          '). Check the permission bits your code created it with.'];
      }
      return ['The file ', { code: file }, ' does not hold the expected contents.'];
    }
    case 'int':
    case 'oct':
    case 'str':
    case 'mem':
      return [{ code: expr }, ' does not have the value the test expected:'];
    default:
      return ['Expected ', { code: expected }, ' but got ', { code: actual }, ' for ', { code: expr }, '.'];
  }
}

/** Whether a failure has expected/actual values worth showing side by side. */
export function showsValues(failure) {
  return Boolean(failure) && ['int', 'oct', 'str', 'mem', 'file'].includes(failure.kind);
}
