import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LinuxVM } from '../src/vm/client.js';

const RS = '\x1e';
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
      this.out(`Linux booting\n${RS}CLREADY\n`);
    } else if (msg.type === 'import') {
      this.imports.push(msg);
    } else if (msg.type === 'input') {
      this.inputs += msg.data;
      let nl;
      while ((nl = this.inputs.indexOf('\n')) >= 0) {
        const line = this.inputs.slice(0, nl);
        this.inputs = this.inputs.slice(nl + 1);
        const [cmd, id] = line.split(' ');
        if (cmd === 'PING') this.out(`${RS}CLPONG ${id}\n`);
        else if (cmd === 'RUN') this.script(this, line);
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
    w.out(`${RS}CLBEGIN ${id}\nabout to die\n${RS}CLREADY\n`);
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
