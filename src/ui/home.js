// Home: a hero with a real shell on Linux's side, then the lessons in
// order, each one row across both sides: on your side its number, title and
// state; on Linux's side the calls it uses.
import { loadIndex, orderedExercises } from './data.js';
import { h, icon, inlineCode } from './dom.js';
import { createHomeShell } from './home-shell.js';
import { doneText, fitCalls, lessonState, mainAction } from './lessons.js';

const MORE = 'and more';

function lessonRow(meta, number, status, current) {
  const calls = meta.syscalls ?? [];
  return h('li', null, h(
    'a',
    {
      class: ['sides', 'lesson', `lesson-${status}`],
      href: `#/ex/${meta.slug}`,
      'aria-current': current ? 'step' : null,
      dataset: { focusKey: `lesson:${meta.slug}` },
    },
    // Read as "3. Copy a File, In progress. Calls: open, read, write, close."
    h('span', { class: 'lesson-you' },
      h('span', { class: 'lesson-number' }, String(number)),
      h('span', { class: 'visually-hidden' }, '. '),
      h('span', { class: 'lesson-title' }, meta.title),
      h('span', { class: 'visually-hidden' }, ', '),
      h('span', { class: 'lesson-state' }, lessonState(status, meta.difficulty))),
    h('span', { class: 'kernel lesson-calls' },
      calls.length ? h('span', { class: 'visually-hidden' }, `. Calls: ${calls.join(', ')}.`) : null,
      // Filled by fitAllCalls with the calls that fit.
      h('span', { class: 'calls', 'aria-hidden': 'true', dataset: { calls: calls.join(' ') } })),
  ));
}

function progressTools(ctx) {
  const { progress } = ctx;
  const fileInput = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'visually-hidden',
    tabindex: '-1',
    'aria-hidden': 'true',
  });
  const message = h('p', { class: 'tools-message', role: 'status' });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      if (file.size > 5_000_000) throw new Error('The file is too large.');
      const { added, updated, skipped, saved } = progress.importJSON(await file.text());
      let text = `Imported: ${added} new lesson${added === 1 ? '' : 's'}, ${updated} updated.`;
      if (skipped) text += ` ${skipped} invalid entr${skipped === 1 ? 'y was' : 'ies were'} skipped.`;
      if (!saved) text += " Your browser couldn't save it, though, so it lasts only until you close or reload this tab.";
      // The message is a status region: screen readers announce it.
      message.textContent = text;
      message.className = saved ? 'tools-message ok' : 'tools-message error';
    } catch (err) {
      message.textContent = `Import failed: ${err.message}`;
      message.className = 'tools-message error';
    }
  });
  return h(
    'section',
    { class: 'sides home-tools', 'aria-labelledby': 'tools-title' },
    h('div', { class: 'home-you' },
      h('h2', { id: 'tools-title', class: 'tools-title' }, 'Your progress'),
      h('p', { class: 'muted' },
        progress.persistent
          ? 'Your code and progress live in this browser and nowhere else. Changing computers? Export them to a file here and import it there.'
          : "This browser won't let the site save anything, so your progress is gone once you close or reload the tab. Export it to a file to keep it."),
      h('div', { class: 'button-row' },
        h('button', {
          type: 'button',
          class: 'button',
          onclick: () => {
            const name = progress.download();
            message.textContent = `Progress saved to ${name}.`;
            message.className = 'tools-message ok';
          },
        }, icon('download'), 'Export to a file'),
        h('button', { type: 'button', class: 'button', onclick: () => fileInput.click() },
          icon('upload'), 'Import from a file'),
        fileInput),
      message),
    h('div', { class: 'kernel home-linux' }),
  );
}

/**
 * Show in each row its calls, whole, if they fit its Linux cell; else
 * those that fit and "and more". The cells all have one width; the
 * stylesheet says how many lines a row may use (--calls-lines) and how
 * many calls go before "and more" at most (--calls-max).
 */
function callsFitter(content) {
  let shown = '';
  return function fitAllCalls({ force = false } = {}) {
    const cell = content.querySelector('.lesson-calls');
    if (!cell) return;
    const probe = h('span', { class: 'calls calls-probe', 'aria-hidden': 'true' },
      h('code', null, '0'.repeat(20)), h('span', { class: 'calls-more' }, MORE));
    cell.append(probe);
    const style = getComputedStyle(probe);
    const char = probe.firstChild.getBoundingClientRect().width / 20;
    const more = probe.lastChild.getBoundingClientRect().width;
    const gap = parseFloat(style.columnGap) || 0;
    const lines = parseInt(style.getPropertyValue('--calls-lines'), 10) || 1;
    const maxCalls = parseInt(style.getPropertyValue('--calls-max'), 10) || Infinity;
    probe.remove();
    const cellStyle = getComputedStyle(cell);
    const width = cell.clientWidth - parseFloat(cellStyle.paddingInlineStart) - parseFloat(cellStyle.paddingInlineEnd);
    const key = [width, char, more, gap, lines, maxCalls].join();
    if ((key === shown && !force) || !(char > 0)) return;
    shown = key;
    for (const calls of content.querySelectorAll('.lesson-calls .calls')) {
      const names = calls.dataset.calls ? calls.dataset.calls.split(' ') : [];
      const fit = fitCalls(names.map((n) => n.length * char), { width, gap, more, lines, maxCalls });
      const shownCalls = names.slice(0, fit.count).map((n) => h('code', null, n));
      if (fit.more) shownCalls.push(h('span', { class: 'calls-more' }, MORE));
      calls.replaceChildren(...shownCalls);
    }
  };
}

/** Returns {name, leaveQuestion(), dispose()}, as the exercise page does. */
export async function renderHome(root, ctx) {
  const index = await loadIndex();
  if (!root.isConnected) return null; // the reader went on to another page
  const { progress } = ctx;
  document.title = 'CodeLadder: the Linux system-call API in C';

  // The terminal is built once: only what progress changes is drawn again.
  const you = h('div', { class: 'home-you hero-you' });
  const units = h('div', { class: 'units' });
  const shell = createHomeShell(index, ctx.vm);
  const content = h('div', { class: 'home-content' },
    h('section', { class: 'sides home-hero', 'aria-labelledby': 'home-title' }, you, shell.el),
    units);
  const fitAllCalls = callsFitter(content);

  const render = () => {
    const all = orderedExercises(index);
    const statusOf = (slug) => progress.status(slug);
    const total = progress.summary(all.map((e) => e.slug));
    const action = mainAction(all, statusOf);

    let counter = 0;
    const sections = index.units
      .filter((u) => u.exercises.length > 0)
      .map((unit) => {
        const sum = progress.summary(unit.exercises.map((e) => e.slug));
        const titleId = `unit-${unit.id}`;
        return h(
          'section',
          { class: 'unit', 'aria-labelledby': titleId },
          h('div', { class: 'sides unit-head' },
            h('div', { class: 'home-you' },
              h('h2', { id: titleId, class: 'unit-title' }, unit.title),
              unit.summary ? h('p', { class: 'unit-summary' }, inlineCode(unit.summary)) : null),
            h('p', { class: 'kernel home-linux unit-count' }, doneText(sum.passed, sum.total))),
          h('ol', { class: 'lessons', start: String(counter + 1) },
            unit.exercises.map((meta) => {
              counter += 1;
              return lessonRow(meta, counter, statusOf(meta.slug), meta.slug === action.slug);
            })),
        );
      });

    const hero = [
      h('h1', { id: 'home-title', class: 'hero-title', tabindex: '-1', dataset: { focusKey: 'title' } }, 'You write the\u00a0C. A real Linux kernel answers.'),
      h('p', { class: 'hero-lead' },
        `These ${all.length} short lessons show you what happens when a Linux program opens a file, starts another `,
        "program, catches a signal or talks over a socket. There's nothing to install and no account to make."),
      h('div', { class: 'hero-action' },
        action.slug
          ? h('a', { class: 'button button-primary', href: `#/ex/${action.slug}`, dataset: { focusKey: 'main' } }, action.text)
          : h('p', { class: ['hero-status', action.kind === 'done' && 'hero-done'] }, action.text),
        action.kind === 'start' || action.kind === 'continue'
          ? h('p', { class: 'hero-count' }, doneText(total.passed, total.total))
          : null),
      h('p', { class: 'hero-note' },
        'You read for a few minutes, run a finished program, then write a small function yourself and test it. ',
        "Expect some of the tests to fail at first. They'll tell you what went wrong."),
      h('p', { class: 'hero-note' },
        'You can also ', h('a', { href: '#/local' }, 'work locally'),
        ', with your own editor and compiler: every lesson downloads with one command.'),
    ];

    // A re-render keeps keyboard focus on the same row or button.
    const focused = content.contains(document.activeElement) ? document.activeElement.dataset.focusKey : undefined;
    you.replaceChildren(...hero);
    units.replaceChildren(...sections);
    if (focused) {
      // The main button is gone once every lesson is done: the heading then.
      const again = content.querySelector(`[data-focus-key="${CSS.escape(focused)}"]`) ?? content.querySelector('h1');
      again.focus({ preventScroll: true });
    }
    fitAllCalls({ force: true });
  };
  // The tools section stays in place across re-renders so its status
  // message survives an import.
  root.replaceChildren(h('div', { class: 'home' }, content, progressTools(ctx)));
  render();

  // Rows show the calls that fit: again when the column's width or the
  // font changes.
  let frame = 0;
  const refit = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => fitAllCalls());
  };
  const resize = new ResizeObserver(refit);
  resize.observe(content);
  document.fonts?.ready.then(refit);

  // Progress can change in another tab (progress.sync() on 'storage').
  // Re-render only when a status changed, so keyboard focus is not lost to
  // a mere autosave elsewhere.
  const statuses = () => orderedExercises(index).map((e) => progress.status(e.slug)).join();
  let shown = statuses();
  const unsubscribe = progress.subscribe(() => {
    const now = statuses();
    if (now === shown) return;
    shown = now;
    render();
  });
  return {
    name: 'home',
    leaveQuestion: shell.leaveQuestion,
    dispose() {
      unsubscribe();
      resize.disconnect();
      cancelAnimationFrame(frame);
      shell.dispose();
    },
  };
}
