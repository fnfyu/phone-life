import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Runtime } from '../src/runtime.js';
import { defaultConfig } from '../src/types.js';

test('public Runtime wake scheduling stores randomized quiet-night retry time', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-life-scheduler-'));
  const store = new Store(directory);
  const config = { ...structuredClone(defaultConfig), serial: 'fixture', dataConsent: true, dedicatedDeviceConfirmed: true,
    models: { ...defaultConfig.models, planning: { provider: 'fixture', model: 'fixture' } } };
  store.saveConfig(config);
  const RealDate = Date;
  const RealRandom = Math.random;
  const fixed = new RealDate(2024, 0, 1, 23, 0, 0).getTime();
  let runtime: Runtime | undefined;
  try {
    globalThis.Date = class extends RealDate {
      constructor(...args: any[]) { if (!args.length) super(fixed); else if (args.length === 1) super(args[0]); else super(args[0], args[1], args[2], args[3], args[4], args[5], args[6]); }
      static now() { return fixed; }
    } as DateConstructor;
    Math.random = () => 0.5;
    const device = { async status(): Promise<never> { throw new Error('fixture transport failure'); }, async observe() { throw new Error('must not observe'); },
      async execute() { throw new Error('must not act'); }, abort() {} };
    const model = { catalog() { return []; }, resolve() { return {}; }, async generate() { throw new Error('must not call'); } };
    runtime = new Runtime(store, device, model);
    runtime.control('running');
    await runtime.tick();
    assert.equal(runtime.snapshot().phase, 'error');
    // A first transport failure uses a 30-second base; at 23:00 and fixed
    // random=0.5 the bounded quiet-night multiplier stores a 54-second wake.
    assert.equal(Date.parse(runtime.snapshot().wakeAt) - fixed, 54_000);
    assert.ok(store.get('wakeAt'));
  } finally {
    await runtime?.dispose();
    globalThis.Date = RealDate;
    Math.random = RealRandom;
    store.close();
    assert.ok(directory.startsWith(join(tmpdir(), 'phone-life-scheduler-')));
    rmSync(directory, { recursive: true, force: true });
  }
});
