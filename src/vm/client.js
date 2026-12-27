// The page side of the Linux VM. TinyEMU runs in a dedicated Web Worker
// (src/vm/worker.js, bundled to dist/vm-worker.js) so the page never
// freezes. See docs/ARCHITECTURE.md, "In the browser".
//
//   const vm = new LinuxVM({ base: '/linux/' });
//   vm.onStatus = (s) => {};    // 'idle' | 'loading' | 'booting' | 'ready' | 'busy' | 'crashed'
//   vm.onProgress = (p) => {};  // {loadedBytes, phase}
//   await vm.boot();
//   const out = await vm.runJob({ files: { 'run.sh': '...' }, timeoutSeconds: 10 });
//   // out = { status, output, timedOut, crashed, truncated, filesMissing, durationMs }
//
// The terminal and the files (clmux, docs/ARCHITECTURE.md, "The console
// protocol"):
//
//   vm.onShellOutput = (bytes) => {};  vm.onShellExit = () => {};
//   vm.onFileChanged = ({dir, name, data, fromPage}) => {};  // data null: too large;
//                      // fromPage: it is exactly what the last putFiles wrote there
//   vm.onForeground = ({busy, name}) => {};  vm.onPause = (paused) => {};
//   vm.onRebooted = () => {};  // after every boot but the first
//   vm.onUnread = () => {};    // a file did not download: a program in the shell got an I/O error
//   vm.onDownloading = (active) => {};  // the guest waits for a file, or no longer does
//   await vm.openShell(dir, {cols, rows});  // rejects after 30 s without an answer
//   vm.shellInput(data); vm.resizeShell(cols, rows);
//   await vm.watchFile(dir, name);  // onFileChanged: the file as it is, then its changes;
//                                   // resolves when clmux runs the WATCH
//   const status = await vm.putFiles(dir, { 'name': '...' });  // 0: written
//   vm.putFiles(dir, files, { onEnd: (status) => {} });  // onEnd: at CLPUT, in order

import { ConsoleParser, PROTOCOL_VERSION } from './protocol.js';
import { createTar } from './tar.js';

const DEFAULT_BOOT_TIMEOUT = 300; // seconds, including downloads
const WATCHDOG_GRACE = 20;        // seconds beyond the job's own time limit
const DOWNLOAD_GRACE = 120;       // extra seconds while the guest waits on downloads
const UPDATE_RESTART_INTERVAL = 60000; // ms: refused again this soon, with nothing newer to wait for, Linux stops
const TAKEOVER_TIMEOUT = 30000;        // ms: waiting for the new service worker, before asking the old one again

// The health probe (_probe): /bin/true needs a fork, echo is a builtin.
const PROBE_OK = 'codeladder-probe-ok';
const PROBE_SCRIPT = `/bin/true && echo ${PROBE_OK}\n`;
const PROBE_TIMEOUT = 5; // seconds

const PUT_TIMEOUT = 30;   // seconds the guest may take to answer a PUT
const SHELL_TIMEOUT = 30; // ... and a TOPEN (not counting a job or PUT before it)
const MAX_HELD_INPUT = 65536; // bytes typed while a shell opens, kept for it
const STALE_LINUX = 'the site was updated while Linux was running: reload the page';
const TIN_CHUNK = 3072;   // raw bytes per TIN line (clmux reads lines up to 64 KiB)

const encoder = new TextEncoder();

/**
 * A result that can also mean the guest is broken: the archive could not
 * be unpacked (254, e.g. the guest's /tmp is full), the time limit killed
 * the job (processes it left behind may survive the agent's cleanup), or
 * the shell could not fork.
 */
function suspect(result) {
  return result.status === 254 || result.status === 137 || /can't fork/.test(result.output);
}

export class LinuxVM {
  /**
   * @param {object} [options]
   * @param {string} [options.base='/linux/']  where vendor/linux is served
   *   (tinyemu.js, tinyemu.wasm, vm.cfg, bbl64.bin, kernel-riscv64.bin, rootfs/)
   * @param {string|URL} [options.workerUrl]   the worker script; default
   *   "../vm-worker.js" relative to base (dist/vm-worker.js beside dist/linux/)
   * @param {'module'|'classic'} [options.workerType='module']
   * @param {(url: URL|string, options: object) => Worker} [options.createWorker]
   *   worker factory (tests use it to run the worker under Node)
   * @param {string} [options.moduleUrl]  where the worker imports tinyemu.js
   *   from (default base + 'tinyemu.js')
   * @param {number} [options.memoryMB=192]
   * @param {number} [options.bootTimeoutSeconds=300]
   * @param {number} [options.watchdogGraceSeconds=20]  how long past a job's
   *   time limit the guest may stay silent before it is rebooted
   * @param {number} [options.maxJobOutput]  characters of job output kept
   * @param {number} [options.putTimeoutSeconds=30]  how long a PUT may go
   *   unanswered before putFiles gives up with -1
   * @param {number} [options.shellTimeoutSeconds=30]  how long a TOPEN may
   *   go unanswered before openShell rejects
   * @param {ServiceWorkerContainer} [options.serviceWorker]  default
   *   navigator.serviceWorker (tests)
   */
  constructor(options = {}) {
    this.options = options;
    const origin = globalThis.location?.href ?? 'http://localhost/';
    this.base = new URL(options.base ?? '/linux/', origin).href;
    if (!this.base.endsWith('/')) this.base += '/';
    this.workerUrl = options.workerUrl ?? new URL('../vm-worker.js', this.base).href;

    this.onStatus = null;
    this.onProgress = null;
    this.onShellOutput = null;
    this.onShellExit = null;
    this.onFileChanged = null;
    this.onForeground = null;
    this.onPause = null;
    this.onRebooted = null;
    this.onUnread = null;
    this.onDownloading = null;
    this.status = 'idle';

    this._worker = null;
    this._bootPromise = null;
    this._queue = Promise.resolve();
    this._terminalListeners = new Set();
    this._nextJobId = 1;
    this._nextPingId = 1;
    this._job = null;         // the job in flight
    this._pings = new Map();  // ping id -> resolve
    this._nextShellId = 1;
    this._shellOpens = new Map(); // TOPEN id -> {resolve, reject, timer}
    this._heldInput = [];     // shellInput while a TOPEN is pending
    this._shellRunning = false;
    this._nextPutId = 1;
    this._put = null;         // the PUT in flight
    this._afterInFlight = []; // resolved when the job or PUT in flight ends
    this._readyGeneration = 0; // the generation that last said CLREADY
    this._downloading = false;
    this._takeover = null;    // settles once the new service worker is there (_restartForUpdate)
    this._generation = 0;     // bumped by every reboot (see get generation)
    this._loadedBytes = 0;
    this._phase = 'loading';
    this.log = [];            // recent console text outside of jobs (boot log)
  }

  /** Bumped by every boot and reboot: a new machine, with empty folders. */
  get generation() {
    return this._generation;
  }

  /**
   * Boot the machine. Resolves when clmux says CLREADY. After an update of
   * the site it starts once the new service worker is there, whoever asks.
   */
  boot() {
    if (this._bootPromise) return this._bootPromise;
    this._bootPromise = new Promise((resolve, reject) => {
      this._bootResolve = resolve;
      this._bootReject = reject;
    });
    // Callers that only fire and forget must not see unhandled rejections.
    this._bootPromise.catch(() => {});
    this._startedAt = now();
    this._loadedBytes = 0;
    this._phase = 'loading';
    this._setStatus('loading');
    this._progress();
    const generation = ++this._generation;
    if (this._takeover) {
      this._takeover.then(() => {
        if (generation === this._generation) this._startWorker(generation);
      });
    } else this._startWorker(generation);
    return this._bootPromise;
  }

  _startWorker(generation) {
    let version = null; // CLVERSION, which comes just before CLREADY
    const parser = new ConsoleParser({
      onVersion: (v) => {
        version = v;
      },
      onReady: () => {
        const v = version;
        version = null;
        this._onReady(generation, v);
      },
      onPong: (id) => {
        const resolve = this._pings.get(id);
        if (resolve) {
          this._pings.delete(id);
          resolve(true);
        }
      },
      onEnd: (id, status, output, truncated) =>
        this._onJobEnd(generation, id, status, output, truncated),
      // Until clmux runs a new TOPEN, the previous session lives on (a
      // program there may still print): its output is not the new
      // terminal's. This runs as the frames are parsed, so the new shell's
      // first output, often in the same chunk as CLTOPEN, is kept.
      onShellOutput: (bytes) => {
        if (!this._shellOpens.size) this.onShellOutput?.(bytes);
      },
      onShellOpen: (id) => {
        const open = this._shellOpens.get(id);
        this._shellOpens.delete(id);
        clearTimeout(open?.timer);
        this._shellRunning = true;
        // clmux forgets the old session's program without a CLFG 0.
        this.onForeground?.({ busy: false, name: '' });
        // What was typed meanwhile is for the new shell.
        if (!this._shellOpens.size) this._sendInput(this._heldInput.splice(0));
        open?.resolve();
      },
      onShellExit: () => {
        // CLTEXIT names no session. While a TOPEN is pending it is the end
        // of the session that TOPEN replaces (it ended just before clmux
        // read the TOPEN), not of the new shell; a new shell that cannot
        // start is caught by openShell's time limit.
        if (this._shellOpens.size) return;
        this._shellRunning = false;
        this.onShellExit?.();
      },
      onPut: (id, status) => {
        if (this._put?.id === id) this._finishPut(status);
      },
      onFile: (dir, name, data, fromPage) => this.onFileChanged?.({ dir, name, data, fromPage }),
      onForeground: (busy, name) => this.onForeground?.({ busy, name }),
      onPause: (paused) => this.onPause?.(paused),
      onText: (text) => {
        this.log.push(text);
        if (this.log.length > 200) this.log.splice(0, this.log.length - 200);
      },
    }, { maxJobOutput: this.options.maxJobOutput });
    this._parser = parser;
    const decoder = new TextDecoder('utf-8');

    let worker;
    try {
      worker = this._createWorker();
    } catch (e) {
      this._fail(generation, `cannot start the VM worker: ${e?.message ?? e}`);
      return;
    }
    this._worker = worker;
    worker.onmessage = (e) => {
      if (generation !== this._generation) return;
      const msg = e.data;
      switch (msg.type) {
        case 'output': {
          const text = decoder.decode(msg.data, { stream: true });
          for (const fn of this._terminalListeners) fn(text);
          parser.push(text);
          break;
        }
        case 'progress':
          this._loadedBytes = msg.loadedBytes;
          this._job?.unread.delete(msg.url); // it came after all
          this._progress();
          break;
        case 'unread':
          this._job?.unread.add(msg.url);
          // Without a file of its boot (all but the preload list), Linux stops, hangs or can't run a test.
          if (this._bootReject) this._fail(generation, 'failed to fetch the files of Linux');
          else if (!this._job || this._job.shellWaits) this.onUnread?.();
          break;
        case 'phase':
          this._phase = msg.phase;
          if (msg.phase === 'booting' && this.status === 'loading') this._setStatus('booting');
          this._progress();
          break;
        case 'downloading':
          this._setDownloading(msg.active);
          break;
        case 'log':
          this.log.push(msg.text + '\n');
          break;
        case 'fatal':
          if (msg.stale && this._restartForUpdate()) break;
          this._fail(generation, msg.stale ? STALE_LINUX : `the emulator stopped: ${msg.message}`);
          break;
      }
    };
    worker.onerror = (e) => {
      if (generation !== this._generation) return;
      e?.preventDefault?.();
      // No message: its script did not load.
      this._fail(generation, `the VM worker failed: ${e?.message || 'load failed'}`);
    };

    const bootTimeout = (this.options.bootTimeoutSeconds ?? DEFAULT_BOOT_TIMEOUT) * 1000;
    clearTimeout(this._bootTimer);
    this._bootTimer = setTimeout(() => {
      if (generation === this._generation && this.status !== 'ready' && this.status !== 'busy') {
        this._fail(generation, 'Linux did not finish booting in time');
      }
    }, bootTimeout);

    worker.postMessage({
      type: 'start',
      base: this.base,
      moduleUrl: this.options.moduleUrl ? String(this.options.moduleUrl) : undefined,
      memoryMB: this.options.memoryMB ?? 192,
    });
  }

  /**
   * The service worker refused a guest file because the site was deployed
   * again with a different Linux (src/vm/worker.js, LINUX_VERSION). Start a
   * fresh worker, which comes from the new build, and keep the boot
   * promise callers already hold. If this page is the newer side, that has
   * to wait until the new service worker is there too, however long the old
   * one is busy: it is asked again every 30 seconds (in Firefox its
   * successor may be waiting for just that). A job in flight is lost and
   * run again by runJob. Returns false (give up) if this already happened a
   * moment ago and there was no newer service worker to wait for then.
   */
  _restartForUpdate() {
    const t = now();
    if (this._lastUpdateRestart !== undefined && t - this._lastUpdateRestart < UPDATE_RESTART_INTERVAL) return false;
    this._lastUpdateRestart = t;
    const serviceWorker = this.options.serviceWorker ?? globalThis.navigator?.serviceWorker;
    this._takeover = newestInControl(serviceWorker, TAKEOVER_TIMEOUT).then((already) => {
      this._takeover = null;
      if (!already) this._lastUpdateRestart = undefined; // the next refusal is no reason to give up
    });
    this._restart('the site was updated: restarting Linux');
    return true;
  }

  /** Reboot; a boot still pending settles with the new machine. */
  _restart(reason) {
    const resolve = this._bootResolve;
    const reject = this._bootReject;
    this._bootResolve = this._bootReject = null; // so _teardown does not reject them
    this._teardown(reason, { lost: true });
    const booted = this.boot();
    if (resolve) booted.then(resolve, reject);
    return booted;
  }

  /**
   * Run a job: the files are packed into job-<id>.tar, imported into the
   * guest's /tmp, and the agent runs their run.sh as the student user.
   * Jobs run one at a time; calls queue.
   *
   * @param {{files: Object<string, Uint8Array|string>, timeoutSeconds?: number}} job
   * @returns {Promise<{status: number, output: string, timedOut: boolean,
   *                    crashed: boolean, truncated: boolean,
   *                    filesMissing: boolean, durationMs: number}>}
   *   status is run.sh's exit status (137: killed by the time limit,
   *   254: the archive could not be unpacked); crashed jobs (the guest
   *   stopped answering and was rebooted, or the emulator failed) have
   *   status -1 and whatever output arrived. filesMissing: a file of
   *   Linux did not download while the job ran. Rejects only if the
   *   machine cannot boot at all.
   *
   *   After a result that can mean the guest itself is broken (see
   *   suspect()), a tiny probe job checks it; if the probe fails, the
   *   machine is rebooted and the job, unless it hit its time limit, runs
   *   once more on the fresh machine.
   */
  runJob({ files, timeoutSeconds = 10 }) {
    const run = this._queue.then(() => this._runJob(files, timeoutSeconds));
    this._queue = run.catch(() => {});
    return run;
  }

  /** Throw the machine away and boot a fresh one. */
  reboot() {
    this._teardown('the VM was rebooted');
    return this.boot();
  }

  /** Stop the machine for good (frees the worker and its memory). */
  terminate() {
    this._teardown('the VM was stopped');
    this._setStatus('idle');
  }

  /** Raw console output, for an optional terminal view. Returns an unsubscribe function. */
  terminal(onData) {
    this._terminalListeners.add(onData);
    return () => this._terminalListeners.delete(onData);
  }

  /**
   * End the terminal's shell session, if any, and start a new one in
   * /home/learner/<dir> (boots the machine if needed). Resolves when the
   * shell runs; rejects if the machine reboots or stops first, or the
   * guest does not answer (shellTimeoutSeconds; that includes a shell that
   * could not start). Until then the old session's output and its end
   * (CLTEXIT) are dropped, and shellInput is kept for the new shell.
   */
  async openShell(dir, { cols, rows } = {}) {
    await this._ensureBooted();
    const id = `t${this._nextShellId++}`;
    const opened = new Promise((resolve, reject) => {
      const open = { resolve, reject };
      this._shellOpens.set(id, open);
      const limit = (this.options.shellTimeoutSeconds ?? SHELL_TIMEOUT) * 1000;
      let extra = 0;
      const arm = (ms) => {
        open.timer = setTimeout(() => {
          if (this._shellOpens.get(id) !== open) return;
          // clmux runs TOPEN after the job or PUT in flight, which have
          // time limits of their own; downloads do not count either.
          if (this._job || this._put) {
            arm(limit);
            return;
          }
          if (this._downloading && extra < DOWNLOAD_GRACE * 1000) {
            extra += 10000;
            arm(10000);
            return;
          }
          this._shellOpens.delete(id);
          if (!this._shellOpens.size) this._heldInput = [];
          reject(Object.assign(new Error('the shell did not start'), { timedOut: true }));
        }, ms);
      };
      arm(limit);
    });
    if (cols > 0 && rows > 0) this.resizeShell(cols, rows);
    this._send(`TOPEN ${id} ${dir}\n`);
    return opened;
  }

  /** Bytes for the shell's terminal (keys typed, pasted text). */
  shellInput(data) {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    if (this._shellOpens.size) {
      // For the shell being opened, not the session it replaces.
      const held = this._heldInput.reduce((n, b) => n + b.length, 0);
      if (held + bytes.length <= MAX_HELD_INPUT) this._heldInput.push(bytes);
      return;
    }
    this._sendInput([bytes]);
  }

  _sendInput(chunks) {
    for (const bytes of chunks) {
      for (let i = 0; i < bytes.length; i += TIN_CHUNK) {
        this._send(`TIN ${toBase64(bytes.subarray(i, i + TIN_CHUNK))}\n`);
      }
    }
  }

  /** The terminal's size; clmux keeps it for later shells too. */
  resizeShell(cols, rows) {
    this._send(`TSIZE ${cols} ${rows}\n`);
  }

  /**
   * Report changes of /home/learner/<dir>/<name> (onFileChanged); one
   * watch at a time. Resolves when clmux runs the WATCH, so its first
   * report may come: at once, or when the job or PUT in flight ends (clmux
   * runs commands after it; jobs and PUTs queued here go out later).
   */
  watchFile(dir, name) {
    this._send(`WATCH ${dir} ${name}\n`);
    if (!this._job && !this._put) return Promise.resolve();
    return new Promise((resolve) => this._afterInFlight.push(resolve));
  }

  /**
   * Write files into /home/learner/<dir> (created if needed), as the
   * learner. Queued with jobs, so it never runs during one. Resolves with
   * clmux's status: 0 written, 254 bad name or archive, else tar's status;
   * -1 if the guest did not answer or the machine went away.
   *
   * onEnd(status), if given, is called with the same status as soon as the
   * PUT ends, before any later frame of the console is handled (a CLFILE
   * after the CLPUT, say); the promise resolves later. It is not called if
   * the promise rejects (Linux could not start).
   *
   * @param {string} dir
   * @param {Object<string, Uint8Array|string>} files
   * @param {{onEnd?: (status: number) => void}} [options]
   * @returns {Promise<number>}
   */
  putFiles(dir, files, { onEnd } = {}) {
    const put = this._queue.then(() => this._putFiles(dir, files, onEnd));
    this._queue = put.catch(() => {});
    return put;
  }

  /** Ask the agent for a sign of life. Resolves true, or false after timeoutMs. */
  ping(timeoutMs = 5000) {
    if (this.status !== 'ready' && this.status !== 'busy') return Promise.resolve(false);
    const id = `p${this._nextPingId++}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this._pings.delete(id);
        resolve(false);
      }, timeoutMs);
      this._pings.set(id, (v) => {
        clearTimeout(timer);
        resolve(v);
      });
      this._send(`PING ${id}\n`);
    });
  }

  // ------------------------------------------------------------ internals

  /** Send a command line to clmux. */
  _send(text) {
    this._worker?.postMessage({ type: 'input', data: text });
  }

  /** Boot (or reboot after a crash) unless the machine is up or booting. */
  async _ensureBooted() {
    if (this.status === 'crashed' || this.status === 'idle' || !this._bootPromise) {
      if (this.status === 'crashed') this._teardown('restarting after a crash');
      await this.boot();
    } else {
      await this._bootPromise;
    }
  }

  async _putFiles(dir, files, onEnd) {
    await this._ensureBooted();
    const id = String(this._nextPutId++);
    const tar = createTar(files);
    return new Promise((resolve) => {
      const put = { id, resolve, onEnd };
      this._put = put;
      const limit = (this.options.putTimeoutSeconds ?? PUT_TIMEOUT) * 1000;
      let extra = 0;
      const arm = (ms) => {
        put.timer = setTimeout(() => {
          if (this._put !== put) return;
          if (this._downloading && extra < DOWNLOAD_GRACE * 1000) {
            extra += 10000;
            arm(10000);
            return;
          }
          // A guest this stuck also holds the next job, whose watchdog
          // reboots it.
          this._finishPut(-1);
        }, ms);
      };
      arm(limit);
      this._worker.postMessage({ type: 'import', name: `put-${id}.tar`, data: tar }, [tar.buffer]);
      this._send(`PUT ${id} ${dir}\n`);
    });
  }

  _finishPut(status) {
    const put = this._put;
    if (!put) return;
    clearTimeout(put.timer);
    this._put = null;
    try {
      put.onEnd?.(status);
    } catch (err) {
      console.error(err);
    }
    put.resolve(status);
    this._inFlightEnded();
  }

  _inFlightEnded() {
    for (const resolve of this._afterInFlight.splice(0)) resolve();
  }

  _rejectShellOpens(reason) {
    for (const { reject, timer } of this._shellOpens.values()) {
      clearTimeout(timer);
      reject(new Error(reason));
    }
    this._shellOpens.clear();
    this._heldInput = [];
  }

  _createWorker() {
    const opts = { type: this.options.workerType ?? 'module', name: 'linux-vm' };
    if (this.options.createWorker) return this.options.createWorker(this.workerUrl, opts);
    return new Worker(this.workerUrl, opts);
  }

  async _runJob(files, timeoutSeconds) {
    let { result, lost } = await this._exec(files, timeoutSeconds);
    if (lost) {
      // Lost to a restart onto a new Linux build (_restartForUpdate).
      ({ result } = await this._exec(files, timeoutSeconds));
    } else if (!result.crashed && suspect(result)) {
      const probe = await this._probe();
      if (!probe.healthy) {
        // (A probe that crashed was already rebooted by the watchdog.)
        if (!probe.crashed) this._restart('the guest could not run jobs any more');
        this.lastError = 'the guest could not run jobs any more';
        // A timeout is a real result; anything else may be the broken guest's.
        if (result.status !== 137) ({ result } = await this._exec(files, timeoutSeconds));
      }
    }
    if (this.status === 'busy') this._setStatus('ready');
    return result;
  }

  /**
   * Can the guest still run a job? A wedged guest (its /tmp full, so jobs
   * cannot be imported; or processes the agent could not kill holding
   * every process slot of the student user) answers every job with the
   * same failure until it is rebooted. The probe needs a fork, like any
   * real job.
   */
  async _probe() {
    const { result } = await this._exec({ 'run.sh': PROBE_SCRIPT }, PROBE_TIMEOUT);
    return {
      healthy: !result.crashed && result.status === 0 && result.output.includes(PROBE_OK),
      crashed: result.crashed,
    };
  }

  /** One job on the machine as it is (boots it if needed). */
  async _exec(files, timeoutSeconds) {
    await this._ensureBooted();
    const generation = this._generation;
    const id = this._nextJobId++;
    const tar = createTar(files);
    const started = now();
    this._setStatus('busy');

    return new Promise((resolve) => {
      const job = {
        id: String(id), generation, resolve, started, output: '', unread: new Set(),
        shellWaits: this._downloading, // the file on its way is for a program in the terminal
      };
      this._job = job;

      const grace = this.options.watchdogGraceSeconds ?? WATCHDOG_GRACE;
      const limit = (timeoutSeconds + grace) * 1000;
      let extra = 0;
      const arm = (ms) => {
        job.timer = setTimeout(() => {
          if (this._job !== job) return;
          // Downloads in flight (a slow network on the first compile) do
          // not count against the guest.
          if (this._downloading && extra < DOWNLOAD_GRACE * 1000) {
            extra += 10000;
            arm(10000);
            return;
          }
          this._finishJob(job, { status: -1, crashed: true });
          this.lastError = 'the guest stopped answering';
          this._setStatus('crashed');
          this._teardown(this.lastError);
          this.boot();
        }, ms);
      };
      arm(limit);

      this._worker.postMessage({ type: 'import', name: `job-${id}.tar`, data: tar }, [tar.buffer]);
      this._send(`RUN ${id} ${Math.max(1, Math.ceil(timeoutSeconds))}\n`);
    });
  }

  _finishJob(job, { status, output, crashed = false, truncated = false, lost = false }) {
    if (this._job !== job) return;
    clearTimeout(job.timer);
    this._job = null;
    this._inFlightEnded();
    if (output === undefined) {
      // Crashed: keep what the job printed before the guest went silent.
      output = job.generation === this._generation && this._parser?.jobId === job.id
        ? this._parser.jobOutput.join('') : '';
      truncated = Boolean(this._parser?.truncated);
    }
    job.resolve({
      result: {
        status,
        output,
        timedOut: status === 137,
        crashed,
        truncated,
        filesMissing: job.unread.size > 0,
        durationMs: Math.round(now() - job.started),
      },
      lost,
    });
  }

  _onReady(generation, version) {
    if (generation !== this._generation) return;
    if (version !== PROTOCOL_VERSION) {
      // A Linux of another build of the site (a service worker that still
      // serves the previous one, say): it does not speak this page's
      // protocol. Restart it like a site update (the new worker comes from
      // the current build), and ask for a reload if that happened just now.
      if (!this._restartForUpdate()) this._fail(generation, STALE_LINUX);
      return;
    }
    if (this._job) {
      // clmux restarted under a running job: the job is lost.
      this._finishJob(this._job, { status: -1, crashed: true });
    }
    this._finishPut(-1);
    const rebooted = generation > 1 && this._readyGeneration !== generation;
    if (this._readyGeneration === generation && (this._shellRunning || this._shellOpens.size)) {
      // clmux itself restarted: its shell session is gone.
      this._shellRunning = false;
      this._rejectShellOpens('the shell was lost');
      this.onShellExit?.();
    }
    this._readyGeneration = generation;
    if (this.status === 'loading' || this.status === 'booting') {
      clearTimeout(this._bootTimer);
      this.bootTimeMs = Math.round(now() - this._startedAt);
      this._phase = 'ready';
      this._progress();
    }
    this._setStatus('ready');
    this._bootResolve?.();
    this._bootResolve = this._bootReject = null;
    if (rebooted) this.onRebooted?.();
  }

  _onJobEnd(generation, id, status, output, truncated) {
    const job = this._job;
    if (generation !== this._generation || !job || job.id !== id) return;
    this._finishJob(job, { status: Number.isFinite(status) ? status : -1, output, truncated });
  }

  _fail(generation, message) {
    if (generation !== this._generation) return;
    this.lastError = message;
    clearTimeout(this._bootTimer);
    if (this._job) this._finishJob(this._job, { status: -1, crashed: true });
    this._finishPut(-1);
    this._shellRunning = false;
    this._rejectShellOpens(message);
    this._setStatus('crashed');
    if (this._bootReject) {
      this._bootReject(new Error(message));
      this._bootResolve = this._bootReject = null;
    }
    // The next boot() or runJob() starts a fresh machine.
    this._worker?.terminate();
    this._worker = null;
    this._bootPromise = null;
    this._setDownloading(false);
  }

  /** lost: a job in flight is to be run again (see _runJob). */
  _teardown(reason, { lost = false } = {}) {
    this._generation++;
    clearTimeout(this._bootTimer);
    if (this._job) this._finishJob(this._job, { status: -1, crashed: true, lost });
    if (this._bootReject) {
      this._bootReject(new Error(reason));
      this._bootResolve = this._bootReject = null;
    }
    for (const resolve of this._pings.values()) resolve(false);
    this._pings.clear();
    this._finishPut(-1);
    this._shellRunning = false;
    this._rejectShellOpens(reason);
    this._worker?.terminate();
    this._worker = null;
    this._bootPromise = null;
    this._setDownloading(false);
  }

  _setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.onStatus?.(status);
  }

  _setDownloading(active) {
    if (this._downloading === active) return;
    this._downloading = active;
    if (!active && this._job) this._job.shellWaits = false; // the next one is the job's
    this.onDownloading?.(active);
  }

  _progress() {
    this.onProgress?.({ loadedBytes: this._loadedBytes, phase: this._phase });
  }
}

/**
 * After a deploy, a page of the new build may still be answered by the old
 * service worker, which goes only when it has nothing left to do (it fills
 * its cache for ten seconds and more). Resolves with true if the newest one
 * is in control already, else with false, once it is or after ms. A page has
 * none after a forced reload, though its workers do; the new one takes such a
 * page too.
 */
async function newestInControl(serviceWorker, ms) {
  if (!serviceWorker) return true;
  let timer;
  const timeUp = new Promise((resolve) => {
    timer = setTimeout(resolve, ms, false);
  });
  const takenOver = (async () => {
    const reg = await serviceWorker.getRegistration();
    await reg?.update().catch(() => {}); // no network
    const newest = reg?.installing ?? reg?.waiting ?? reg?.active;
    const { controller } = serviceWorker;
    if (!newest || newest === controller || (!controller && newest.state === 'activated')) return true;
    await new Promise((resolve) => {
      serviceWorker.addEventListener('controllerchange', resolve, { once: true });
    });
    return false;
  })().catch(() => true);
  const already = await Promise.race([takenOver, timeUp]);
  clearTimeout(timer);
  return already;
}

function now() {
  return globalThis.performance?.now() ?? Date.now();
}

/** Bytes to base64 (btoa takes a string of byte-sized characters). */
function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x2000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  }
  return btoa(bin);
}
