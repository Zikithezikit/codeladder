// Tests for the VM controller of the UI (src/ui/vm.js): what happens when
// the browser cannot run the emulator.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { browserCanRunVM, createVmController } from '../src/ui/vm.js';

describe('VM controller', () => {
  test('detects whether the browser can run the emulator', () => {
    assert.equal(browserCanRunVM({}), false);
    assert.equal(browserCanRunVM({ WebAssembly: {}, Worker: undefined }), false);
    assert.equal(browserCanRunVM({ WebAssembly: null, Worker() {} }), false);
    assert.equal(browserCanRunVM({ WebAssembly: {}, Worker() {} }), true);
  });

  test('without WebAssembly or workers the status is unavailable and vm() is null', () => {
    const ctrl = createVmController({ supported: () => false });
    const seen = [];
    ctrl.subscribe((st) => seen.push(st.status));
    ctrl.warmUp();
    assert.equal(ctrl.vm(), null);
    assert.equal(ctrl.state().status, 'unavailable');
    assert.deepEqual(seen, ['unavailable']);
  });

  test('an injected VM is used as is', () => {
    const fake = { boot: () => Promise.resolve() };
    const ctrl = createVmController({ createVM: () => fake });
    assert.equal(ctrl.vm(), fake);
    ctrl.warmUp();
    assert.equal(ctrl.state().status, 'idle');
  });

  test('shell events reach every listener, and stop after unsubscribing', () => {
    const fake = { boot: () => Promise.resolve() };
    const ctrl = createVmController({ createVM: () => fake });
    const a = [];
    const b = [];
    const offA = ctrl.on('shellOutput', (bytes) => a.push(bytes));
    ctrl.on('shellOutput', (bytes) => b.push(bytes));
    const reboots = [];
    ctrl.on('rebooted', () => reboots.push(1));
    ctrl.vm();
    fake.onShellOutput('x');
    offA();
    fake.onShellOutput('y');
    fake.onRebooted();
    assert.deepEqual(a, ['x']);
    assert.deepEqual(b, ['x', 'y']);
    assert.deepEqual(reboots, [1]);
    for (const name of ['onShellExit', 'onFileChanged', 'onForeground', 'onPause', 'onUnread']) {
      assert.equal(typeof fake[name], 'function', name);
    }
  });

  test('the state says when a program waits long for files of Linux', () => {
    // Timers that run by hand: tick(ms).
    let now = 0;
    let due = [];
    const timers = {
      setTimeout(fn, ms) {
        due.push({ fn, at: now + ms });
        return due.at(-1);
      },
      clearTimeout(timer) {
        due = due.filter((t) => t !== timer);
      },
    };
    const tick = (ms) => {
      for (const end = now + ms; now < end;) {
        now += 1;
        for (const t of due.filter(({ at }) => at === now)) {
          timers.clearTimeout(t);
          t.fn();
        }
      }
    };
    const fake = { boot: () => Promise.resolve() };
    const ctrl = createVmController({ createVM: () => fake, timers });
    const seen = [];
    ctrl.subscribe((st) => seen.push(st.loadingFiles));
    ctrl.vm();
    assert.equal(ctrl.state().loadingFiles, false);

    fake.onDownloading(true); // one quick file
    tick(200);
    fake.onDownloading(false);
    tick(2000);
    assert.deepEqual(seen, []);

    fake.onDownloading(true); // several, one after the other
    tick(500);
    fake.onDownloading(false);
    tick(100);
    fake.onDownloading(true);
    tick(400);
    assert.deepEqual(seen, [true]);
    assert.equal(ctrl.state().loadingFiles, true, 'a page opened now sees it too');
    fake.onDownloading(false);
    tick(400);
    assert.deepEqual(seen, [true, false]);
  });

  test('once the terminal was used, leaving the tab asks first, for good', () => {
    const added = [];
    const removed = [];
    const win = {
      addEventListener: (type, fn) => added.push([type, fn]),
      removeEventListener: (type, fn) => removed.push([type, fn]),
    };
    const ctrl = createVmController({ supported: () => false, win });
    assert.equal(ctrl.used(), false);
    assert.deepEqual(added, []);
    ctrl.markUsed();
    ctrl.markUsed();
    assert.equal(ctrl.used(), true);
    assert.equal(added.length, 1);
    assert.equal(added[0][0], 'beforeunload');
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    added[0][1](event);
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(removed, []);
  });
});

