// The page side of the Linux VM. TinyEMU runs in a dedicated Web Worker
// (src/vm/worker.js, bundled to dist/vm-worker.js) so the page never
// freezes. See docs/ARCHITECTURE.md, "In the browser".
//
//   const vm = new LinuxVM({ base: '/linux/' });
//   vm.onStatus = (s) => {};    // 'idle' | 'loading' | 'booting' | 'ready' | 'busy' | 'crashed'
//   vm.onProgress = (p) => {};  // {loadedBytes, phase}
//   await vm.boot();
//   const out = await vm.runJob({ files: { 'run.sh': '...' }, timeoutSeconds: 10 });
//   // out = { status, output, timedOut, crashed, truncated, durationMs }

import { ConsoleParser } from './protocol.js';
import { createTar } from './tar.js';

const DEFAULT_BOOT_TIMEOUT = 300; // seconds, including downloads
const WATCHDOG_GRACE = 20;        // seconds beyond the job's own time limit
const DOWNLOAD_GRACE = 120;       // extra seconds while the guest waits on downloads
const UPDATE_RESTART_INTERVAL = 60000; // ms: at most one restart per site update

// The health probe (_probe): /bin/true needs a fork, echo is a builtin.
const PROBE_OK = 'codeladder-probe-ok';
const PROBE_SCRIPT = `/bin/true && echo ${PROBE_OK}\n`;
const PROBE_TIMEOUT = 5; // seconds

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
   */
  constructor(options = {}) {
    this.options = options;
    const origin = globalThis.location?.href ?? 'http://localhost/';
    this.base = new URL(options.base ?? '/linux/', origin).href;
    if (!this.base.endsWith('/')) this.base += '/';
    this.workerUrl = options.workerUrl ?? new URL('../vm-worker.js', this.base).href;

    this.onStatus = null;
    this.onProgress = null;
    this.status = 'idle';

    this._worker = null;
    this._bootPromise = null;
    this._queue = Promise.resolve();
    this._terminalListeners = new Set();
    this._nextJobId = 1;
    this._nextPingId = 1;
    this._job = null;         // the job in flight
    this._pings = new Map();  // ping id -> resolve
    this._downloading = false;
    this._generation = 0;     // bumped by every reboot
    this._loadedBytes = 0;
    this._phase = 'loading';
    this.log = [];            // recent console text outside of jobs (boot log)
  }

  /** Boot the machine. Resolves when the guest agent says CLREADY. */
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
    this._startWorker(++this._generation);
    return this._bootPromise;
  }

  _startWorker(generation) {
    const parser = new ConsoleParser({
      onReady: () => this._onReady(generation),
      onPong: (id) => {
        const resolve = this._pings.get(id);
        if (resolve) {
          this._pings.delete(id);
          resolve(true);
        }
      },
      onEnd: (id, status, output, truncated) =>
        this._onJobEnd(generation, id, status, output, truncated),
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
          this._progress();
          break;
        case 'phase':
          this._phase = msg.phase;
          if (msg.phase === 'booting' && this.status === 'loading') this._setStatus('booting');
          this._progress();
          break;
        case 'downloading':
          this._downloading = msg.active;
          break;
        case 'log':
          this.log.push(msg.text + '\n');
          break;
        case 'fatal':
          if (msg.stale && this._restartForUpdate()) break;
          this._fail(generation, msg.stale
            ? 'the site was updated while Linux was running: reload the page'
            : `the emulator stopped: ${msg.message}`);
          break;
      }
    };
    worker.onerror = (e) => {
      if (generation !== this._generation) return;
      e?.preventDefault?.();
      this._fail(generation, `the VM worker failed: ${e?.message ?? e}`);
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
   * promise callers already hold. A job in flight is lost and run again by
   * runJob. Returns false (give up) if this already happened a moment ago.
   */
  _restartForUpdate() {
    const t = now();
    if (this._lastUpdateRestart !== undefined && t - this._lastUpdateRestart < UPDATE_RESTART_INTERVAL) return false;
    this._lastUpdateRestart = t;
    this._restart('the site was updated: restarting Linux');
    return true;
  }

  /** Reboot now; a boot still pending settles with the new machine. */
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
   *                    crashed: boolean, truncated: boolean, durationMs: number}>}
   *   status is run.sh's exit status (137: killed by the time limit,
   *   254: the archive could not be unpacked); crashed jobs (the guest
   *   stopped answering and was rebooted, or the emulator failed) have
   *   status -1 and whatever output arrived. Rejects only if the machine
   *   cannot boot at all.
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

  /** Type into the console (raw; the agent reads commands from it). */
  sendInput(text) {
    this._worker?.postMessage({ type: 'input', data: text });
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
      this.sendInput(`PING ${id}\n`);
    });
  }

  // ------------------------------------------------------------ internals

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
    if (this.status === 'crashed' || this.status === 'idle' || !this._bootPromise) {
      if (this.status === 'crashed') this._teardown('restarting after a crash');
      await this.boot();
    } else {
      await this._bootPromise;
    }
    const generation = this._generation;
    const id = this._nextJobId++;
    const tar = createTar(files);
    const started = now();
    this._setStatus('busy');

    return new Promise((resolve) => {
      const job = { id: String(id), generation, resolve, started, output: '' };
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
      this.sendInput(`RUN ${id} ${Math.max(1, Math.ceil(timeoutSeconds))}\n`);
    });
  }

  _finishJob(job, { status, output, crashed = false, truncated = false, lost = false }) {
    if (this._job !== job) return;
    clearTimeout(job.timer);
    this._job = null;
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
        durationMs: Math.round(now() - job.started),
      },
      lost,
    });
  }

  _onReady(generation) {
    if (generation !== this._generation) return;
    if (this._job) {
      // The agent restarted under a running job: the job is lost.
      this._finishJob(this._job, { status: -1, crashed: true });
    }
    if (this.status === 'loading' || this.status === 'booting') {
      clearTimeout(this._bootTimer);
      this.bootTimeMs = Math.round(now() - this._startedAt);
      this._phase = 'ready';
      this._progress();
    }
    this._setStatus('ready');
    this._bootResolve?.();
    this._bootResolve = this._bootReject = null;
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
    this._setStatus('crashed');
    if (this._bootReject) {
      this._bootReject(new Error(message));
      this._bootResolve = this._bootReject = null;
    }
    // The next boot() or runJob() starts a fresh machine.
    this._worker?.terminate();
    this._worker = null;
    this._bootPromise = null;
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
    this._worker?.terminate();
    this._worker = null;
    this._bootPromise = null;
    this._downloading = false;
  }

  _setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.onStatus?.(status);
  }

  _progress() {
    this.onProgress?.({ loadedBytes: this._loadedBytes, phase: this._phase });
  }
}

function now() {
  return globalThis.performance?.now() ?? Date.now();
}
