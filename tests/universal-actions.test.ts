import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performRuntimeAction, type PerformActionDeps } from '../src/runtime-perform.js';
import { parseAction, Safety } from '../src/safety.js';
import { performSemanticAction } from '../src/semantic-actions.js';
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

test('parseAction normalizes watch duration defaults, units, and bounds while rejecting invalid types', () => {
  assert.deepEqual(parseAction({ kind: 'watch' }), { kind: 'watch', duration: 10000 });
  assert.deepEqual(parseAction({ kind: 'watch', duration: 15000 }), { kind: 'watch', duration: 15000 });
  assert.deepEqual(parseAction({ kind: 'watch', duration: 12 }), { kind: 'watch', duration: 12000 });
  assert.deepEqual(parseAction({ kind: 'watch', durationMs: 8000 }), { kind: 'watch', duration: 8000 });
  assert.deepEqual(parseAction({ kind: 'watch', seconds: 15 }), { kind: 'watch', duration: 15000 });
  assert.deepEqual(parseAction({ kind: 'watch', duration: 2000 }), { kind: 'watch', duration: 5000 });
  assert.deepEqual(parseAction({ kind: 'watch', duration: 45000 }), { kind: 'watch', duration: 20000 });
  for (const bad of [
    { kind: 'watch', duration: 0 },
    { kind: 'watch', duration: -5000 },
    { kind: 'watch', duration: '10000' },
    { kind: 'watch', duration: NaN },
    { kind: 'watch', seconds: 0 },
  ]) {
    assert.throws(() => parseAction(bad));
  }
});

test('parseAction & Safety.check support multi-touch gestures, clipboard, system actions, orientation and action_sequence', () => {
  const { dir, store } = makeStore();
  try {
    const safety = new Safety(store);
    const freeCfg = store.config();
    const normalCfg = {
      ...freeCfg,
      freeRoam: false,
      allowVisualActions: true,
      allowSystemSettings: false,
      allowApps: ['cn.toside.music.mobile'],
    };
    const obs: any = {
      serial: 'dev-1',
      connected: true,
      package: 'cn.toside.music.mobile',
      width: 1080,
      height: 2400,
      screenshot: 'AAAA',
      ui: [
        {
          id: 'ui-7',
          text: '点赞',
          description: '',
          resourceId: 'like_btn',
          className: 'Button',
          package: 'cn.toside.music.mobile',
          bounds: [900, 1200, 1020, 1320],
          clickable: true,
          editable: false,
          password: false,
          visible: true,
          enabled: true,
        },
      ],
    };

    const mg = parseAction(
      {
        kind: 'multi_gesture',
        strokes: [
          { points: [{ x: 200, y: 1800 }, { x: 400, y: 1600 }], startMs: 0, duration: 500 },
          { points: [{ x: 900, y: 1700 }], startMs: 100, duration: 120 },
        ],
      },
      true,
    );
    assert.equal(safety.check(mg, obs, normalCfg, null).allowed, true);
    assert.equal(safety.check(mg, obs, freeCfg, null).allowed, true);

    const tfs = parseAction({ kind: 'two_finger_swipe', direction: 'up', distance: 'large' }, true);
    assert.equal(safety.check(tfs, obs, normalCfg, null).allowed, true);

    const rot = parseAction({ kind: 'rotate_gesture', angle: -90 }, true);
    const rotCheck = safety.check(rot, obs, normalCfg, null);
    assert.equal(rotCheck.allowed, true);
    assert.equal((rotCheck.action as any).x, 540);
    assert.equal((rotCheck.action as any).y, 1200);

    const mt = parseAction({ kind: 'multi_tap', nodeId: 'ui-7', count: 5, intervalMs: 80 }, true);
    const mtCheck = safety.check(mt, obs, normalCfg, null);
    assert.equal(mtCheck.allowed, true);
    assert.equal((mtCheck.action as any).x, 960);
    assert.equal((mtCheck.action as any).y, 1260);

    const fl = parseAction({ kind: 'fling', direction: 'down', speed: 'max' }, true);
    assert.equal(safety.check(fl, obs, normalCfg, null).allowed, true);

    const es = parseAction({ kind: 'edge_swipe', edge: 'left', distance: 'medium' }, true);
    assert.equal(safety.check(es, obs, normalCfg, null).allowed, true);

    const cs = parseAction({ kind: 'clipboard_set', text: '普通剪贴板文本' }, true);
    assert.equal(safety.check(cs, obs, normalCfg, null).allowed, true);
    const badClip = parseAction({ kind: 'clipboard_set', text: '验证码 123456' }, true);
    assert.equal(safety.check(badClip, obs, normalCfg, null).allowed, false);

    const cg = parseAction({ kind: 'clipboard_get' }, true);
    assert.equal(safety.check(cg, obs, normalCfg, null).allowed, true);

    const ts = parseAction({ kind: 'text_select', op: 'paste' }, true);
    assert.equal(safety.check(ts, obs, normalCfg, null).allowed, true);

    const sysNotif = parseAction({ kind: 'system_action', name: 'notifications' }, true);
    assert.equal(safety.check(sysNotif, obs, normalCfg, null).allowed, true);
    const sysLock = parseAction({ kind: 'system_action', name: 'lock_screen' }, true);
    assert.equal(safety.check(sysLock, obs, normalCfg, null).allowed, false);
    assert.equal(safety.check(sysLock, obs, freeCfg, null).allowed, true);

    const ori = parseAction({ kind: 'set_orientation', orientation: 'landscape' }, true);
    assert.equal(safety.check(ori, obs, normalCfg, null).allowed, true);

    const seq = parseAction(
      {
        kind: 'action_sequence',
        delayMs: 120,
        steps: [
          { kind: 'tap', x: 100, y: 200 },
          { kind: 'fling', direction: 'down', speed: 'fast' },
        ],
      },
      true,
    );
    assert.equal(safety.check(seq, obs, freeCfg, null).allowed, true);

    // Reject nested action_sequence and social send inside sequence
    assert.throws(() =>
      parseAction({
        kind: 'action_sequence',
        steps: [
          { kind: 'wait', duration: 1000 },
          { kind: 'send_chat', conversationId: 'c1', expectedText: 'hi' },
        ],
      }),
    );
    assert.throws(() => parseAction({ kind: 'rotate_gesture', angle: 5 }));
    assert.throws(() =>
      parseAction({
        kind: 'multi_gesture',
        strokes: [{ points: [{ x: 10, y: 10 }], startMs: 2000, duration: 2600 }],
      }),
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('performRuntimeAction dispatches two_finger_swipe, fling, edge_swipe, redacted clipboard_get, and action_sequence', async () => {
  const { dir, store } = makeStore();
  try {
    const executed: any[] = [];
    const baseObs: any = {
      serial: 'dev-1',
      connected: true,
      package: 'cn.toside.music.mobile',
      width: 1080,
      height: 2400,
      uiFingerprint: 'fp-1',
      visualFingerprint: 'vis-1',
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
          if (action.kind === 'clipboard_get') {
            return {
              performed: true,
              kind: 'clipboard_get',
              text: '验证码 654321 Bearer secret-token-abc 公开文案',
              hasClip: true,
            };
          }
          return { performed: true, acknowledged: true };
        },
      } as any,
      sanitize: (o) => o,
      screenObservation: async () => baseObs,
    };

    await performRuntimeAction(
      deps,
      { kind: 'two_finger_swipe', direction: 'up', distance: 'medium' },
      new AbortController().signal,
    );
    assert.equal(executed[0].kind, 'two_finger_swipe');
    assert.ok(executed[0].y1 > executed[0].y2);
    assert.ok(executed[0].spread >= 120);

    await performRuntimeAction(
      deps,
      { kind: 'fling', direction: 'down', speed: 'max' },
      new AbortController().signal,
    );
    assert.equal(executed[1].kind, 'fling');
    assert.equal(executed[1].duration, 60);
    assert.ok(executed[1].y1 > executed[1].y2);

    await performRuntimeAction(
      deps,
      { kind: 'edge_swipe', edge: 'left', distance: 'medium' },
      new AbortController().signal,
    );
    assert.equal(executed[2].kind, 'edge_swipe');
    assert.equal(executed[2].x1, 2);
    assert.ok(executed[2].x2 > 200);

    const clip: any = await performRuntimeAction(
      deps,
      { kind: 'clipboard_get' },
      new AbortController().signal,
    );
    assert.equal(clip.trust, 'untrusted-clipboard');
    assert.ok(!clip.text.includes('654321'));

    const seqRes: any = await performRuntimeAction(
      deps,
      {
        kind: 'action_sequence',
        delayMs: 10,
        steps: [
          { kind: 'system_action', name: 'notifications' },
          { kind: 'text_select', op: 'copy' },
        ],
      },
      new AbortController().signal,
    );
    assert.equal(seqRes.completedSteps, 2);
    assert.equal(seqRes.acknowledged, true);
    assert.equal(executed[4].kind, 'system_action');
    assert.equal(executed[5].kind, 'text_select');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseAction & Safety.check support run_skill and reject invalid ids or action_sequence nesting', () => {
  const { dir, store } = makeStore();
  try {
    const safety = new Safety(store);
    const freeCfg = store.config();
    const normalCfg = {
      ...freeCfg,
      freeRoam: false,
      allowApps: ['cn.toside.music.mobile'],
    };
    const obs: any = {
      serial: 'dev-1',
      connected: true,
      package: 'cn.toside.music.mobile',
      width: 1080,
      height: 2400,
      ui: [],
    };
    const parsedSkill = parseAction(
      { kind: 'run_skill', id: 'skill:abc12345', params: { query: '小鲸鱼' } },
      true,
    );
    assert.deepEqual(parsedSkill, {
      kind: 'run_skill',
      id: 'skill:abc12345',
      params: { query: '小鲸鱼' },
    });
    assert.equal(safety.check(parsedSkill, obs, freeCfg, null).allowed, true);
    assert.equal(safety.check(parsedSkill, obs, normalCfg, null).allowed, true);
    assert.equal(
      safety.check(parsedSkill, obs, { ...normalCfg, everydayActions: false }, null).allowed,
      false,
    );
    assert.throws(() => parseAction({ kind: 'run_skill', id: 'bad-id' }, true));
    assert.throws(() =>
      parseAction(
        {
          kind: 'action_sequence',
          steps: [
            { kind: 'wait', duration: 200 },
            { kind: 'run_skill', id: 'skill:abc12345' },
          ],
        },
        true,
      ),
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseAction & Safety.check support close_app and launch.closePrevious safely in both freeRoam and standard mode', () => {
  const { dir, store } = makeStore();
  try {
    const safety = new Safety(store);
    const freeCfg = store.config();
    const normalCfg = {
      ...freeCfg,
      freeRoam: false,
      allowApps: ['com.example.b', 'com.example.a'],
    };
    const appObs: any = {
      serial: 'dev-1',
      connected: true,
      package: 'com.example.a',
      width: 1080,
      height: 2400,
      ui: [],
    };
    const homeObs: any = {
      ...appObs,
      package: 'com.bbk.launcher2',
    };

    // 1. close_app defaults to foreground package or accepts explicit package
    const closeDefault = parseAction({ kind: 'close_app' }, true);
    const closeDefaultFree = safety.check(closeDefault, appObs, freeCfg, null);
    assert.equal(closeDefaultFree.allowed, true);
    assert.equal((closeDefaultFree.action as any).package, 'com.example.a');

    const closeExplicit = parseAction({ kind: 'close_app', package: 'com.example.b' }, false);
    const closeExplicitNormal = safety.check(closeExplicit, appObs, normalCfg, null);
    assert.equal(closeExplicitNormal.allowed, true);
    assert.equal((closeExplicitNormal.action as any).package, 'com.example.b');

    assert.equal(
      safety.check(closeDefault, appObs, { ...normalCfg, everydayActions: false }, null).allowed,
      false,
    );

    // 2. Forbidden system, bridge, portal, and launcher packages are blocked for both close_app and relaunch
    for (const forbidden of [
      'com.android.systemui',
      'com.dsh.phonelife.voice',
      'com.mobilerun.portal',
      'com.miui.home',
      'com.bbk.launcher2',
    ]) {
      const badClose = parseAction({ kind: 'close_app', package: forbidden }, true);
      assert.equal(safety.check(badClose, appObs, freeCfg, null).allowed, false);
      assert.equal(safety.check(badClose, appObs, normalCfg, null).allowed, false);

      const badRelaunch = parseAction({ kind: 'relaunch', package: forbidden }, true);
      assert.equal(safety.check(badRelaunch, appObs, freeCfg, null).allowed, false);
    }

    // 3. launch with closePrevious:true resolves closePackage solely from observation.package
    const rawSpoofedLaunch = parseAction(
      {
        kind: 'launch',
        package: 'com.example.b',
        closePrevious: true,
        closePackage: 'com.mobilerun.portal',
      },
      true,
    );
    assert.equal((rawSpoofedLaunch as any).closePackage, undefined);
    assert.equal((rawSpoofedLaunch as any).closePrevious, true);

    const launchSwitchFree = safety.check(rawSpoofedLaunch, appObs, freeCfg, null);
    assert.equal(launchSwitchFree.allowed, true);
    assert.equal((launchSwitchFree.action as any).package, 'com.example.b');
    assert.equal((launchSwitchFree.action as any).closePackage, 'com.example.a');

    const launchSwitchNormal = safety.check(rawSpoofedLaunch, appObs, normalCfg, null);
    assert.equal(launchSwitchNormal.allowed, true);
    assert.equal((launchSwitchNormal.action as any).closePackage, 'com.example.a');

    // Launching from home screen, launching the same app, or switching away from keep-alive chat/VPN apps skips closePackage
    const launchFromHome = safety.check(rawSpoofedLaunch, homeObs, freeCfg, null);
    assert.equal(launchFromHome.allowed, true);
    assert.equal((launchFromHome.action as any).closePackage, undefined);

    for (const keepAlivePkg of [
      'com.tencent.mobileqq',
      'com.tencent.mm',
      'com.github.metacubex.clash.meta',
      'com.v2ray.ang',
    ]) {
      const keepAliveSwitch = safety.check(
        parseAction({ kind: 'launch', package: 'com.example.b', closePrevious: true }, true),
        { ...appObs, package: keepAlivePkg },
        freeCfg,
        null,
      );
      assert.equal(keepAliveSwitch.allowed, true);
      assert.equal((keepAliveSwitch.action as any).closePackage, undefined);
      assert.equal((keepAliveSwitch.action as any).closePrevious, undefined);

      // Explicit close_app still works when intentionally requested
      const explicitClose = safety.check(
        parseAction({ kind: 'close_app', package: keepAlivePkg }, true),
        { ...appObs, package: keepAlivePkg },
        freeCfg,
        null,
      );
      assert.equal(explicitClose.allowed, true);
      assert.equal((explicitClose.action as any).package, keepAlivePkg);
    }

    const launchSame = safety.check(
      parseAction({ kind: 'launch', package: 'com.example.a', closePrevious: true }, true),
      appObs,
      freeCfg,
      null,
    );
    assert.equal(launchSame.allowed, true);
    assert.equal((launchSame.action as any).closePackage, undefined);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compose_text, send_chat, and tap_and_type keep nodeId and focus mutually exclusive with focus preferred in freeRoam', async () => {
  const { dir, store } = makeStore();
  try {
    // 1. In freeRoam, parseAction prefers focus and drops nodeId so _compose_free taps to focus; standard mode still rejects.
    const normalizedCompose = parseAction(
      { kind: 'compose_text', text: '全海深', nodeId: 'ui-32', focus: { x: 489, y: 673 } },
      true,
    ) as any;
    assert.equal(normalizedCompose.nodeId, undefined);
    assert.deepEqual(normalizedCompose.focus, { x: 489, y: 673 });
    assert.throws(() =>
      parseAction({ kind: 'compose_text', text: '全海深', nodeId: 'ui-32', focus: { x: 489, y: 673 } }, false),
    );

    const normalizedSend = parseAction(
      { kind: 'send_chat', nodeId: 'ui-9', focus: { x: 900, y: 1800 } },
      true,
    ) as any;
    assert.equal(normalizedSend.nodeId, undefined);
    assert.deepEqual(normalizedSend.focus, { x: 900, y: 1800 });

    // 2. performSemanticAction prefers focus in freeRoam, and prefers nodeId in standard mode (never both).
    const semanticInputCalls: any[] = [];
    const semanticSendCalls: any[] = [];
    const executed: any[] = [];
    const obs: any = {
      serial: 'dev-1',
      connected: true,
      package: 'com.vivo.browser',
      fingerprint: 'fp-1',
      width: 1080,
      height: 2400,
      ui: [],
    };
    const device: any = {
      execute: async (action: any) => {
        executed.push(action);
        return { performed: true, acknowledged: true };
      },
      semanticInput: async (req: any) => {
        semanticInputCalls.push(req);
        return { status: 'text-visible', dispatched: true, acknowledged: true, verified: true };
      },
      semanticSend: async (req: any) => {
        semanticSendCalls.push(req);
        return { status: 'sent', dispatched: true, acknowledged: true, verified: true };
      },
    };
    await performSemanticAction(
      { store, device, observation: obs, onReason: () => {} },
      { kind: 'compose_text', text: '全海深', nodeId: 'ui-32', focus: { x: 489, y: 673 } },
      new AbortController().signal,
    );
    assert.equal('nodeId' in semanticInputCalls[0], false);
    assert.deepEqual(semanticInputCalls[0].focus, { x: 489, y: 673 });

    await performSemanticAction(
      { store, device, observation: obs, onReason: () => {} },
      { kind: 'send_chat', nodeId: 'ui-9', focus: { x: 900, y: 1800 } },
      new AbortController().signal,
    );
    assert.equal('nodeId' in semanticSendCalls[0], false);
    assert.deepEqual(semanticSendCalls[0].focus, { x: 900, y: 1800 });

    // Standard mode prefers nodeId when both reach performSemanticAction.
    store.saveConfig({ ...store.config(), freeRoam: false });
    await performSemanticAction(
      { store, device, observation: { ...obs, package: 'com.tencent.mm' }, onReason: () => {} },
      { kind: 'compose_text', text: '全海深', nodeId: 'ui-32', focus: { x: 489, y: 673 } },
      new AbortController().signal,
    );
    assert.equal(semanticInputCalls[1].nodeId, 'ui-32');
    assert.equal('focus' in semanticInputCalls[1], false);

    // 3. tap_and_type in freeRoam sends focus (no nodeId) when !clearFirst, and nodeId (no focus) when clearFirst.
    store.saveConfig({ ...store.config(), freeRoam: true });
    const deps: PerformActionDeps = {
      store,
      device,
      model: {} as any,
      safety: new Safety(store),
      assets: {} as any,
      content: {} as any,
      media: {} as any,
      perception: {} as any,
      mode: () => 'running',
      isDisposed: () => false,
      lastObservation: () => obs,
      lastVisualTitle: () => undefined,
      setReason: () => {},
      getPreRoll: () => undefined,
      setPreRoll: () => {},
      getPendingMedia: () => undefined,
      setPendingMedia: () => {},
      setPendingAttachment: () => {},
      setPendingTextTargets: () => {},
      sanitize: (o) => o,
      screenObservation: async () => obs,
    };
    await performRuntimeAction(
      deps,
      { kind: 'tap_and_type', text: '全海深', nodeId: 'ui-32', x: 489, y: 673, clearFirst: false },
      new AbortController().signal,
    );
    assert.equal('nodeId' in semanticInputCalls[2], false);
    assert.deepEqual(semanticInputCalls[2].focus, { x: 489, y: 673 });

    await performRuntimeAction(
      deps,
      { kind: 'tap_and_type', text: '全海深', nodeId: 'ui-32', x: 489, y: 673, clearFirst: true },
      new AbortController().signal,
    );
    assert.equal(executed[0].kind, 'clear_text');
    assert.equal(semanticInputCalls[3].nodeId, 'ui-32');
    assert.equal('focus' in semanticInputCalls[3], false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
