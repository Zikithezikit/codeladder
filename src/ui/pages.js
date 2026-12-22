// Static pages: about, working locally, not found.
import { loadIndex } from './data.js';
import { h } from './dom.js';
import { downloadUrl, localCommand, siteBase } from './format.js';

const REPO = 'https://github.com/Zikithezikit/codeladder';

function link(href, text) {
  return h('a', { href, rel: 'noopener noreferrer', target: '_blank' }, text);
}

const code = (text) => h('code', null, text);

export function renderAbout(root) {
  document.title = 'About · CodeLadder';
  root.replaceChildren(h('section', { class: 'page' },
    h('h1', null, 'About CodeLadder'),
    h('p', { class: 'lead' },
      'CodeLadder teaches the Linux system-call API in C: files and descriptors, errors and partial I/O, ',
      'directories, processes, pipes, signals, threads and sockets. Each exercise is a small function ',
      'you write, checked by tests, with feedback that explains why something went wrong.'),

    h('h2', null, 'How it works'),
    h('ul', null,
      h('li', null, 'A real 64-bit RISC-V Linux (kernel 4.15) runs inside this browser tab, emulated by ',
        link('https://bellard.org/tinyemu/', 'TinyEMU'), ' compiled to WebAssembly. Nothing runs on a server.'),
      h('li', null, 'When you run the tests, your code is compiled inside that Linux with ',
        link('https://bellard.org/tcc/', 'TinyCC'), ' against the musl C library, and the tests call your ',
        'functions against the real kernel: real ', code('open'), ', real ', code('fork'), ', real ', code('errno'), '.'),
      h('li', null, 'Each test runs in its own process and temporary directory. After each test the harness also checks ',
        'for leaked file descriptors and child processes that were never waited for.'),
      h('li', null, 'The first visit downloads the Linux kernel and the files it touches (several megabytes). ',
        'They are cached, so later visits start faster and work offline.'),
      h('li', null, 'The editor\'s C assistant is ', link('https://clangd.llvm.org/', 'clangd'),
        ', the C language server, also compiled to WebAssembly and running in your browser. It reads the same ',
        'musl headers as the compiler in the Linux guest, so its completions and live errors match what the tests ',
        'will see. It is about 15 MB, downloaded once and cached; you can turn it off below the editor.'),
      h('li', null, 'Your code and progress stay in this browser (', code('localStorage'), '). ',
        'You can export them to a file and import it on another computer.'),
      h('li', null, 'Every exercise can also be downloaded and run locally with ', code('make test'), ': ',
        h('a', { href: '#/local' }, 'work locally'), '.')),

    h('h2', null, 'Contributing'),
    h('p', null, 'The source is on ', link(REPO, 'GitHub'), '. To add an exercise, see ',
      link(`${REPO}/blob/main/docs/EXERCISES.md`, 'docs/EXERCISES.md'), '.'),

    h('h2', null, 'Credits and licenses'),
    h('ul', { class: 'credits' },
      h('li', null, link('https://bellard.org/tinyemu/', 'TinyEMU'), ' by Fabrice Bellard: MIT'),
      h('li', null, link('https://www.kernel.org/', 'Linux'), ' with the TinyEMU patches: GPL-2.0'),
      h('li', null, link('https://alpinelinux.org/', 'Alpine Linux'), ' packages: ',
        link('https://musl.libc.org/', 'musl'), ' (MIT), ', link('https://busybox.net/', 'BusyBox'), ' (GPL-2.0), ',
        link('https://bellard.org/tcc/', 'TinyCC'), ' (LGPL-2.1), strace (LGPL-2.1-or-later), and others under their own licenses'),
      h('li', null, link('https://codemirror.net/', 'CodeMirror'), ' (with its LSP client) and ', link('https://lezer.codemirror.net/', 'Lezer'), ': MIT'),
      h('li', null, link('https://clangd.llvm.org/', 'clangd'), ' from ', link('https://llvm.org/', 'LLVM'),
        ', compiled to WebAssembly for the editor\'s C assistant: Apache-2.0 WITH LLVM-exception (',
        h('a', { href: 'clangd/SOURCES.md' }, 'clangd/SOURCES.md'), ')'),
      h('li', null, link('https://github.com/replit/codemirror-vim', 'codemirror-vim'), ' for vim keys: MIT'),
      h('li', null, link('https://xtermjs.org/', 'xterm.js'), ' (with its fit addon) for the terminal: MIT'),
      h('li', null, link('https://www.brailleinstitute.org/freefont/', 'Atkinson Hyperlegible Next and Mono'),
        ' by the Braille Institute, served from ', link('https://fontsource.org/', 'Fontsource'), ': SIL Open Font License 1.1'),
      h('li', null, link('https://marked.js.org/', 'marked'), ' (at build time): MIT'),
      h('li', null, 'CodeLadder itself: MIT')),
    h('p', { class: 'small' }, 'Where to get the source of every component of the Linux guest: ',
      h('a', { href: 'linux/SOURCES.md' }, 'linux/SOURCES.md'), ' (it links each license text in linux/licenses/). ',
      'The complete corresponding source of each deployed guest, in one archive, is attached to the project\'s ',
      link(`${REPO}/releases`, 'releases'), '. License texts of the JavaScript libraries and the fonts: ',
      h('a', { href: 'THIRD_PARTY_LICENSES.txt' }, 'THIRD_PARTY_LICENSES.txt'), '.'),
  ));
}

export async function renderLocal(root) {
  document.title = 'Work locally · CodeLadder';
  let index = null;
  try {
    index = await loadIndex();
  } catch {
    index = null;
  }
  const first = index?.units.find((u) => u.exercises.length)?.exercises[0];
  const example = first?.slug ?? 'copy-file';
  const bin = first ? first.files.test.replace(/\.c$/, '') : 'test_copy_file';
  const solution = first?.files.solution ?? 'copy_file.c';

  root.replaceChildren(h('section', { class: 'page' },
    h('h1', null, 'Work locally'),
    h('p', { class: 'lead' },
      'Every exercise downloads as a small folder you can build with ', code('make'), ', using your own editor ',
      'and compiler. The tests are the same ones the website runs.'),

    h('h2', null, 'What you need'),
    h('ul', null,
      h('li', null, 'Linux (any distribution, x86_64 or ARM), or WSL on Windows.'),
      h('li', null, code('gcc'), ' or ', code('clang'), ', and ', code('make'),
        '. On Debian or Ubuntu: ', code('sudo apt install build-essential'), '.'),
      h('li', null, code('curl'), ' and ', code('tar'), ' to download (or use the download links below).')),

    h('h2', null, 'Get an exercise'),
    h('p', null, 'Every exercise page has this command in its "Work locally" box:'),
    h('pre', { class: 'command-box kernel' }, localCommand(example)),
    h('p', null, 'It downloads ', code(`${example}.tar.gz`), ', unpacks it into a new ', code(`${example}/`),
      ' folder and runs the tests. The folder holds:'),
    h('ul', null,
      h('li', null, code('README.md'), ': the instructions'),
      h('li', null, code(solution), ': the file you edit'),
      h('li', null, 'the header with the function you implement, the tests, and ', code('ladder.h'), ', the test harness'),
      h('li', null, code('Makefile'))),

    h('h2', null, 'Run the tests'),
    h('dl', { class: 'command-list kernel' },
      h('dt', null, code('make test')), h('dd', null, 'Build and run all tests (the default target).'),
      h('dt', null, code('make sanitize')), h('dd', null, 'The same with AddressSanitizer and UndefinedBehaviorSanitizer.'),
      h('dt', null, code(`LADDER_ONLY=<test name> ./${bin}`)), h('dd', null, 'Run a single test.'),
      h('dt', null, code('make clean')), h('dd', null, 'Remove the compiled test programs.')),
    h('p', null, 'The website compiles with TinyCC and musl on RISC-V; at home you likely use gcc and glibc on x86_64. ',
      'The exercises are written to behave the same on both. If a solution passes in one place and not the other, ',
      'that usually points to undefined behavior: try ', code('make sanitize'), '.'),
    h('p', null, 'Progress is only recorded in the browser. When your solution passes locally, paste it into the ',
      'exercise page and run the tests there to mark it done.'),

    index
      ? [h('h2', null, 'All downloads'),
        ...index.units.filter((u) => u.exercises.length).map((u) => h('section', { class: 'download-unit' },
          h('h3', null, u.title),
          h('ul', { class: 'download-list' }, u.exercises.map((e) => h('li', null,
            h('a', { href: downloadUrl(e.slug), download: `${e.slug}.tar.gz` }, `${e.slug}.tar.gz`),
            ' · ', h('a', { href: `#/ex/${e.slug}` }, e.title))))))]
      : null,
    h('p', { class: 'muted small' }, 'Downloads come from ', code(`${siteBase()}/dl/`), '.'),
  ));
}

export function renderNotFound(root) {
  document.title = 'Not found · CodeLadder';
  root.replaceChildren(h('section', { class: 'page narrow' },
    h('h1', null, 'Page not found'),
    h('p', null, 'There is nothing at this address. Maybe the link is old?'),
    h('p', null, h('a', { class: 'button', href: '#/' }, 'See all lessons'))));
}
