// The exercise folder in the guest, /home/learner/<slug>/, and its solution
// file kept in step with the editor (spec: "Files between editor and guest").
//
//   const sync = createFileSync({vm, on: vmCtrl.on, dir: slug, name: solution,
//     getText, setText, notify, note, announce, undoKey, onGuestChange});
//   const prepare = folderPreparer({getVm, ex, getText, track: sync.track,
//     isDisposed, printNote});  // the terminal panel's prepare()
//   prepare() writes the folder once per boot of Linux (ensureFolder), then
//   watches the solution: clmux reports the file as it is, then its changes.
//   editor change: sync.edited();  Reset: sync.reset(stub);  leaving: sync.dispose();
//
// The editor is where the solution is saved; the guest copy follows it. A
// change made in the guest is taken by the editor unless the editor has an
// edit the guest has not got yet: then the editor's text wins and is written
// back, with a notice.
//
// What the guest has is remembered per machine and boot, past the page
// (guestTexts): a later visit starts from it. A guest change made meanwhile
// (vi ../<slug>/... from another exercise's terminal) then comes with the
// watch's first report and is taken. Editor text that differs from what the
// guest had (saved by another tab) waits for that report: if the guest
// still has what it had, the editor's text is written; if the guest changed
// too, both sides changed, and the editor's text is written with the
// conflict notice. No report within reportWaitMs (no file): it is written.
//
// Writes whose report has not come yet are handed on to the next visit
// (unconfirmedWrites), which keeps those whose PUT has not ended: a page left
// with an edit whose PUT waits (a job holds the guest) is revisited before it
// runs; its report is then that page's write coming back, not a change made
// in the terminal.
import { loadFolderFiles } from './data.js';
import { FOLDER_FAILED_NOTE, RESTARTED_NOTE } from './shell-text.js';

export const conflictNotice = (name) => `${name} was changed in the terminal and replaced by the editor's version.`;
export const notTextNotice = (name) => `${name} in the terminal is too large or not text; the editor keeps its version.`;
/**
 * When a change made in the terminal replaces the editor's text: a quiet
 * note. undoKey is the platform's undo key as the page shows it.
 */
export const takenNotice = (name, undoKey = 'Ctrl+Z') => `${name} was updated from the terminal (${undoKey} in the editor undoes it).`;

const MAX_ECHOES = 16; // writes whose CLFILE report may still come
const REPORT_WAIT_MS = 2000; // how long a revisit waits for the watch's first report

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

const guestTexts = new WeakMap(); // vm -> Map("<dir>/<name>" -> {generation, text})

/** The text the guest had last, as far as any page knows, in this boot of Linux. */
function rememberedText(vm, dir, name) {
  const entry = guestTexts.get(vm)?.get(`${dir}/${name}`);
  return entry?.generation === vm.generation ? entry.text : undefined;
}

function rememberText(vm, dir, name, text) {
  if (!guestTexts.has(vm)) guestTexts.set(vm, new Map());
  guestTexts.get(vm).set(`${dir}/${name}`, { generation: vm.generation, text });
}

/**
 * Drop, in place, the writes made before the current boot of Linux: their
 * reports never come, and a text of theirs made again is a change.
 * echoes: [{text, generation, done}].
 */
function dropStale(echoes, generation) {
  const kept = echoes.filter((echo) => echo.generation === generation);
  echoes.splice(0, echoes.length, ...kept);
  return echoes;
}

const unconfirmedWrites = new WeakMap(); // vm -> Map("<dir>/<name>" -> echoes)

/**
 * A closed page's writes whose report may still come; the next page takes
 * them. Only those whose PUT has not ended: the next page's WATCH reports the
 * file after every PUT that has, and the last of those is the text it
 * remembers. Left in the list, an ended write's text made again in another
 * exercise's terminal would look like an echo. In place: the closed page's
 * writes still land in the array.
 */
function takeUnconfirmed(vm, dir, name) {
  const byFile = unconfirmedWrites.get(vm);
  const echoes = byFile?.get(`${dir}/${name}`) ?? [];
  byFile?.delete(`${dir}/${name}`);
  const pending = dropStale(echoes, vm.generation).filter((echo) => !echo.done);
  echoes.splice(0, echoes.length, ...pending);
  return echoes;
}

function handOnUnconfirmed(vm, dir, name, echoes) {
  if (!unconfirmedWrites.has(vm)) unconfirmedWrites.set(vm, new Map());
  // The array itself: a write the closed page still starts (its folder)
  // lands in it too. Each write carries its boot of Linux.
  unconfirmedWrites.get(vm).set(`${dir}/${name}`, echoes);
}

/**
 *   vm:      the LinuxVM (putFiles, generation)
 *   on:      (event, fn) => unsubscribe, the VM controller's on()
 *   dir, name: the watched file, /home/learner/<dir>/<name>
 *   getText, setText: the editor's solution (setText saves it like typing)
 *   notify(text): a short notice for the learner
 *   note(text): a quiet one, shown (the terminal's dim notes)
 *   announce(text): a quiet one for screen readers (the page's live region)
 *   undoKey: the editor's undo key as the page shows it ('⌘Z', 'Ctrl+Z')
 *   onGuestChange(): the learner changed the file in the guest
 */
export function createFileSync({
  vm, on, dir, name, getText, setText, notify, note = () => {}, announce = () => {}, undoKey = 'Ctrl+Z',
  onGuestChange = () => {}, delayMs = 500, reportWaitMs = REPORT_WAIT_MS,
}) {
  const remembered = rememberedText(vm, dir, name);
  let known = remembered ?? getText(); // the guest's text, as far as the page knows
  // Writes not reported yet, oldest first: [{text, generation, done}].
  const echoes = takeUnconfirmed(vm, dir, name);
  let latest = 0;        // counts writes and guest changes, newest last
  let timer = null;
  let disposed = false;
  // The editor differs from what the guest had: wait for the watch's first
  // report before writing (see the top of this file).
  let awaitingReport = false;
  let reportTimer = null;

  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  const setKnown = (text) => {
    known = text;
    rememberText(vm, dir, name, text);
  };

  /**
   * put: a putFiles promise that writes text as the solution. The guest has
   * text only once it took it (status 0) and nothing newer came meanwhile; a
   * write that failed leaves the edit unsynced, so the next edit or a guest
   * change (a conflict) writes it again.
   */
  function track(text, put) {
    const mine = ++latest;
    const echo = { text, generation: vm.generation };
    dropStale(echoes, vm.generation).push(echo);
    if (echoes.length > MAX_ECHOES) echoes.shift();
    // done: the PUT ended, taken or not (see takeUnconfirmed).
    return Promise.resolve(put).finally(() => { echo.done = true; }).then((status) => {
      if (status === 0 && mine === latest) setKnown(text);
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

  /** The wait for the first report is over: the guest has what it had. */
  function endWait() {
    if (!awaitingReport) return;
    awaitingReport = false;
    clearTimeout(reportTimer);
    reportTimer = null;
  }

  function fileChanged(change) {
    if (disposed || change?.dir !== dir || change?.name !== name) return;
    const text = decodeText(change.data);
    // The first report on a revisit: if the guest has what it had, or what a
    // page wrote, only the editor changed (another tab), and its text is
    // written. If the guest changed too, the rules below (a conflict, unless
    // the two agree).
    const waited = awaitingReport;
    endWait();
    if (text !== null) {
      // clmux reports the page's own writes too. A report of what the page
      // knows also confirms the writes before it, whose own reports may never
      // come (clmux reads the file once for several writes). Left in the
      // list, they would make an older text the learner writes again in the
      // terminal look like an echo. The oldest match: a text written twice
      // keeps its later write in the list.
      let unchanged = text === known;
      const i = dropStale(echoes, vm.generation).findIndex((echo) => echo.text === text);
      if (i >= 0) {
        echoes.splice(0, i + 1);
        setKnown(text); // the guest has it, even if its PUT has not ended
        unchanged = true;
      }
      if (unchanged) {
        if (waited && getText() !== known) write(getText());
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
      setKnown(text);
    } else if (current !== known) {
      write(current);
      notify(conflictNotice(name));
    } else {
      setKnown(text);
      setText(text);
      const taken = takenNotice(name, undoKey);
      note(taken);
      announce(taken);
    }
  }

  const off = on('fileChanged', fileChanged);
  if (remembered !== undefined && getText() !== remembered) {
    awaitingReport = true;
    reportTimer = setTimeout(() => {
      // No report: the file is not there, or the guest is slow. The editor
      // is the saved copy.
      endWait();
      if (!disposed && getText() !== known) write(getText());
    }, reportWaitMs);
  }

  return {
    /** The editor's text changed: write it to the guest once typing stops. */
    edited() {
      if (disposed || awaitingReport) return; // the report decides
      cancel();
      if (getText() !== known) timer = setTimeout(() => write(getText()), delayMs);
    },
    /** The solution written by another PUT (the folder); see track(). */
    track,
    /** Reset: the guest copy gets the starting code now. */
    reset(text) {
      if (disposed) return Promise.resolve();
      endWait();
      return write(text);
    },
    /**
     * Stop syncing; an edit still waiting for its delay is written now. One
     * still waiting for the watch's report is not: the guest may have a
     * change of its own, and the editor's text stays saved in the page.
     */
    dispose() {
      if (disposed) return;
      if (timer) write(getText());
      endWait();
      disposed = true;
      off();
      handOnUnconfirmed(vm, dir, name, echoes);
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

/**
 * The terminal panel's prepare() for an exercise page (src/ui/shell.js):
 * write the folder (once per boot of Linux), say when a restart of Linux
 * lost it, then watch the solution. A page closed meanwhile (isDisposed())
 * stops there: its WATCH would take the watch from the page now open.
 *
 *   getVm(): the LinuxVM or null;  ex: the exercise;  getText(): the editor's solution
 *   track(text, put): the file sync's track (it sees the solution's write)
 *   printNote(text): a note in the terminal
 */
export function folderPreparer({ getVm, ex, getText, track, isDisposed, printNote, loadFiles }) {
  const { solution } = ex.files;
  let folderGeneration = 0; // the boot of Linux this page last wrote the folder in
  return async function prepare() {
    const machine = getVm();
    if (!machine || isDisposed()) return;
    const { generation } = machine;
    try {
      await ensureFolder({
        vm: machine,
        ex,
        solutionText: getText(),
        loadFiles,
        putFiles: (dir, files) => track(files[solution], machine.putFiles(dir, files)),
      });
      if (isDisposed()) return;
      if (folderGeneration && folderGeneration !== generation) printNote(RESTARTED_NOTE);
      folderGeneration = generation;
    } catch (err) {
      if (isDisposed()) return;
      // A restart while writing: the panel prepares again.
      if (machine.generation === generation) printNote(FOLDER_FAILED_NOTE);
      console.warn(err);
    }
    // Every time: a restart of clmux or Linux forgets the watch.
    machine.watchFile(ex.slug, solution);
  };
}
