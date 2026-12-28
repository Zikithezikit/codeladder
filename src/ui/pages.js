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
      'If you can write some C and wonder what Linux does when your program runs, this site is for you. ',
      'Each lesson explains a few system calls, shows them at work in a finished program, and then asks you to ',
      'write a small function with them. The tests say what went wrong, and why.'),

    h('h2', null, 'What happens when you run the tests'),
    h('p', null, "There's a whole computer in this browser tab: a 64-bit RISC-V machine, emulated by ",
      link('https://bellard.org/tinyemu/', 'TinyEMU'), ' (compiled to WebAssembly) and running Linux 4.15. ',
      'Your code is compiled inside it with ', link('https://bellard.org/tcc/', 'TinyCC'), ' and the musl C library, ',
      'and the tests call your functions there. The ', code('open'), ', the ', code('fork'), ' and the ', code('errno'),
      ' you get come from a real kernel. None of this happens on a server.'),
    h('p', null, 'Each test runs in its own process and its own temporary directory. When one passes, the site also looks for ',
      'file descriptors you left open and child processes nobody waited for, and warns you if it finds any. ',
      'Bugs like those can hide behind a passing test.'),
    h('p', null, 'The terminals on this site are shells in that same Linux, with its manual: ', code('man 2 open'),
      ' explains a system call, ', code('man ls'), ' a command. Nothing you do there can hurt your computer, ',
      'and if Linux gets into a mess, "Restart Linux" gives you a fresh one. Just be careful with your solution: ',
      'the terminal and the editor share that file, so overwriting it in one overwrites it in the other.'),
    h('p', null, 'The first visit downloads the kernel and the files it touches, which is several megabytes. ',
      "They're cached, so later visits start faster and work offline."),
    h('p', null, "There's a penguin in the logo because that's the Linux mascot. This one has swallowed a ladder."),

    h('h2', null, 'The C assistant'),
    h('p', null, 'The editor gets its completions and live errors from ', link('https://clangd.llvm.org/', 'clangd'),
      ', the C language server, which runs in your browser too. It reads the same musl headers as the compiler in Linux, ',
      'so the C library it knows is the one your code is compiled with. The assistant is about 13 MB, downloaded once. ',
      "If you'd rather do without it, turn it off above the editor."),

    h('h2', null, 'Where your code is kept'),
    h('p', null, "In this browser's ", code('localStorage'), ', and nowhere else. The home page can export it to a file, ',
      'which you can import on another computer.'),
    h('p', null, 'You can also skip the browser: every lesson downloads as a folder and runs on your own machine with ',
      code('make test'), '. ', h('a', { href: '#/local' }, 'Work locally'), ' explains how.'),

    h('h2', null, 'Found a mistake?'),
    h('p', null, 'If a test is wrong, or a lesson lost you halfway, please ',
      link(`${REPO}/issues`, 'open an issue on GitHub'), '. The ', link(REPO, 'source'), ' is there too, and ',
      link(`${REPO}/blob/main/docs/EXERCISES.md`, 'docs/EXERCISES.md'), ' explains how to write a lesson of your own.'),

    h('h2', null, 'Credits and licenses'),
    h('p', null, 'Most of the hard parts were written by other people:'),
    h('ul', { class: 'credits' },
      h('li', null, link('https://bellard.org/tinyemu/', 'TinyEMU'), ' by Fabrice Bellard: MIT'),
      h('li', null, link('https://www.kernel.org/', 'Linux'), ' with the TinyEMU patches: GPL-2.0'),
      h('li', null, link('https://alpinelinux.org/', 'Alpine Linux'), ' packages: ',
        link('https://musl.libc.org/', 'musl'), ' (MIT), ', link('https://busybox.net/', 'BusyBox'), ' (GPL-2.0), ',
        link('https://bellard.org/tcc/', 'TinyCC'), ' (LGPL-2.1), strace (LGPL-2.1-or-later), ',
        link('https://mandoc.bsd.lv/', 'mandoc'), ' (ISC), ', link('https://www.greenwoodsoftware.com/less/', 'less'),
        ' (BSD-2-Clause), and others under their own licenses'),
      h('li', null, 'The manual pages: the ', link('https://www.kernel.org/doc/man-pages/', 'Linux man-pages project'),
        ' (each page names its license), the POSIX standard, by permission of IEEE and The Open Group, and the programs\' own'),
      h('li', null, link('https://codemirror.net/', 'CodeMirror'), ' (with its LSP client) and ', link('https://lezer.codemirror.net/', 'Lezer'), ': MIT'),
      h('li', null, link('https://clangd.llvm.org/', 'clangd'), ' from ', link('https://llvm.org/', 'LLVM'),
        ', compiled to WebAssembly for the editor\'s C assistant: Apache-2.0 WITH LLVM-exception (',
        h('a', { href: 'clangd/SOURCES.md' }, 'clangd/SOURCES.md'), ')'),
      h('li', null, link('https://github.com/replit/codemirror-vim', 'codemirror-vim'), ' for vim keys: MIT'),
      h('li', null, link('https://xtermjs.org/', 'xterm.js'), ' (with its fit addon) for the terminal: MIT'),
      h('li', null, link('https://www.brailleinstitute.org/freefont/', 'Atkinson Hyperlegible Next and Mono'),
        ' by the Braille Institute, packaged by ', link('https://fontsource.org/', 'Fontsource'), ': SIL Open Font License 1.1'),
      h('li', null, link('https://marked.js.org/', 'marked'), ' (at build time): MIT'),
      h('li', null, 'CodeLadder itself: MIT')),
    h('p', { class: 'small' }, 'Where to get the source of everything in this Linux: ',
      h('a', { href: 'linux/SOURCES.md' }, 'linux/SOURCES.md'), ' (it links each license text in linux/licenses/). ',
      'The complete corresponding source of each Linux the site has used, in one archive, is attached to the project\'s ',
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
      'Every lesson downloads as a small folder that builds with ', code('make'), ", so you can use the editor and compiler you're used to. ",
      'The tests are the ones the website runs.'),

    h('h2', null, 'What you need'),
    h('ul', null,
      h('li', null, 'Linux (any distribution, x86_64 or ARM), or WSL on Windows.'),
      h('li', null, code('gcc'), ' or ', code('clang'), ', and ', code('make'),
        '. On Debian or Ubuntu: ', code('sudo apt install build-essential'), '.'),
      h('li', null, code('curl'), ' to download a lesson (or use the links at the end of this page), and ', code('tar'), ' to unpack it.')),

    h('h2', null, 'Get a lesson'),
    h('p', null, 'The Exercise step of every lesson has a command like this one in its "Work locally" box:'),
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
      h('dt', null, code(`LADDER_ONLY=<test name> ./${bin}`)), h('dd', null, 'Run a single test, by the name of its ', code('test_...'), ' function.'),
      h('dt', null, code('make clean')), h('dd', null, 'Remove the compiled test programs.')),
    h('p', null, "The website compiles with TinyCC and musl on RISC-V; at home you're probably on gcc, glibc and x86_64. ",
      'The exercises are written to behave the same on both. If your solution passes in one place and fails in the other, ',
      "it's usually undefined behavior. Try ", code('make sanitize'), '.'),
    h('p', null, "The website can't see what you do at home. To mark a lesson done, paste your solution into its editor ",
      'and run the tests there.'),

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
    h('p', null, 'Linux would call this ', code('ENOENT'), ': no such file or directory. Maybe the link is old?'),
    h('p', null, h('a', { class: 'button', href: '#/' }, 'See all lessons'))));
}
