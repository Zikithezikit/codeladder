// Linux's side of the home page's hero: a real shell, in a folder with a
// real lesson's demo program, and a few commands to try on it.
import { loadDemos, orderedExercises } from './data.js';
import { h } from './dom.js';
import { VM_UNAVAILABLE_TEXT } from './format.js';
import { SAMPLE_COMMANDS, SAMPLE_FILE, SAMPLE_LESSON, SAMPLE_PAGE } from './lessons.js';
import { createRunButtons } from './run-buttons.js';
import {
  FOLDER_FAILED_NOTE, HOME_GREETING, HOME_RESTARTED_NOTE, HOME_RESTART_CONFIRM, leaveQuestion,
} from './shell-text.js';
import { createShellPanel } from './shell.js';

const DIR = 'demo'; // in /home/learner, beside the lessons' folders

// vm -> the boot of Linux the folder was written in: once per boot, so a
// later visit finds what the visitor made of it.
const written = new WeakMap();

/** Returns {el, leaveQuestion, dispose}; leaveQuestion() as the exercise page's. */
export function createHomeShell(index, vmCtrl) {
  const lesson = index.bySlug[SAMPLE_LESSON];
  const number = orderedExercises(index).indexOf(lesson) + 1;
  let shownIn = 0; // the boot of Linux this page last had a shell in

  async function prepare() {
    const machine = vmCtrl.vm();
    const { generation } = machine;
    if (shownIn && shownIn !== generation) shell.printNote(HOME_RESTARTED_NOTE);
    shownIn = generation;
    if (written.get(machine) === generation) return;
    try {
      const status = await machine.putFiles(DIR, await loadDemos(lesson));
      if (status !== 0) throw new Error(`could not write ~/${DIR} (status ${status})`);
      written.set(machine, generation);
    } catch (err) {
      // A restart while writing: the panel prepares again.
      if (machine.generation === generation) shell.printNote(FOLDER_FAILED_NOTE);
      console.warn(err);
    }
  }

  const shell = createShellPanel(vmCtrl, { dir: DIR, prepare, note: null, restartConfirm: HOME_RESTART_CONFIRM });
  // These commands make nothing worth a "Leave site?"; typing does.
  const run = createRunButtons(vmCtrl, shell, { markUsed: false });

  const el = h('div', { class: 'kernel home-linux hero-linux' },
    h('p', { class: 'hero-try' },
      'A real Linux shell, running in this tab. Type anything, or compile ', h('code', null, SAMPLE_FILE), ' from ',
      h('a', { href: `#/ex/${lesson.slug}` }, `lesson\u00a0${number}, ${lesson.title}`),
      ', and then run it. The third command fails on purpose, and the manual page after it says why, under ERRORS.'),
    h('ol', { class: 'hero-commands' }, [...SAMPLE_COMMANDS, SAMPLE_PAGE].map((cmd) => h('li', null,
      h('code', null, h('span', { class: 'console-prompt', 'aria-hidden': 'true' }, '$ '), cmd),
      run.button(cmd)))),
    shell.el);

  // Linux is downloaded and started only where the terminal is shown:
  // narrow windows have no room for it (src/styles/home.css).
  const shown = new ResizeObserver(() => {
    if (!shell.el.clientWidth) return;
    shown.disconnect();
    shell.printNote(vmCtrl.vm() ? HOME_GREETING : VM_UNAVAILABLE_TEXT);
    shell.open();
  });
  shown.observe(shell.el);

  return {
    el,
    leaveQuestion: () => leaveQuestion(shell.foreground()),
    dispose() {
      shown.disconnect();
      run.dispose();
      shell.dispose();
    },
  };
}
