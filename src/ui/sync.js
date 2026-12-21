// The exercise folder in the guest, /home/learner/<slug>/, and its solution
// file kept in step with the editor (spec: "Files between editor and guest").
//
//   const sync = createFileSync({vm, on: vmCtrl.on, dir: slug, name: solution,
//     getText, setText, notify, onGuestChange});
//   await ensureFolder({vm, ex, solutionText,     // once per boot of Linux
//     putFiles: (d, files) => sync.track(files[solution], vm.putFiles(d, files))});
//   vm.watchFile(slug, solution);
//   editor change: sync.edited();  Reset: sync.reset(stub);  leaving: sync.dispose();
//
// The editor is where the solution is saved; the guest copy follows it. A
// change made in the guest is taken by the editor unless the editor has an
// edit the guest has not got yet: then the editor's text wins and is written
// back, with a notice.
import { loadFolderFiles } from './data.js';

export const conflictNotice = (name) => `${name} was changed in the terminal and replaced by the editor's version.`;
export const notTextNotice = (name) => `${name} in the terminal is too large or not text; the editor keeps its version.`;

const MAX_ECHOES = 16; // writes whose CLFILE report may still come

/** The file's text, or null if it is not UTF-8 text (or over the limit: null). */
function decodeText(data) {
  if (!data) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
}

/**
 *   vm:      the LinuxVM (putFiles)
 *   on:      (event, fn) => unsubscribe, the VM controller's on()
 *   dir, name: the watched file, /home/learner/<dir>/<name>
 *   getText, setText: the editor's solution (setText saves it like typing)
 *   notify(text): a short notice for the learner
 *   onGuestChange(): the learner changed the file in the guest
 */
export function createFileSync({
  vm, on, dir, name, getText, setText, notify, onGuestChange = () => {}, delayMs = 500,
}) {
  let known = getText(); // the guest's text, as far as the page knows
  const echoes = [];     // texts the page wrote, oldest first
  let latest = 0;        // counts writes and guest changes, newest last
  let timer = null;
  let disposed = false;

  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };

  /**
   * put: a putFiles promise that writes text as the solution. The guest has
   * text only once it took it (status 0) and nothing newer came meanwhile; a
   * write that failed leaves the edit unsynced, so the next edit or a guest
   * change (a conflict) writes it again.
   */
  function track(text, put) {
    const mine = ++latest;
    echoes.push(text);
    if (echoes.length > MAX_ECHOES) echoes.shift();
    return Promise.resolve(put).then((status) => {
      if (status === 0 && mine === latest) known = text;
      return status;
    });
  }

  function write(text) {
    cancel();
    return track(text, vm.putFiles(dir, { [name]: text }))
      .then((status) => {
        if (status !== 0) console.warn(`could not write ${name} into Linux (status ${status})`);
      }, (err) => console.warn(`could not write ${name} into Linux`, err));
  }

  function fileChanged(change) {
    if (disposed || change?.dir !== dir || change?.name !== name) return;
    const text = decodeText(change.data);
    if (text !== null) {
      // clmux reports the page's own writes too.
      if (text === known) return;
      const i = echoes.indexOf(text);
      if (i >= 0) {
        echoes.splice(0, i + 1);
        known = text; // the guest has it, even if its PUT has not ended
        return;
      }
    }
    echoes.length = 0;
    latest += 1; // a write still running ended before this change
    onGuestChange();
    if (text === null) {
      notify(notTextNotice(name));
      return;
    }
    const current = getText();
    if (current === text) {
      cancel();
      known = text;
    } else if (current !== known) {
      write(current);
      notify(conflictNotice(name));
    } else {
      known = text;
      setText(text);
    }
  }

  const off = on('fileChanged', fileChanged);

  return {
    /** The editor's text changed: write it to the guest once typing stops. */
    edited() {
      if (disposed) return;
      cancel();
      if (getText() !== known) timer = setTimeout(() => write(getText()), delayMs);
    },
    /** The solution written by another PUT (the folder); see track(). */
    track,
    /** Reset: the guest copy gets the starting code now. */
    reset(text) {
      if (disposed) return Promise.resolve();
      return write(text);
    },
    /** Stop syncing; an edit still waiting for its delay is written now. */
    dispose() {
      if (disposed) return;
      if (timer) write(getText());
      disposed = true;
      off();
    },
  };
}

const folders = new WeakMap(); // vm -> Map(slug -> {generation, done})

/**
 * Write the exercise folder: the lesson's demos, the solution, header, tests,
 * ladder.h, the Makefile the download has, and extra files. Once per boot of
 * Linux (vm.generation) per exercise, so a later visit keeps the learner's
 * files. Rejects if the guest did not take them; the next call tries again.
 * putFiles (default vm.putFiles) lets the file sync see the solution's write.
 */
export function ensureFolder({
  vm, ex, solutionText, loadFiles = loadFolderFiles, putFiles = (dir, files) => vm.putFiles(dir, files),
}) {
  if (!folders.has(vm)) folders.set(vm, new Map());
  const bySlug = folders.get(vm);
  const { generation } = vm;
  const entry = bySlug.get(ex.slug);
  if (entry?.generation === generation) return entry.done;
  const done = (async () => {
    const files = { ...(await loadFiles(ex)), ...ex.contents, [ex.files.solution]: solutionText };
    const status = await putFiles(ex.slug, files);
    if (status !== 0) throw new Error(`could not write the exercise folder (status ${status})`);
  })();
  bySlug.set(ex.slug, { generation, done });
  done.catch(() => {
    if (bySlug.get(ex.slug)?.done === done) bySlug.delete(ex.slug);
  });
  return done;
}
