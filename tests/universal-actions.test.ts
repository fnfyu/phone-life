import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performRuntimeAction, type PerformActionDeps } from '../src/runtime-perform.js';
import { parseAction, Safety } from '../src/safety.js';
import { Store } from '../src/store.js';

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-univ-'));
  const store = new Store(dir);
  store.saveConfig({
    ...store.config(),
    serial: 'dev-1',
    dataConsent: true,
    freeRoam: true,
    everydayActions: true,
  });
  return { dir, store };
}

test('parseAction & Safety.check support all universal mobile primitives and block forbidden relaunch targets', () => {
  const { dir, store } = makeStore();
  try {
    const safety = new Safety(store);
    const cfg = store.config();
    const obs: any = {
      serial: 'dev-1',
      connected: true,
      package: 'cn.toside.music.mobile',
      width: 1080,
      height: 2400,
      screenshot: 'AAAA',
      ui: [
        {
          id: 'ui-19',
          text: '旧歌名',
          description: '',
          resourceId: 'search_input',
          className: 'EditText',
          package: 'cn.toside.music.mobile',
          bounds: [120, 200, 960, 320],
          clickable: true,
          editable: true,
          password: false,
          visible: true,
          enabled: true,
        },
      ],
    };

    const dt = parseAction({ kind: 'double_tap', nodeId: 'ui-19', intervalMs: 90 }, true);
    const dtV = safety.check(dt, obs, cfg, null);
    assert.equal(dtV.allowed, true);
    assert.equal((dtV.action as any).x, 540);
    assert.equal((dtV.action as any).y, 260);

    const w = parseAction({ kind: 'wait', duration: 2500, reason: '等加载圈结束' }, true);
    assert.equal(safety.check(w, obs, cfg, null).allowed, true);

    const sc = parseAction({ kind: 'scroll', direction: 'down', distance: 'large', area: 'lower' }, true);
    assert.equal(safety.check(sc, obs, cfg, null).allowed, true);

    const clr = parseAction({ kind: 'clear_text', nodeId: 'ui-19' }, true);
    const clrV = safety.check(clr, obs, cfg, null);
    assert.equal(clrV.allowed, true);
    assert.deepEqual((clrV.action as any).focus, { x: 540, y: 260 });

    const rep = parseAction({ kind: 'replace_text', nodeId: 'ui-19', text: '故乡的原风景', submit: true }, true);
    const repV = safety.check(rep, obs, cfg, null);
    assert.equal(repV.allowed, true);
    assert.deepEqual((repV.action as any).focus, { x: 540, y: 260 });

    const hk = parseAction({ kind: 'hide_keyboard' }, true);
    assert.equal(safety.check(hk, obs, cfg, null).allowed, true);

    const rel = parseAction({ kind: 'relaunch' }, true);
    const relV = safety.check(rel, obs, cfg, null);
    assert.equal(relV.allowed, true);
    assert.equal((relV.action as any).package, 'cn.toside.music.mobile');

    // System UI / bridge / launcher relaunch must be strictly refused even in freeRoam
    for (const forbidden of ['com.android.systemui', 'com.dsh.phonelife.voice', 'com.miui.home']) {
      const bad = parseAction({ kind: 'relaunch', package: forbidden }, true);
      assert.equal(safety.check(bad, obs, cfg, null).allowed, false);
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('performRuntimeAction executes scroll with safe margins + reachedEdge, wait, and replace_text cleanly', async () => {
  const { dir, store } = makeStore();
  try {
    const executed: any[] = [];
    const semanticCalls: any[] = [];
    let obsCount = 0;
    const baseObs: any = {
      serial: 'dev-1',
      connected: true,
      package: 'cn.toside.music.mobile',
      width: 1080,
      height: 2400,
      uiFingerprint: 'fp-same',
      visualFingerprint: 'vis-same',
      ui: [],
    };
    const deps: PerformActionDeps = {
      store,
      model: {} as any,
      media: {} as any,
      safety: new Safety(store),
      assets: {} as any,
      content: {} as any,
      perception: {} as any,
      mode: () => 'running',
      isDisposed: () => false,
      lastObservation: () => baseObs,
      lastVisualTitle: () => undefined,
      setReason: () => {},
      getPreRoll: () => undefined,
      setPreRoll: () => {},
      getPendingMedia: () => undefined,
      setPendingMedia: () => {},
      setPendingAttachment: () => {},
      setPendingTextTargets: () => {},
      setPendingZoomCrop: () => {},
      device: {
        execute: async (action: any) => {
          executed.push(action);
          return { performed: true, acknowledged: true };
        },
        semanticInput: async (req: any) => {
          semanticCalls.push(req);
          return { status: 'text-visible', dispatched: true, acknowledged: true, verified: true };
        },
      } as any,
      sanitize: (o) => o,
      screenObservation: async () => {
        obsCount++;
        // First scroll returns identical fingerprints -> reachedEdge: true; second returns different -> false
        return obsCount === 1
          ? { ...baseObs }
          : { ...baseObs, uiFingerprint: 'fp-new', visualFingerprint: 'vis-new' };
      },
    };

    // 1. Horizontal scroll stays safely inside [14%, 86%] to avoid Android edge-back gesture
    const s1: any = await performRuntimeAction(
      deps,
      { kind: 'scroll', direction: 'right', distance: 'large' },
      new AbortController().signal,
    );
    assert.equal(s1.reachedEdge, true);
    assert.equal(executed[0].kind, 'swipe');
    assert.ok(executed[0].x1 <= Math.round(1080 * 0.86));
    assert.ok(executed[0].x2 >= Math.round(1080 * 0.14));

    const s2: any = await performRuntimeAction(
      deps,
      { kind: 'scroll', direction: 'down', distance: 'medium', area: 'lower' },
      new AbortController().signal,
    );
    assert.equal(s2.reachedEdge, false);
    assert.ok(executed[1].y1 >= Math.round(2400 * 0.48));

    // 2. replace_text clears first, types without double-focusing, and submits on non-messaging app
    const rep: any = await performRuntimeAction(
      deps,
      { kind: 'replace_text', nodeId: 'ui-19', focus: { x: 540, y: 260 }, text: '故乡的原风景', submit: true },
      new AbortController().signal,
    );
    assert.equal(rep.cleared, true);
    assert.equal(rep.submitted, true);
    assert.equal(executed[2].kind, 'clear_text');
    assert.equal(semanticCalls.length, 1);
    assert.equal(semanticCalls[0].text, '故乡的原风景');
    assert.equal(semanticCalls[0].focus, undefined);
    assert.equal(executed[3].kind, 'key');
    assert.equal(executed[3].key, 'enter');

    // 3. wait resolves cleanly
    const w: any = await performRuntimeAction(
      deps,
      { kind: 'wait', duration: 1000, reason: '测试等待' },
      new AbortController().signal,
    );
    assert.equal(w.performed, true);
    assert.equal(w.duration, 1000);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
