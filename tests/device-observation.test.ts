import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Runtime } from '../src/runtime.js';
import { defaultConfig, type Observation } from '../src/types.js';
const frame = (serial = 'A'): Observation => ({
  serial,
  connected: true,
  package: 'com.example.reader',
  battery: 90,
  temperature: 25,
  width: 400,
  height: 800,
  observedAt: new Date().toISOString(),
  fingerprint: 'same-on-both-devices',
  screenshot: 'private-pixels',
  ui: [],
});
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'device-observation-')),
    store = new Store(directory);
  store.saveConfig({
    ...structuredClone(defaultConfig),
    serial: 'A',
    dataConsent: true,
    dedicatedDeviceConfirmed: true,
  });
  const counts = { observed: 0, executed: 0 };
  const device = {
    status: async () => frame(store.config().serial),
    observe: async () => {
      counts.observed++;
      return frame(store.config().serial);
    },
    execute: async () => {
      counts.executed++;
      return { acknowledged: true };
    },
    abort() {},
  };
  const runtime = new Runtime(store, device, {
    catalog: () => [],
    resolve: () => null,
    visionReady: () => false,
    generate: async () => {
      throw Error('no model expected');
    },
  });
  return {
    store,
    device,
    runtime,
    counts,
    async close() {
      await runtime.dispose();
      store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test('cached and persisted observations from another device are absent from UI snapshots', async () => {
  const f = fixture();
  try {
    const old = frame();
    f.runtime.lastObservation = old;
    f.store.set('lastDeviceStatus', old);
    f.store.saveConfig({ ...f.store.config(), serial: 'B' });
    assert.equal(f.runtime.cachedObservation(), null);
    assert.equal(f.runtime.snapshot().observation, null);
    f.runtime.lastObservation = null;
    assert.equal(f.runtime.snapshot().observation, null);
  } finally {
    await f.close();
  }
});

test('current-device cached observations retain credential and consent protection', async () => {
  const f = fixture();
  try {
    f.runtime.lastObservation = { ...frame(), sensitive: true };
    assert.equal(f.runtime.cachedObservation()!.screenshot, undefined);
    assert.deepEqual(f.runtime.cachedObservation()!.ui, []);
    f.runtime.lastObservation = frame();
    f.store.saveConfig({ ...f.store.config(), dataConsent: false });
    assert.equal(f.runtime.cachedObservation()!.screenshot, undefined);
    assert.equal(f.runtime.cachedObservation()!.sensitive, true);
  } finally {
    await f.close();
  }
});

test('a controller response from the wrong serial is rejected before caching', async () => {
  const f = fixture();
  try {
    f.device.observe = async () => frame('B');
    f.runtime.control('paused');
    await assert.rejects(f.runtime.observeForUi(), /设备已变化/);
    assert.equal(f.runtime.lastObservation, null);
    assert.equal(f.store.get('lastDeviceStatus'), undefined);
  } finally {
    await f.close();
  }
});

test('an old observation that completes after switching devices cannot repopulate caches', async () => {
  const f = fixture();
  let finish!: (value: Observation) => void;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  try {
    f.device.observe = () => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    f.runtime.control('paused');
    const pending = f.runtime.observeForUi();
    await ready;
    f.runtime.control('paused');
    f.store.saveConfig({ ...f.store.config(), serial: 'B' });
    f.runtime.invalidateDeviceObservation();
    finish(frame('A'));
    await assert.rejects(pending);
    assert.equal(f.runtime.cachedObservation(), null);
    assert.equal(f.runtime.snapshot().observation, null);
  } finally {
    await f.close();
  }
});

for (const basis of [
  { serial: 'B', observedAt: new Date().toISOString() },
  { serial: 'A', observedAt: new Date(0).toISOString() },
])
  test(`manual actions reject ${basis.serial === 'B' ? 'another device with the same fingerprint' : 'expired screen evidence'} before observing or dispatching`, async () => {
    const f = fixture();
    try {
      f.runtime.control('takeover');
      await assert.rejects(
        f.runtime.manualAction(
          { kind: 'key', key: 'back' },
          false,
          frame().fingerprint,
          new AbortController().signal,
          basis,
        ),
        /当前设备或已过期/,
      );
      assert.deepEqual(f.counts, { observed: 0, executed: 0 });
    } finally {
      await f.close();
    }
  });

test('a bound fresh manual action still dispatches on the current device', async () => {
  const f = fixture();
  try {
    f.runtime.control('takeover');
    const basis = frame();
    await f.runtime.manualAction(
      { kind: 'key', key: 'back' },
      false,
      basis.fingerprint,
      new AbortController().signal,
      basis,
    );
    assert.equal(f.counts.executed, 1);
  } finally {
    await f.close();
  }
});

test('switching devices during manual pre-observation cancels dispatch', async () => {
  const f = fixture();
  let finish!: (value: Observation) => void;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  try {
    f.device.observe = () => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    f.runtime.control('takeover');
    const basis = frame();
    const pending = f.runtime.manualAction(
      { kind: 'key', key: 'back' },
      false,
      basis.fingerprint,
      new AbortController().signal,
      basis,
    );
    await ready;
    f.runtime.control('takeover');
    f.store.saveConfig({ ...f.store.config(), serial: 'B' });
    finish(frame('A'));
    await assert.rejects(pending);
    assert.equal(f.counts.executed, 0);
  } finally {
    await f.close();
  }
});
