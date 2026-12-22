// The exercise folder in the guest, /home/learner/<slug>/, and its solution
// file kept in step with the editor (spec: "Files between editor and guest").
//
//   const sync = createFileSync({vm, on: vmCtrl.on, dir: slug, name: solution,
//     getText, setText, notify, note, announce, undoKey, onGuestChange});
//   const prepare = folderPreparer({getVm, ex, getText, track: sync.track,
//     watching: sync.watching, isDisposed, printNote});  // the terminal panel's prepare()
//   prepare() writes the folder once per boot of Linux (ensureFolder), then
//   watches the solution: clmux reports the file as it is, then its changes.
//   editor change: sync.edited();  Reset: sync.reset(stub);  leaving: sync.dispose();
//
// The editor is where the solution is saved; the guest copy follows it. A
// change made in the guest is taken by the editor unless the editor has an
// edit the guest has not got yet: then the editor's text wins and is written
// back, with a notice.
//
// clmux tags each report of the file (CLFILE): fromPage when its content is
// exactly what the last PUT wrote to it and no change was reported since,
// else not (a change made in the guest). The guest knows the order of the
// page's writes and the learner's; the page does not, so it never guesses
// from the text which report is its own write coming back. The guest
// writing a text equal to the page's last write is reported fromPage, and
// rightly: the guest then has the page's write. Once a change was
// reported, the page may have taken it without writing, so clmux reports
// the page's last write made again (vi's undo, cp) as a change.
//
// What the guest has, as far as this tab knows, is remembered per machine,
// boot and file, past the page (guestTexts): the text of the last write
// that ended with status 0 (in the order the guest ran them, whichever page
// made them), or of the last report; and the text of a write that failed
// since (see guestTexts). A later visit starts from it. On a
// revisit (the folder was written in this boot, or a write of it failed
// after it may have written: see ensureFolder), nothing is written before
// the watch's first report: a change made meanwhile from another
// exercise's terminal comes with it and is taken; editor text that differs
// from what the guest had (saved by another tab) is written, silently if
// the guest still has what it had, with the conflict notice if it changed
// too. No report within reportWaitMs of clmux running the page's WATCH (no
// file): the editor's text is written if it differs, or if a write failed
// since. The wait starts there, not when the page opens: the WATCH goes
// out after the folder write, which may queue behind a job, and clmux runs
// it after the job or PUT in flight. A write made before the report would
// be pending when it comes, and a change made meanwhile would be written
// over with the conflict notice instead of taken.
import { loadFolderFiles } from './data.js';
import { FOLDER_FAILED_NOTE, RESTARTED_NOTE } from './shell-text.js';

export const conflictNotice = (name) => `You changed ${name} in the editor and in the terminal. The editor's version was kept.`;
export const notTextNotice = (name) => `${name} in the terminal is too large or not text; the editor keeps its version.`;
/**
 * When a change made in the terminal replaces the editor's text: a quiet
 * note. undoKey is the platform's undo key as the page shows it.
 */
export const takenNotice = (name, undoKey = 'Ctrl+Z') => `${name} was updated from the terminal (${undoKey} in the editor undoes it).`;

const REPORT_WAIT_MS = 2000; // how long a revisit waits for the watch's first report
// PUT statuses after which the guest's files are as they were: 254 (no
// archive, a bad name, no fork, no folder) and 127 (no tar). Any other
// failure (-1: the page stopped waiting; tar's own, or a signal) may have
// written the file.
const NOTHING_WRITTEN = new Set([254, 127]);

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

// vm -> Map("<dir>/<name>" -> {generation, text, failed}). failed: the text
// of a write that ended with another status than 0 (and not one of
// NOTHING_WRITTEN) since the last write that ended well or the last report. The guest may have it whole (the
// page stopped waiting, and the guest ran it later) or in part (tar wrote
// the file, then failed), and clmux does not tag it p.
const guestTexts = new WeakMap();

/** What this tab knows of the file in the guest, in this boot of Linux. */
function guestEntry(vm, dir, name) {
  const entry = guestTexts.get(vm)?.get(`${dir}/${name}`);
  return entry?.generation === vm.generation ? entry : undefined;
}

/**
 * generation: the boot of Linux the write or report is from; an older one
 * is dropped. failed: text is that of a write that failed (see above).
 */
function rememberText(vm, generation, dir, name, text, failed = false) {
  if (generation !== vm.generation) return;
  if (!guestTexts.has(vm)) guestTexts.set(vm, new Map());
  const entry = failed
    ? { generation, text: guestEntry(vm, dir, name)?.text, failed: text }
    : { generation, text, failed: undefined };
  guestTexts.get(vm).set(`${dir}/${name}`, entry);
}

// vm -> Map(slug -> {generation, done}), see ensureFolder; done is null
// after a write that failed and may have written.
const folders = new WeakMap();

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
  // Until a write of this boot ends or a report comes, the editor's text
  // stands for the guest's (the folder is written from it).
  let fallback = getText();
  const known = () => guestEntry(vm, dir, name)?.text ?? fallback;
  const setKnown = (text) => {
    fallback = text;
    rememberText(vm, vm.generation, dir, name, text);
  };
  let writing = 0;   // this page's writes not ended yet
  let timer = null;  // an edit waiting for its delay
  let disposed = false;
  // A revisit: wait for the watch's first report before writing (see the
  // top of this file). The timer runs from when clmux runs the WATCH.
  let awaitingReport = folders.get(vm)?.get(dir)?.generation === vm.generation;
  let reportTimer = null;
  let watches = 0; // the page's WATCHes sent; the last one's wait counts

  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  const pending = () => writing > 0 || timer !== null;

  /**
   * start(onEnd): a putFiles promise that writes text as the solution;
   * onEnd(status) comes when the PUT ends, before any later report. A
   * write that ended with status 0 is what the guest has; one that failed
   * leaves the edit unsynced, so the next edit or a guest change (a
   * conflict) writes it again. Until then, a t report of its text is this
   * write's, and one of the text known before is not "no change": the
   * guest may have run the write after all. A write that wrote nothing
   * (NOTHING_WRITTEN) leaves what is known as it was.
   */
  function track(text, start) {
    const { generation } = vm;
    let ended = false;
    const end = (status) => {
      if (ended) return;
      ended = true;
      writing -= 1;
      if (!NOTHING_WRITTEN.has(status)) rememberText(vm, generation, dir, name, text, status !== 0);
    };
    writing += 1;
    let put;
    try {
      put = Promise.resolve(start(end));
    } catch (err) {
      put = Promise.reject(err);
    }
    return put.then((status) => {
      end(status);
      return status;
    }, (err) => {
      end(-1);
      throw err;
    });
  }

  function write(text) {
    cancel();
    return track(text, (onEnd) => vm.putFiles(dir, { [name]: text }, { onEnd }))
      .then((status) => {
        if (status !== 0) console.warn(`could not write ${name} into Linux (status ${status})`);
      }, (err) => console.warn(`could not write ${name} into Linux`, err));
  }

  /** The wait for the first report is over. */
  function endWait() {
    if (!awaitingReport) return;
    awaitingReport = false;
    clearTimeout(reportTimer);
    reportTimer = null;
  }

  function fileChanged(change) {
    if (disposed || change?.dir !== dir || change?.name !== name) return;
    const text = decodeText(change.data);
    endWait();
    const { failed } = guestEntry(vm, dir, name) ?? {};
    const ours = failed === undefined ? text === known() : text === failed;
    if (text !== null && (change.fromPage || ours)) {
      // The guest has a write of the page's (or what the page thinks it
      // has: clmux forgets old writes; or a write that failed after tar
      // wrote the file), so nothing changed there. The editor's text, if
      // it differs, is newer (typed meanwhile, or saved by another tab).
      setKnown(text);
      if (getText() !== text && !pending()) write(getText());
      return;
    }
    // Changed in the guest since the page's last write to it.
    onGuestChange();
    if (text === null) {
      notify(notTextNotice(name));
      return;
    }
    const current = getText();
    if (current === text) {
      cancel();
      setKnown(text);
    } else if (current === known() && !pending()) {
      setKnown(text);
      setText(text);
      const taken = takenNotice(name, undoKey);
      note(taken);
      announce(taken);
    } else {
      // Both changed: the editor's text wins.
      setKnown(text);
      write(current);
      notify(conflictNotice(name));
    }
  }

  /** No report within reportWaitMs of clmux running the WATCH. */
  function waitForReport() {
    clearTimeout(reportTimer);
    reportTimer = setTimeout(() => {
      // No report: the file is not there, or the guest is slow. The editor
      // is the saved copy. A write that failed since the last report or
      // good write may have left no file (see ensureFolder).
      endWait();
      const failed = guestEntry(vm, dir, name)?.failed !== undefined;
      if (!disposed && (getText() !== known() || failed)) write(getText());
    }, reportWaitMs);
  }

  const off = on('fileChanged', fileChanged);

  return {
    /** The editor's text changed: write it to the guest once typing stops. */
    edited() {
      if (disposed || awaitingReport) return; // the report decides
      cancel();
      if (getText() !== known()) timer = setTimeout(() => write(getText()), delayMs);
    },
    /** The solution written by another PUT (the folder); see track(). */
    track,
    /**
     * The page sent its WATCH; handled (vm.watchFile's promise) resolves
     * when clmux runs it. A revisit's wait for the report starts then.
     */
    watching(handled) {
      if (disposed || !awaitingReport) return;
      const watch = ++watches;
      clearTimeout(reportTimer);
      const start = () => {
        if (awaitingReport && watch === watches) waitForReport();
      };
      Promise.resolve(handled).then(start, start);
    },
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
     * Writes still running go on, and what they wrote is remembered.
     */
    dispose() {
      if (disposed) return;
      if (timer) write(getText());
      endWait();
      disposed = true;
      off();
    },
  };
}

/**
 * Write the exercise folder: the lesson's demos, the solution, header, tests,
 * ladder.h, the Makefile the download has, and extra files. Once per boot of
 * Linux (vm.generation) per exercise, so a later visit keeps the learner's
 * files. Rejects if the guest did not take them; the next call tries again.
 * putFiles (default vm.putFiles) lets the file sync see the solution's write.
 *
 * A write that failed after it may have written (any status but those of
 * NOTHING_WRITTEN) leaves a mark: a later visit is a revisit (its file
 * sync waits for the watch's report), and the next call writes the folder
 * without the solution, since the guest's may be newer than the editor's
 * (changed from another exercise's terminal, or the failed write ran
 * later). The sync decides on it from the report. watched: the caller has
 * watched the solution since that write, so a change was reported, and
 * the solution is written too.
 */
export function ensureFolder({
  vm, ex, solutionText, loadFiles = loadFolderFiles, putFiles = (dir, files) => vm.putFiles(dir, files),
  watched = false,
}) {
  if (!folders.has(vm)) folders.set(vm, new Map());
  const bySlug = folders.get(vm);
  const { generation } = vm;
  const entry = bySlug.get(ex.slug);
  if (entry?.generation === generation && entry.done) return entry.done;
  const again = entry?.generation === generation;
  let status;
  const done = (async () => {
    const files = { ...(await loadFiles(ex)), ...ex.contents };
    if (!again || watched) files[ex.files.solution] = solutionText;
    status = await putFiles(ex.slug, files);
    if (status !== 0) throw new Error(`could not write the exercise folder (status ${status})`);
  })();
  bySlug.set(ex.slug, { generation, done });
  done.catch(() => {
    if (bySlug.get(ex.slug)?.done !== done) return;
    // No status: the files could not be loaded, or Linux did not start.
    if (!again && (status === undefined || NOTHING_WRITTEN.has(status))) bySlug.delete(ex.slug);
    else bySlug.set(ex.slug, { generation, done: null });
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
 *   track(text, start): the file sync's track (it sees the solution's write)
 *   watching(handled): the file sync's watching (its WATCH went out)
 *   printNote(text): a note in the terminal
 */
export function folderPreparer({
  getVm, ex, getText, track, watching, isDisposed, printNote, loadFiles,
}) {
  // Without it a revisit's sync would wait for a report forever.
  if (typeof watching !== 'function') throw new TypeError('folderPreparer needs watching');
  const { solution } = ex.files;
  let folderGeneration = 0; // the boot of Linux this page last wrote the folder in
  let watchGeneration = 0; // the boot of Linux this page watches the solution in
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
        putFiles: (dir, files) => (solution in files
          ? track(files[solution], (onEnd) => machine.putFiles(dir, files, { onEnd }))
          : machine.putFiles(dir, files)),
        watched: watchGeneration === generation,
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
    watching(machine.watchFile(ex.slug, solution));
    watchGeneration = generation;
  };
}
