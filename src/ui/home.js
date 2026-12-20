// The ladder: units in order, each exercise a rung, with progress.
import { loadIndex, orderedExercises } from './data.js';
import { h, icon } from './dom.js';

const STATUS_LABEL = {
  passed: 'Done',
  started: 'In progress',
  'not-started': 'Not started',
};

const DIFFICULTY_LABEL = { 1: 'Easy', 2: 'Medium', 3: 'Hard' };

export function difficultyBadge(level) {
  const n = Math.min(3, Math.max(1, Number(level) || 1));
  return h(
    'span',
    { class: 'difficulty', title: `Difficulty: ${DIFFICULTY_LABEL[n]}` },
    h('span', { class: 'difficulty-dots', 'aria-hidden': 'true' },
      [1, 2, 3].map((i) => h('span', { class: ['dot', i <= n && 'on'] }))),
    h('span', { class: 'difficulty-text' }, DIFFICULTY_LABEL[n]),
  );
}

function progressBar(passed, total, label) {
  const pct = total ? Math.round((passed / total) * 100) : 0;
  return h(
    'div',
    { class: 'progress' },
    h('div', {
      class: 'progress-track',
      role: 'progressbar',
      'aria-valuemin': '0',
      'aria-valuemax': String(total),
      'aria-valuenow': String(passed),
      'aria-valuetext': `${passed} of ${total} done`,
      'aria-label': label,
    }, h('div', { class: 'progress-fill', style: { 'inline-size': `${pct}%` } })),
    h('span', { class: 'progress-text' }, `${passed} / ${total}`),
  );
}

function rung(meta, number, status) {
  return h(
    'li',
    { class: ['rung', `rung-${status}`] },
    h(
      'a',
      { class: 'rung-link', href: `#/ex/${meta.slug}` },
      h('span', { class: 'rung-marker' },
        status === 'passed' ? icon('passed') : h('span', { class: 'rung-number' }, String(number))),
      h('span', { class: 'rung-body' },
        h('span', { class: 'rung-title' }, meta.title),
        meta.syscalls?.length
          ? h('span', { class: 'rung-syscalls' }, meta.syscalls.slice(0, 5).map((s) => h('code', null, s)))
          : null),
      h('span', { class: 'rung-meta' },
        difficultyBadge(meta.difficulty),
        h('span', { class: ['status-pill', `status-${status}`] }, STATUS_LABEL[status])),
    ),
  );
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
      let text = `Imported: ${added} new exercise${added === 1 ? '' : 's'}, ${updated} updated.`;
      if (skipped) text += ` ${skipped} invalid entr${skipped === 1 ? 'y was' : 'ies were'} skipped.`;
      if (!saved) text += ' Your browser could not save the result, so it lasts only until you close this tab.';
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
    { class: 'progress-tools', 'aria-labelledby': 'tools-title' },
    h('h2', { id: 'tools-title', class: 'tools-title' }, 'Your progress'),
    h('p', { class: 'muted' },
      progress.persistent
        ? 'Your progress and code are saved in this browser only. To move to another computer, export a file and import it there.'
        : 'This browser blocks local storage, so your progress lasts only until you close the tab. Export a file to keep it.'),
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
    message,
  );
}

export async function renderHome(root, ctx) {
  const index = await loadIndex();
  const { progress } = ctx;
  document.title = 'CodeLadder: the Linux system-call API in C';

  const render = () => {
    const all = orderedExercises(index);
    const total = progress.summary(all.map((e) => e.slug));
    const next = all.find((e) => progress.status(e.slug) !== 'passed');
    const started = all.some((e) => progress.status(e.slug) !== 'not-started');

    let counter = 0;
    const units = index.units
      .filter((u) => u.exercises.length > 0)
      .map((unit, unitIndex) => {
        const slugs = unit.exercises.map((e) => e.slug);
        const sum = progress.summary(slugs);
        const titleId = `unit-${unit.id}`;
        return h(
          'section',
          { class: ['unit', sum.passed === sum.total && 'unit-done'], 'aria-labelledby': titleId },
          h('header', { class: 'unit-header' },
            h('span', { class: 'unit-number', 'aria-hidden': 'true' }, String(unitIndex + 1)),
            h('div', { class: 'unit-heading' },
              h('h2', { id: titleId, class: 'unit-title' }, unit.title),
              unit.summary ? h('p', { class: 'unit-summary' }, unit.summary) : null),
            progressBar(sum.passed, sum.total, `Progress in ${unit.title}`)),
          h('ol', { class: 'ladder', start: String(counter + 1) },
            unit.exercises.map((meta) => {
              counter += 1;
              return rung(meta, counter, progress.status(meta.slug));
            })),
        );
      });

    const hero = h(
      'section',
      { class: 'hero' },
      h('h1', { class: 'hero-title' }, 'Learn the Linux system-call API, one rung at a time'),
      h('p', { class: 'hero-lead' },
        'Short exercises in C about files, processes, pipes, signals, threads and sockets. ',
        'Your code is compiled and tested against a real Linux kernel running inside this browser tab: ',
        'no install, no account.'),
      all.length
        ? h('div', { class: 'hero-progress' },
          h('span', { class: 'hero-progress-label' }, 'Overall progress'),
          progressBar(total.passed, total.total, 'Overall progress'))
        : null,
      next
        ? h('a', { class: 'button button-primary hero-cta', href: `#/ex/${next.slug}` },
          started ? 'Continue: ' : 'Start: ', next.title, h('span', { 'aria-hidden': 'true' }, ' →'))
        : all.length
          ? h('p', { class: 'hero-done' }, 'You finished every exercise. Well done!')
          : h('p', { class: 'muted' }, 'No exercises yet.'),
      h('p', { class: 'hero-note muted small' },
        'Prefer your own editor and compiler? Every exercise downloads with one command: ',
        h('a', { href: '#/local' }, 'work locally'), '.'),
    );

    content.replaceChildren(hero, h('div', { class: 'ladder-units' }, units));
  };
  // The tools section stays in place across re-renders so its status
  // message survives an import.
  const content = h('div', { class: 'home-content' });
  root.replaceChildren(content, progressTools(ctx));
  render();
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
  return unsubscribe;
}
