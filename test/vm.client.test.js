import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LinuxVM } from '../src/vm/client.js';

const RS = '\x1e';
// What clmux prints when it starts.
const READY = `${RS}CLVERSION 2\n${RS}CLREADY\n`;
const enc = new TextEncoder();

// A stand-in for src/vm/worker.js plus the guest agent.
class FakeWorker {
  constructor(script) {
    this.script = script;   // (worker, line) => void, for RUN lines
    this.onmessage = null;
    this.onerror = null;
    this.imports = [];
    this.terminated = false;
    this.inputs = '';
    this.lines = [];        // every command line the page sent
    this.guest = null;      // (worker, line) => true if it handled the line
    FakeWorker.instances.push(this);
  }
  emit(msg) {
    setTimeout(() => {
      if (!this.terminated) this.onmessage?.({ data: msg });
    }, 1);
  }
  out(text) {
    // Split the text to exercise the parser's chunk handling.
    const bytes = enc.encode(text.replace(/\n/g, '\r\n'));
    const mid = bytes.length >> 1;
    this.emit({ type: 'output', data: bytes.slice(0, mid) });
    this.emit({ type: 'output', data: bytes.slice(mid) });
  }
  postMessage(msg) {
    if (this.terminated) return;
    if (msg.type === 'start') {
      this.started = msg;
      this.emit({ type: 'phase', phase: 'loading' });
      this.emit({ type: 'progress', loadedBytes: 1000 });
      this.emit({ type: 'phase', phase: 'booting' });
      this.out(`Linux booting\n${READY}`);
    } else if (msg.type === 'import') {
      this.imports.push(msg);
    } else if (msg.type === 'input') {
      this.inputs += msg.data;
      let nl;
      while ((nl = this.inputs.indexOf('\n')) >= 0) {
        const line = this.inputs.slice(0, nl);
        this.inputs = this.inputs.slice(nl + 1);
        this.lines.push(line);
        const [cmd, id, arg] = line.split(' ');
        if (this.guest?.(this, line)) continue;
        if (cmd === 'PING') this.out(`${RS}CLPONG ${id}\n`);
        else if (cmd === 'RUN') this.script(this, line);
        else if (cmd === 'TOPEN') this.out(`${RS}CLTOPEN ${id}\n`);
        else if (cmd === 'PUT') this.out(`${RS}CLPUT ${id} ${arg === 'bad' ? 254 : 0}\n`);
      }
    }
  }
  terminate() {
    this.terminated = true;
  }
  /** Is the job just imported the client's health probe? */
  get probing() {
    const data = this.imports.at(-1)?.data;
    return Boolean(data) && new TextDecoder('latin1').decode(data).includes('codeladder-probe-ok');
  }
}
FakeWorker.instances = [];

// The agent's answer to the health probe on a healthy guest.
const probeOk = (w, id) => w.out(`${RS}CLBEGIN ${id}\ncodeladder-probe-ok\n\n${RS}CLEND ${id} 0\n`);

function makeVM(script, options = {}) {
  FakeWorker.instances = [];
  const vm = new LinuxVM({
    base: 'http://example.test/linux/',
    createWorker: () => new FakeWorker(script),
    ...options,
  });
  vm.statuses = [];
  vm.onStatus = (s) => vm.statuses.push(s);
  return vm;
}

const echoJob = (w, line) => {
  const [, id] = line.split(' ');
  w.out(`${RS}CLBEGIN ${id}\nhello from ${id}\n\n${RS}CLEND ${id} 0\n`);
};

test('boot resolves at CLREADY and reports status and progress', async () => {
  const vm = makeVM(echoJob);
  const progress = [];
  vm.onProgress = (p) => progress.push(p);
  await vm.boot();
  assert.deepEqual(vm.statuses, ['loading', 'booting', 'ready']);
  assert.equal(vm.status, 'ready');
  assert.ok(progress.some((p) => p.loadedBytes === 1000));
  assert.equal(progress.at(-1).phase, 'ready');
  assert.equal(FakeWorker.instances[0].started.base, 'http://example.test/linux/');
  assert.equal(vm.workerUrl, 'http://example.test/vm-worker.js');
  assert.match(vm.log.join(''), /Linux booting/);
  vm.terminate();
});

test('runJob imports a tar, sends RUN and returns the framed output', async () => {
  const vm = makeVM(echoJob);
  const out = await vm.runJob({ files: { 'run.sh': 'echo hi\n' }, timeoutSeconds: 5 });
  assert.equal(out.status, 0);
  assert.equal(out.output, 'hello from 1\n');
  assert.equal(out.timedOut, false);
  assert.equal(out.crashed, false);
  assert.ok(out.durationMs >= 0);
  const w = FakeWorker.instances[0];
  assert.equal(w.imports[0].name, 'job-1.tar');
  assert.ok(w.imports[0].data instanceof Uint8Array);
  assert.equal(w.imports[0].data.length % 512, 0);
  assert.equal(vm.status, 'ready');
  vm.terminate();
});

test('a job says when a file it asked for did not download', async () => {
  const url = (n) => `http://example.test/linux/rootfs/files/${n}`;
  const downloads = [
    [{ type: 'unread', url: url(1) }, { type: 'progress', loadedBytes: 2000, url: url(1) }], // the second try
    [{ type: 'unread', url: url(2) }, { type: 'progress', loadedBytes: 3000, url: url(3) }],
    [],
  ];
  const vm = makeVM((w, line) => {
    for (const msg of downloads.shift()) w.emit(msg);
    echoJob(w, line);
  });
  let told = 0;
  vm.onUnread = () => { told += 1; };
  const missing = [];
  for (let i = 0; i < 3; i++) missing.push((await vm.runJob({ files: { a: 'x' } })).filesMissing);
  assert.deepEqual(missing, [false, true, false]);
  assert.equal(told, 0, "the job's result says it");
  vm.terminate();
});

test('a file that the terminal waited for when a job started is told of, but none of the job', async () => {
  const unread = (n) => ({ type: 'unread', url: `http://example.test/linux/rootfs/files/${n}` });
  const downloading = (active) => ({ type: 'downloading', active });
  const vm = makeVM((w, line) => {
    for (const msg of [unread(1), downloading(false), downloading(true), unread(2)]) w.emit(msg);
    echoJob(w, line);
  });
  let told = 0;
  vm.onUnread = () => { told += 1; };
  await vm.boot();
  const waits = new Promise((ok) => { vm.onDownloading = ok; });
  FakeWorker.instances[0].emit(downloading(true));
  await waits;
  await vm.runJob({ files: { a: 'x' } });
  assert.equal(told, 1);
  vm.terminate();
});

test('jobs queue and run one at a time, in order', async () => {
  const order = [];
  const vm = makeVM((w, line) => {
    const id = line.split(' ')[1];
    order.push(`start ${id}`);
    setTimeout(() => {
      order.push(`end ${id}`);
      w.out(`${RS}CLBEGIN ${id}\njob ${id}\n\n${RS}CLEND ${id} ${id}\n`);
    }, 20);
  });
  const results = await Promise.all([1, 2, 3].map(() => vm.runJob({ files: { a: 'x' } })));
  assert.deepEqual(results.map((r) => r.status), [1, 2, 3]);
  assert.deepEqual(results.map((r) => r.output), ['job 1\n', 'job 2\n', 'job 3\n']);
  assert.deepEqual(order, ['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
  vm.terminate();
});

test('status 137 is a timeout; a healthy probe afterwards keeps the machine', async () => {
  let probes = 0;
  const vm = makeVM((w, line) => {
    const id = line.split(' ')[1];
    if (w.probing) {
      probes++;
      probeOk(w, id);
    } else {
      w.out(`${RS}CLBEGIN ${id}\nstarted\nKilled\n\n${RS}CLEND ${id} 137\n`);
    }
  });
  const out = await vm.runJob({ files: { a: 'x' }, timeoutSeconds: 1 });
  assert.equal(out.timedOut, true);
  assert.equal(out.status, 137);
  assert.equal(out.output, 'started\nKilled\n');
  assert.equal(probes, 1);
  assert.equal(FakeWorker.instances.length, 1);
  assert.equal(vm.status, 'ready');
  // The status stays busy from the job through the probe.
  assert.deepEqual(vm.statuses, ['loading', 'booting', 'ready', 'busy', 'ready']);
  vm.terminate();
});

test('an ordinary result is not probed', async () => {
  let probes = 0;
  const vm = makeVM((w, line) => {
    if (w.probing) probes++;
    const id = line.split(' ')[1];
    w.out(`${RS}CLBEGIN ${id}\nnot found\n\n${RS}CLEND ${id} 1\n`);
  });
  const out = await vm.runJob({ files: { a: 'x' } });
  assert.equal(out.status, 1);
  assert.equal(probes, 0);
  vm.terminate();
});

test('after a timeout that left the guest unable to fork, the machine is rebooted', async () => {
  const vm = makeVM((w, line) => {
    const id = line.split(' ')[1];
    if (FakeWorker.instances.length > 1) {
      // The fresh machine.
      if (w.probing) probeOk(w, id);
      else echoJob(w, line);
    } else if (w.probing) {
      w.out(`${RS}CLBEGIN ${id}\n./run.sh: line 1: can't fork: Resource temporarily unavailable\n\n${RS}CLEND ${id} 2\n`);
    } else {
      w.out(`${RS}CLBEGIN ${id}\nforking\n\n${RS}CLEND ${id} 137\n`);
    }
  });
  const out = await vm.runJob({ files: { a: 'x' }, timeoutSeconds: 1 });
  // The timeout is the job's real result: it is not run again.
  assert.equal(out.status, 137);
  assert.equal(out.output, 'forking\n');
  assert.equal(FakeWorker.instances.length, 2);
  assert.ok(FakeWorker.instances[0].terminated);
  assert.match(vm.lastError, /could not run jobs/);
  const next = await vm.runJob({ files: { a: 'x' } });
  assert.equal(next.status, 0);
  assert.equal(next.output, `hello from ${FakeWorker.instances[1].imports.at(-1).name.match(/\d+/)[0]}\n`);
  assert.equal(vm.status, 'ready');
  vm.terminate();
});

test('a guest that cannot unpack jobs (254) is rebooted and the job runs again', async () => {
  const vm = makeVM((w, line) => {
    const id = line.split(' ')[1];
    if (FakeWorker.instances.length === 1) {
      // /tmp is full: every job, the probe too, fails to unpack.
      w.out(`${RS}CLBEGIN ${id}\n${RS}CLEND ${id} 254\n`);
    } else {
      echoJob(w, line);
    }
  });
  const statuses = [];
  const out = await vm.runJob({ files: { a: 'x' } });
  statuses.push(...vm.statuses);
  assert.equal(out.status, 0);
  assert.equal(out.crashed, false);
  assert.match(out.output, /^hello from \d+\n$/);
  assert.equal(FakeWorker.instances.length, 2);
  assert.equal(FakeWorker.instances[1].imports.length, 1, 'only the job ran again, without a probe');
  assert.deepEqual(statuses, ['loading', 'booting', 'ready', 'busy', 'loading', 'booting', 'ready', 'busy', 'ready']);
  vm.terminate();
});

test('a job whose own status is 254 on a healthy guest is reported as is', async () => {
  const vm = makeVM((w, line) => {
    const id = line.split(' ')[1];
    if (w.probing) probeOk(w, id);
    else w.out(`${RS}CLBEGIN ${id}\nexit 254\n\n${RS}CLEND ${id} 254\n`);
  });
  const out = await vm.runJob({ files: { a: 'x' } });
  assert.equal(out.status, 254);
  assert.equal(FakeWorker.instances.length, 1);
  vm.terminate();
});

test('a site update under a running job restarts Linux and runs the job again', async () => {
  const vm = makeVM((w, line) => {
    if (FakeWorker.instances.length === 1) {
      // The service worker refused a guest file of the old build.
      w.emit({ type: 'fatal', message: 'the site was updated while Linux was running', stale: true });
    } else {
      echoJob(w, line);
    }
  });
  const out = await vm.runJob({ files: { a: 'x' } });
  assert.equal(out.status, 0);
  assert.equal(out.crashed, false);
  assert.equal(FakeWorker.instances.length, 2);
  assert.ok(FakeWorker.instances[0].terminated);
  assert.equal(vm.status, 'ready');
  vm.terminate();
});

test('a site update during boot restarts Linux; the first boot promise resolves', async () => {
  let starts = 0;
  const vm = new LinuxVM({
    base: 'http://example.test/linux/',
    createWorker: () => {
      const w = new FakeWorker(echoJob);
      if (++starts === 1) {
        w.postMessage = function (msg) {
          if (msg.type === 'start') this.emit({ type: 'fatal', message: 'updated', stale: true });
        };
      }
      return w;
    },
  });
  await vm.boot();
  assert.equal(starts, 2);
  assert.equal(vm.status, 'ready');
  vm.terminate();
});

/** A page of the new build whose files the old service worker still refuses. */
function underOldServiceWorker(controller = 'old') {
  const workers = { old: { state: 'activated' }, new: { state: 'installing' } };
  const reg = { installing: null, waiting: null, active: workers.old, update: async () => { reg.installing = workers.new; } };
  const container = Object.assign(new EventTarget(), {
    controller: controller && workers[controller], getRegistration: async () => reg,
  });
  const scene = { starts: 0 };
  scene.vm = new LinuxVM({
    base: 'http://example.test/linux/',
    serviceWorker: container,
    createWorker: () => {
      scene.starts++;
      const w = new FakeWorker(echoJob);
      if (reg.active === workers.old) {
        w.postMessage = function (msg) {
          if (msg.type === 'start') this.emit({ type: 'fatal', message: 'refused', stale: true });
        };
      }
      return w;
    },
  });
  scene.newOneTakesOver = () => {
    workers.new.state = 'activated';
    Object.assign(reg, { installing: null, active: workers.new });
    container.controller = workers.new;
    container.dispatchEvent(new Event('controllerchange'));
  };
  return scene;
}
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

for (const [how, controller] of [['', 'old'], [', also after a forced reload', null]]) {
  test(`a new page that the old service worker still answers waits for the new one${how}`, async () => {
    const scene = underOldServiceWorker(controller);
    const booted = scene.vm.boot();
    await wait(30);
    assert.equal(scene.starts, 1, 'no second try while the old one answers');
    assert.equal(scene.vm.status, 'loading');
    scene.newOneTakesOver();
    await booted;
    assert.equal(scene.starts, 2);
    assert.equal(scene.vm.status, 'ready');
    scene.vm.terminate();
  });
}

test('the old service worker is asked again every 30 seconds, for as long as it stays', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const after = (ms) => {
    t.mock.timers.tick(ms);
    return new Promise((ok) => setImmediate(ok));
  };
  const scene = underOldServiceWorker();
  const booted = scene.vm.boot();
  for (const starts of [1, 2, 3]) {
    await after(1); // it refuses
    await after(29_999);
    assert.equal(scene.starts, starts);
    assert.equal(scene.vm.status, 'loading');
    await after(1);
  }
  scene.newOneTakesOver();
  while (scene.vm.status === 'loading' || scene.vm.status === 'booting') await after(1);
  await booted;
  assert.equal(scene.vm.status, 'ready');
  scene.vm.terminate();
});

test('Linux restarted by hand during that wait waits as well', async () => {
  const { vm, ...scene } = underOldServiceWorker();
  const first = assert.rejects(vm.boot(), /rebooted/);
  await wait(30);
  const again = vm.reboot();
  await first;
  await wait(30);
  assert.equal(vm.status, 'loading');
  scene.newOneTakesOver();
  await again;
  assert.equal(vm.status, 'ready');
  vm.terminate();
});

test('Linux stopped during that wait stays stopped', async () => {
  const scene = underOldServiceWorker();
  const booted = assert.rejects(scene.vm.boot(), /stopped/);
  await wait(30);
  scene.vm.terminate();
  await booted;
  scene.newOneTakesOver();
  await wait(30);
  assert.equal(scene.starts, 1);
  assert.equal(scene.vm.status, 'idle');
});

test('Linux restarts without waiting when no newer service worker is on its way', { timeout: 5000 }, async () => {
  const active = { state: 'activated' };
  for (const controller of [active, null]) {
    const vm = makeVM((w, line) => {
      if (FakeWorker.instances.length === 1) w.emit({ type: 'fatal', message: 'updated', stale: true });
      else echoJob(w, line);
    }, {
      serviceWorker: Object.assign(new EventTarget(), {
        controller, getRegistration: async () => ({ installing: null, waiting: null, active, update: async () => {} }),
      }),
    });
    const out = await vm.runJob({ files: { a: 'x' } });
    assert.equal(out.status, 0);
    assert.equal(FakeWorker.instances.length, 2);
    vm.terminate();
  }
});

test('a second site update right after the first gives up with a clear error', async () => {
  const vm = makeVM((w) => {
    w.emit({ type: 'fatal', message: 'updated', stale: true });
  });
  const out = await vm.runJob({ files: { a: 'x' } });
  assert.equal(out.crashed, true);
  assert.equal(out.status, -1);
  assert.equal(FakeWorker.instances.length, 2);
  assert.equal(vm.status, 'crashed');
  assert.match(vm.lastError, /site was updated.*reload the page/);
  vm.terminate();
});

test('Linux that the newest service worker refuses as well gives up', { timeout: 5000 }, async () => {
  const active = { state: 'activated' };
  const unreadable = async () => { throw new Error('no storage access'); };
  for (const getRegistration of [async () => ({ active, update: async () => {} }), unreadable]) {
    const vm = makeVM((w) => w.emit({ type: 'fatal', message: 'updated', stale: true }), {
      serviceWorker: Object.assign(new EventTarget(), { controller: active, getRegistration }),
    });
    const out = await vm.runJob({ files: { a: 'x' } });
    assert.equal(out.crashed, true);
    assert.equal(FakeWorker.instances.length, 2);
    assert.match(vm.lastError, /site was updated.*reload the page/);
    vm.terminate();
  }
});

test('a second deploy a moment after the first: Linux waits for that service worker too', { timeout: 5000 }, async () => {
  const workers = [1, 2, 3].map(() => ({ state: 'activated' })); // of three builds
  let site = 1; // the build that the site has
  const reg = {
    active: workers[0],
    installing: null,
    waiting: null,
    update: async () => { if (workers[site] !== reg.active) reg.installing = workers[site]; },
  };
  const container = Object.assign(new EventTarget(), { controller: workers[0], getRegistration: async () => reg });
  const takeOver = () => {
    Object.assign(reg, { active: reg.installing, installing: null });
    container.controller = reg.active;
    container.dispatchEvent(new Event('controllerchange'));
  };
  const vm = new LinuxVM({
    base: 'http://example.test/linux/',
    serviceWorker: container,
    createWorker: () => {
      const w = new FakeWorker(echoJob);
      if (reg.active !== workers[2]) {
        w.postMessage = function (msg) {
          if (msg.type === 'start') this.emit({ type: 'fatal', message: 'refused', stale: true });
        };
      }
      return w;
    },
  });
  const booted = vm.boot();
  await wait(20);
  site = 2;
  takeOver();
  await wait(20);
  assert.equal(vm.status, 'loading', vm.lastError);
  takeOver();
  await booted;
  assert.equal(vm.status, 'ready');
  vm.terminate();
});

test('a silent guest is rebooted by the watchdog and the job reported as crashed', async () => {
  let runs = 0;
  const vm = makeVM((w, line) => {
    runs++;
    const id = line.split(' ')[1];
    if (runs === 1) {
      w.out(`${RS}CLBEGIN ${id}\npartial\n`); // ...and then nothing
    } else {
      echoJob(w, line);
    }
  }, { watchdogGraceSeconds: 0.05 });
  const out = await vm.runJob({ files: { a: 'x' }, timeoutSeconds: 0.05 });
  assert.equal(out.crashed, true);
  assert.equal(out.status, -1);
  assert.equal(out.output, 'partial\n');
  assert.ok(vm.statuses.includes('crashed'));
  assert.ok(FakeWorker.instances[0].terminated, 'old worker terminated');
  // The next job runs on the fresh machine.
  const next = await vm.runJob({ files: { a: 'x' }, timeoutSeconds: 5 });
  assert.equal(next.status, 0);
  assert.equal(FakeWorker.instances.length, 2);
  assert.equal(vm.status, 'ready');
  vm.terminate();
});

test('an agent restart (CLREADY) during a job reports it as crashed', async () => {
  const vm = makeVM((w, line) => {
    const id = line.split(' ')[1];
    w.out(`${RS}CLBEGIN ${id}\nabout to die\n${READY}`);
  });
  const out = await vm.runJob({ files: { a: 'x' } });
  assert.equal(out.crashed, true);
  assert.equal(vm.status, 'ready');
  vm.terminate();
});

test('a fatal emulator error crashes the job and the next job reboots', async () => {
  let runs = 0;
  const vm = makeVM((w, line) => {
    runs++;
    if (runs === 1) w.emit({ type: 'fatal', message: 'abort: out of memory' });
    else echoJob(w, line);
  });
  const out = await vm.runJob({ files: { a: 'x' } });
  assert.equal(out.crashed, true);
  assert.equal(vm.status, 'crashed');
  assert.match(vm.lastError, /out of memory/);
  const next = await vm.runJob({ files: { a: 'x' } });
  assert.equal(next.status, 0);
  assert.equal(FakeWorker.instances.length, 2);
  vm.terminate();
});

test('a worker whose script does not load (an error with no message) is a failed download', async () => {
  const vm = makeVM(echoJob);
  const booted = vm.boot();
  FakeWorker.instances[0].onerror(new Event('error'));
  await assert.rejects(booted, /^Error: the VM worker failed: load failed$/);
  assert.equal(vm.status, 'crashed');
});

test('reboot gives a fresh machine; ping and the raw terminal work', async () => {
  const vm = makeVM(echoJob);
  const seen = [];
  vm.terminal((t) => seen.push(t));
  await vm.boot();
  assert.equal(await vm.ping(1000), true);
  await vm.reboot();
  assert.equal(FakeWorker.instances.length, 2);
  assert.ok(FakeWorker.instances[0].terminated);
  assert.equal(vm.status, 'ready');
  assert.match(seen.join(''), /CLPONG p1/);
  vm.terminate();
  assert.equal(vm.status, 'idle');
});

test('a boot that never finishes rejects', async () => {
  const vm = new LinuxVM({
    base: 'http://example.test/linux/',
    bootTimeoutSeconds: 0.05,
    createWorker: () => ({ postMessage() {}, terminate() {} }),
  });
  await assert.rejects(vm.boot(), /did not finish booting/);
  assert.equal(vm.status, 'crashed');
});

test('a file that does not download ends the boot at once, but not a machine that is up', async () => {
  const unread = { type: 'unread', url: 'http://example.test/linux/kernel-riscv64.bin' };
  let workers = 0;
  const vm = makeVM(echoJob, {
    bootTimeoutSeconds: 1,
    createWorker: () => {
      const w = new FakeWorker(echoJob);
      if (++workers === 1) w.postMessage = () => w.emit(unread);
      return w;
    },
  });
  await assert.rejects(vm.boot(), /failed to fetch the files of Linux/);
  assert.equal(vm.status, 'crashed');
  let told = 0;
  vm.onUnread = () => { told += 1; };
  await vm.boot();
  assert.equal(told, 0);
  FakeWorker.instances[1].emit(unread);
  await new Promise((ok) => setTimeout(ok, 5));
  assert.equal(told, 1, 'a program in the shell missed it');
  assert.equal((await vm.runJob({ files: { a: 'x' } })).status, 0);
  assert.equal(vm.status, 'ready');
  vm.terminate();
});

test('onDownloading says when Linux waits for a file, and no longer once that machine is gone', async () => {
  const vm = makeVM(echoJob);
  const heard = [];
  vm.onDownloading = (active) => heard.push(active);
  await vm.boot();
  for (const active of [true, true, false, true]) FakeWorker.instances[0].emit({ type: 'downloading', active });
  await wait(10);
  assert.deepEqual(heard, [true, false, true]);
  await vm.reboot();
  assert.deepEqual(heard, [true, false, true, false]);
  vm.terminate();
});

// ------------------------------------------------ the shell and the files

const b64 = (s) => btoa(s);

test('openShell sends TOPEN and resolves on CLTOPEN', async () => {
  const vm = makeVM(echoJob);
  const output = [];
  vm.onShellOutput = (bytes) => output.push(...bytes);
  await vm.openShell('copy-file', { cols: 100, rows: 30 });
  const w = FakeWorker.instances[0];
  assert.deepEqual(w.lines.filter((l) => !l.startsWith('PING')), ['TSIZE 100 30', 'TOPEN t1 copy-file']);
  // Typed input goes out base64-encoded, at most 3072 bytes per line.
  w.guest = (w, line) => {
    if (!line.startsWith('TIN ')) return false;
    w.out(`${RS}CLTOUT ${line.slice(4)}\n`);
    return true;
  };
  vm.shellInput('ls\r');
  vm.shellInput(new Uint8Array([0x03, 0x1e, 0x0a]));
  const big = 'x'.repeat(7000);
  vm.shellInput(big);
  vm.resizeShell(120, 40);
  await new Promise((r) => setTimeout(r, 20));
  const tins = w.lines.filter((l) => l.startsWith('TIN '));
  assert.deepEqual(tins.map((l) => atob(l.slice(4)).length), [3, 3, 3072, 3072, 856]);
  assert.equal(String.fromCharCode(...output), `ls\r\x03\x1e\n${big}`);
  assert.equal(w.lines.at(-1), 'TSIZE 120 40');
  vm.terminate();
});

test('a shell that cannot start: openShell rejects after the shell timeout', async () => {
  // clmux answers a TOPEN whose shell cannot start with a bare CLTEXIT,
  // which the page cannot tell from the old session's end (see below).
  const vm = makeVM(echoJob, { shellTimeoutSeconds: 0.05 });
  await vm.boot();
  FakeWorker.instances[0].guest = (w, line) => {
    if (!line.startsWith('TOPEN')) return false;
    w.out(`${RS}CLTEXIT\n`);
    return true;
  };
  let exits = 0;
  vm.onShellExit = () => exits++;
  await assert.rejects(vm.openShell('x', { cols: 80, rows: 24 }), (err) => err.timedOut && /did not start/.test(err.message));
  assert.equal(exits, 0);
  vm.terminate();
});

test("the old session's end, arriving while a new shell opens, does not end the new one", async () => {
  const vm = makeVM(echoJob);
  let exits = 0;
  vm.onShellExit = () => exits++;
  await vm.openShell('a', { cols: 80, rows: 24 });
  const w = FakeWorker.instances[0];
  let topen = null;
  w.guest = (w, line) => {
    if (!line.startsWith('TOPEN')) return false;
    topen = line.split(' ')[1];
    return true;
  };
  const open = vm.openShell('b', { cols: 80, rows: 24 });
  let rejected = null;
  open.catch((err) => { rejected = err; });
  await new Promise((r) => setTimeout(r, 10));
  // The old shell exited just before clmux read the TOPEN.
  w.out(`${RS}CLTEXIT\n`);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(rejected, null);
  assert.equal(exits, 0);
  w.out(`${RS}CLTOPEN ${topen}\n`);
  await open;
  // The new shell's own end is heard.
  w.out(`${RS}CLTEXIT\n`);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(exits, 1);
  vm.terminate();
});

test("a new shell starts with no program running: clmux doesn't say that the old one's went with it", async () => {
  const vm = makeVM(echoJob);
  const seen = [];
  vm.onForeground = (f) => seen.push([f.busy, f.name]);
  await vm.openShell('demo', { cols: 80, rows: 24 });
  FakeWorker.instances[0].out(`${RS}CLFG 1 gcc\n`);
  await vm.openShell('copy-file', { cols: 80, rows: 24 });
  assert.deepEqual(seen.at(-2), [true, 'gcc']);
  assert.deepEqual(seen.at(-1), [false, '']);
  vm.terminate();
});

test('putFiles imports a tar and resolves with the status', async () => {
  const vm = makeVM(echoJob);
  assert.equal(await vm.putFiles('copy-file', { 'copy.c': 'int x;\n', 'data.bin': new Uint8Array([0, 1]) }), 0);
  assert.equal(await vm.putFiles('bad', { 'a.c': '' }), 254);
  const w = FakeWorker.instances[0];
  assert.deepEqual(w.imports.map((i) => i.name), ['put-1.tar', 'put-2.tar']);
  assert.equal(w.imports[0].data.length % 512, 0);
  assert.match(new TextDecoder('latin1').decode(w.imports[0].data), /copy\.c[^]*int x;/);
  assert.deepEqual(w.lines.filter((l) => l.startsWith('PUT')), ['PUT 1 copy-file', 'PUT 2 bad']);
  vm.terminate();
});

test('putFiles waits for the job in flight', async () => {
  const vm = makeVM((w, line) => setTimeout(() => echoJob(w, line), 30));
  const job = vm.runJob({ files: { a: 'x' } });
  const put = vm.putFiles('d', { a: 'y' });
  await Promise.all([job, put]);
  const w = FakeWorker.instances[0];
  const sent = w.lines.filter((l) => /^(RUN|PUT)/.test(l)).map((l) => l.split(' ')[0]);
  assert.deepEqual(sent, ['RUN', 'PUT']);
  vm.terminate();
});

test("putFiles' onEnd comes at CLPUT, before a CLFILE in the same chunk", async () => {
  const vm = makeVM(echoJob);
  await vm.boot();
  const w = FakeWorker.instances[0];
  const seen = [];
  w.guest = (w, line) => {
    if (!line.startsWith('PUT')) return false;
    // One chunk, as clmux often sends them.
    w.emit({ type: 'output', data: enc.encode(`${RS}CLPUT ${line.split(' ')[1]} 0\r\n${RS}CLFILE d a p ${b64('x')}\r\n`) });
    return true;
  };
  vm.onFileChanged = (f) => seen.push(['file', f.fromPage]);
  const put = vm.putFiles('d', { a: 'x' }, { onEnd: (status) => seen.push(['end', status]) });
  put.then((status) => seen.push(['resolved', status]));
  assert.equal(await put, 0);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, [['end', 0], ['file', true], ['resolved', 0]]);
  // A PUT that never ends well calls it too, with its status.
  const ends = [];
  w.guest = (w, line) => line.startsWith('PUT');
  vm.options.putTimeoutSeconds = 0.05;
  assert.equal(await vm.putFiles('d', { a: 'y' }, { onEnd: (s) => ends.push(s) }), -1);
  assert.deepEqual(ends, [-1]);
  vm.terminate();
});

test('a PUT the guest never answers resolves with -1', async () => {
  const vm = makeVM(echoJob, { putTimeoutSeconds: 0.05 });
  await vm.boot();
  FakeWorker.instances[0].guest = (w, line) => line.startsWith('PUT');
  assert.equal(await vm.putFiles('d', { a: 'x' }), -1);
  // The queue goes on.
  const out = await vm.runJob({ files: { a: 'x' } });
  assert.equal(out.status, 0);
  vm.terminate();
});

test('guest events reach the callbacks', async () => {
  const vm = makeVM(echoJob);
  const seen = [];
  vm.onFileChanged = (f) => seen.push(['file', f.dir, f.name, f.data && new TextDecoder().decode(f.data), f.fromPage]);
  vm.onForeground = (f) => seen.push(['fg', f.busy, f.name]);
  vm.onPause = (p) => seen.push(['pause', p]);
  vm.onShellExit = () => seen.push(['exit']);
  await vm.boot();
  const w = FakeWorker.instances[0];
  vm.watchFile('copy-file', 'copy.c');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(w.lines.at(-1), 'WATCH copy-file copy.c');
  w.out(`${RS}CLFILE copy-file copy.c p ${b64('int y;\n')}\n${RS}CLFILE copy-file copy.c t -\n` +
        `${RS}CLFG 1 vi\n${RS}CLFG 0\n${RS}CLPAUSE 1\n${RS}CLPAUSE 0\n${RS}CLTEXIT\n`);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(seen, [
    ['file', 'copy-file', 'copy.c', 'int y;\n', true],
    ['file', 'copy-file', 'copy.c', null, false],
    ['fg', true, 'vi'],
    ['fg', false, ''],
    ['pause', true],
    ['pause', false],
    ['exit'],
  ]);
  vm.terminate();
});

test('watchFile resolves when clmux runs the WATCH: at once, or after the job or PUT in flight', async () => {
  let endJob = null;
  const vm = makeVM((w, line) => {
    endJob = () => echoJob(w, line);
  });
  await vm.boot();
  const w = FakeWorker.instances[0];
  const seen = [];
  await vm.watchFile('a', 'a.c');
  const job = vm.runJob({ files: { a: 'x' } });
  let endPut = null;
  w.guest = (w, line) => {
    if (!line.startsWith('PUT')) return false;
    endPut = () => w.out(`${RS}CLPUT ${line.split(' ')[1]} 0\n`);
    return true;
  };
  const put = vm.putFiles('d', { a: 'y' }); // queued behind the job
  await new Promise((r) => setTimeout(r, 10));
  vm.watchFile('b', 'b.c').then(() => seen.push('watch b'));
  job.then(() => seen.push('job'));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(seen, []);
  endJob();
  await job;
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, ['watch b', 'job'], 'at CLEND, not held by the PUT queued after the job');
  vm.watchFile('c', 'c.c').then(() => seen.push('watch c')); // the PUT is in flight now
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(seen, ['watch b', 'job']);
  endPut();
  await put;
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, ['watch b', 'job', 'watch c']);
  assert.deepEqual(w.lines.filter((l) => l.startsWith('WATCH')), ['WATCH a a.c', 'WATCH b b.c', 'WATCH c c.c']);
  vm.terminate();
});

test('onRebooted fires after a watchdog reboot', async () => {
  let runs = 0;
  const vm = makeVM((w, line) => {
    if (++runs > 1) echoJob(w, line);
  }, { watchdogGraceSeconds: 0.05 });
  let rebooted = 0;
  vm.onRebooted = () => rebooted++;
  await vm.boot();
  assert.equal(rebooted, 0, 'not after the first boot');
  const generation = vm.generation;
  const out = await vm.runJob({ files: { a: 'x' }, timeoutSeconds: 0.05 });
  assert.equal(out.crashed, true);
  await vm.runJob({ files: { a: 'x' } });
  assert.equal(rebooted, 1);
  assert.ok(vm.generation > generation);
  assert.throws(() => { vm.generation = 0; });
  await vm.reboot();
  assert.equal(rebooted, 2);
  vm.terminate();
});

test('onRebooted fires when Linux starts after a failed first start', async () => {
  let workers = 0;
  const vm = makeVM(echoJob, {
    createWorker: () => {
      const w = new FakeWorker(echoJob);
      if (++workers === 1) w.postMessage = () => w.emit({ type: 'fatal', message: 'Failed to fetch' });
      return w;
    },
  });
  let rebooted = 0;
  vm.onRebooted = () => rebooted++;
  await assert.rejects(vm.boot(), /Failed to fetch/);
  assert.equal(rebooted, 0);
  await vm.reboot();
  assert.equal(rebooted, 1);
  vm.terminate();
});

test('a reboot rejects a pending openShell', async () => {
  const vm = makeVM(echoJob);
  await vm.boot();
  FakeWorker.instances[0].guest = (w, line) => line.startsWith('TOPEN');
  const open = vm.openShell('x', { cols: 80, rows: 24 });
  await new Promise((r) => setTimeout(r, 10));
  vm.reboot();
  await assert.rejects(open, /rebooted/);
  vm.terminate();
});

test('a clmux restart ends the shell but is not a reboot', async () => {
  const vm = makeVM(echoJob);
  let exits = 0;
  let rebooted = 0;
  vm.onShellExit = () => exits++;
  vm.onRebooted = () => rebooted++;
  await vm.boot();
  const w = FakeWorker.instances[0];
  w.out(READY);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(exits, 0, 'no shell was open');
  await vm.openShell('x', { cols: 80, rows: 24 });
  w.out(READY);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(exits, 1);
  assert.equal(rebooted, 0);
  vm.terminate();
});

test('a fatal emulator error ends a PUT and a pending openShell at once', async () => {
  const vm = makeVM(echoJob);
  await vm.boot();
  const w = FakeWorker.instances[0];
  w.guest = (w, line) => line.startsWith('PUT') || line.startsWith('TOPEN');
  const open = vm.openShell('x', { cols: 80, rows: 24 });
  const put = vm.putFiles('d', { a: 'x' });
  await new Promise((r) => setTimeout(r, 10));
  w.emit({ type: 'fatal', message: 'abort: out of memory' });
  await assert.rejects(open, /out of memory/);
  assert.equal(await put, -1);
  vm.terminate();
});

test('a guest without the protocol version (another build) restarts Linux, then asks for a reload', async () => {
  const vm = new LinuxVM({
    base: 'http://example.test/linux/',
    createWorker: () => {
      const w = new FakeWorker(echoJob);
      // An older Linux, for example from a service worker's cache: its
      // agent says CLREADY but no CLVERSION.
      w.out = function (text) {
        FakeWorker.prototype.out.call(this, text.replace(`${RS}CLVERSION 2\n`, ''));
      };
      return w;
    },
  });
  FakeWorker.instances = [];
  await assert.rejects(vm.boot(), /site was updated.*reload the page/);
  assert.equal(FakeWorker.instances.length, 2);
  assert.equal(vm.status, 'crashed');
  vm.terminate();
});

test('a guest of another protocol version (the previous build) is restarted with the current build', async () => {
  let starts = 0;
  const vm = new LinuxVM({
    base: 'http://example.test/linux/',
    createWorker: () => {
      const w = new FakeWorker(echoJob);
      if (++starts === 1) {
        w.out = function (text) {
          FakeWorker.prototype.out.call(this, text.replace('CLVERSION 2', 'CLVERSION 1'));
        };
      }
      return w;
    },
  });
  await vm.boot();
  assert.equal(starts, 2);
  assert.equal(vm.status, 'ready');
  const out = await vm.runJob({ files: { a: 'x' } });
  assert.equal(out.status, 0);
  vm.terminate();
});

test('an openShell the guest never answers rejects after the shell timeout', async () => {
  const vm = makeVM(echoJob, { shellTimeoutSeconds: 0.05 });
  await vm.boot();
  FakeWorker.instances[0].guest = (w, line) => line.startsWith('TOPEN');
  await assert.rejects(vm.openShell('x', { cols: 80, rows: 24 }), (err) => err.timedOut && /did not start/.test(err.message));
  vm.terminate();
});

test('the shell timeout does not run while a job holds the guest', async () => {
  // clmux runs TOPEN only after the job in flight: CLTOPEN comes right
  // after CLEND (in one chunk here, so the test's short time limit cannot
  // run out between the two).
  let pending = null;
  const vm = makeVM((w, line) => {
    const [, id] = line.split(' ');
    pending = () => w.emit({
      type: 'output',
      data: enc.encode(`${RS}CLBEGIN ${id}\r\nhello\r\n\r\n${RS}CLEND ${id} 0\r\n${RS}CLTOPEN t1\r\n`),
    });
  }, { shellTimeoutSeconds: 0.05 });
  await vm.boot();
  const w = FakeWorker.instances[0];
  const job = vm.runJob({ files: { a: 'x' } });
  await new Promise((r) => setTimeout(r, 10));
  w.guest = (w, line) => line.startsWith('TOPEN');
  const open = vm.openShell('x', { cols: 80, rows: 24 });
  let settled = false;
  open.then(() => { settled = true; }, () => { settled = true; });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(settled, false);
  pending();
  await job;
  await open;
  vm.terminate();
});

test('until the new shell runs, the old one is not heard and typing waits for the new one', async () => {
  const vm = makeVM(echoJob);
  const output = [];
  vm.onShellOutput = (bytes) => output.push(String.fromCharCode(...bytes));
  await vm.openShell('a', { cols: 80, rows: 24 });
  const w = FakeWorker.instances[0];
  w.out(`${RS}CLTOUT ${b64('old shell\n')}\n`);
  await new Promise((r) => setTimeout(r, 10));
  let topen = null;
  w.guest = (w, line) => {
    if (!line.startsWith('TOPEN')) return false;
    topen = line.split(' ')[1];
    return true;
  };
  const open = vm.openShell('b', { cols: 80, rows: 24 });
  await new Promise((r) => setTimeout(r, 10));
  // The previous session still prints until clmux runs TOPEN.
  w.out(`${RS}CLTOUT ${b64('y\ny\n')}\n`);
  vm.shellInput('ls');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(w.lines.filter((l) => l.startsWith('TIN')), []);
  // CLTOPEN and the new shell's first prompt in one chunk.
  w.emit({ type: 'output', data: enc.encode(`${RS}CLTOPEN ${topen}\r\n${RS}CLTOUT ${b64('$ ')}\r\n`) });
  await open;
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(output, ['old shell\n', '$ ']);
  assert.deepEqual(w.lines.filter((l) => l.startsWith('TIN')).map((l) => atob(l.slice(4))), ['ls']);
  vm.shellInput('x');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(w.lines.filter((l) => l.startsWith('TIN')).map((l) => atob(l.slice(4))), ['ls', 'x']);
  vm.terminate();
});

test('typing held for a shell that did not start is dropped', async () => {
  const vm = makeVM(echoJob, { shellTimeoutSeconds: 0.05 });
  await vm.boot();
  const w = FakeWorker.instances[0];
  w.guest = (w, line) => line.startsWith('TOPEN');
  const open = vm.openShell('x', { cols: 80, rows: 24 });
  await new Promise((r) => setTimeout(r, 10));
  vm.shellInput('lost');
  await assert.rejects(open, /shell/);
  w.guest = null;
  await vm.openShell('x', { cols: 80, rows: 24 });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(w.lines.filter((l) => l.startsWith('TIN')), []);
  vm.terminate();
});
