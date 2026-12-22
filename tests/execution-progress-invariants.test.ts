import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutionProgress } from '../src/execution-progress.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Action, type Observation, type UiNode } from '../src/types.js';
import type { TargetResolution } from '../src/screen-types.js';

function withProgress(run: (progress: ExecutionProgress, store: Store) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'phone-exec-progress-invariants-'));
  const store = new Store(dir);
  store.saveConfig({
    ...structuredClone(defaultConfig),
    serial: 'FIXTURE',
    dataConsent: true,
    dedicatedDeviceConfirmed: true,
    freeRoam: false,
  });
  try {
    run(new ExecutionProgress(store), store);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function obs(over: Partial<Observation> = {}): Observation {
  const at = new Date().toISOString();
  return {
    serial: 'FIXTURE',
    connected: true,
    package: 'com.example.shop',
    battery: 88,
    temperature: 28,
    width: 1080,
    height: 2400,
    observedAt: at,
    fingerprint: 'fp-1',
    visualFingerprint: 'vis-1',
    ui: [],
    ...over,
  };
}

function resolutionFor(label: string, bounds: [number, number, number, number]): TargetResolution {
  const at = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 60000).toISOString();
  const cx = Math.floor((bounds[0] + bounds[2]) / 2);
  const cy = Math.floor((bounds[1] + bounds[3]) / 2);
  const candidate: NonNullable<TargetResolution['candidate']> = {
    id: 'cand-1',
    description: label,
    boundsPx: bounds,
    anchorBoundsPx: bounds,
    pointPx: { x: cx, y: cy },
    windowId: '1',
    role: 'button',
    labels: [label],
    sources: ['accessibility'],
    confidenceInfo: [],
    visible: true,
    enabled: true,
    clickable: true,
    diagnostics: [],
  };
  return {
    id: 'res-1',
    status: 'resolved',
    observationId: 'obs-1',
    deviceId: 'FIXTURE',
    appId: 'com.example.shop',
    windowId: '1',
    windowFingerprint: 'win-1',
    description: label,
    intent: { description: label },
    candidate,
    candidates: [candidate],
    diagnostics: [],
    resolvedAt: at,
    expiresAt,
    elapsedMs: 1,
  };
}

test('property: unknown non-idempotent semantic payment/delete/install cannot replay via nodeId, long_press, or edited memo', () => {
  for (const label of ['立即付款', '永久删除', '安装应用', '确认授权']) {
    withProgress((progress) => {
      const bounds: [number, number, number, number] = [100, 1800, 980, 1960];
      const payNode: UiNode = {
        id: 'pay-btn',
        text: label,
        description: '',
        resourceId: 'btn_action',
        className: 'Button',
        package: 'com.example.shop',
        bounds,
        clickable: true,
        editable: false,
        password: false,
      };
      const memoNode: UiNode = {
        id: 'memo',
        text: '初始备注',
        description: '',
        resourceId: 'memo_input',
        className: 'EditText',
        package: 'com.example.shop',
        bounds: [100, 1200, 980, 1320],
        clickable: true,
        editable: true,
        password: false,
      };
      const before = obs({ ui: [payNode, memoNode] });
      const res = resolutionFor(label, bounds);
      const firstAction: Action = { kind: 'tap', target: res.intent, x: 540, y: 1880 };
      const attempt = progress.begin(firstAction, before, 1, null, label, 'accessibility', res);
      progress.dispatch(attempt.id);

      // Even if an unrelated editable memo field changes, replay must stay blocked across tap/nodeId/long_press.
      const after = obs({
        fingerprint: 'fp-2',
        ui: [payNode, { ...memoNode, text: '变化后的备注文本' }],
      });
      const replays: Action[] = [
        { kind: 'tap', nodeId: 'pay-btn' },
        { kind: 'long_press', x: 540, y: 1880, duration: 800 },
        { kind: 'long_press', nodeId: 'pay-btn', duration: 800 },
        { kind: 'tap', x: 540, y: 1880 },
      ];
      for (const replay of replays) {
        const verdict = progress.assess(replay, after, 'legacy');
        assert.equal(
          verdict.allowed,
          false,
          `${label} must block replay via ${JSON.stringify(replay)}`,
        );
        assert.equal(verdict.kind, 'uncertain-repeat');
      }
    });
  }
});

test('observe rejects bare controller verified:true on tap/send_chat and never matches undefined===undefined echo', () => {
  withProgress((progress) => {
    const before = obs({
      package: 'com.tencent.mm',
      ui: [
        {
          id: 'ed-other',
          text: '你好',
          description: '',
          resourceId: '',
          className: 'EditText',
          package: 'com.tencent.mm',
          bounds: [50, 200, 900, 300],
          clickable: true,
          editable: true,
          password: false,
        },
      ],
    });

    // Bare { acknowledged: true, verified: true } on send_chat without sendUiVisible must stay unknown.
    const sendAttempt = progress.begin(
      { kind: 'send_chat', conversationId: 'chat-1', expectedText: '你好' },
      before,
      1,
      null,
      '发送',
    );
    progress.dispatch(sendAttempt.id);
    progress.acknowledge(sendAttempt.id, { acknowledged: true, dispatched: true });
    const observedSend = progress.observe(sendAttempt.id, before, before, {
      acknowledged: true,
      verified: true,
    });
    assert.equal(observedSend.stage, 'ACKNOWLEDGED_OUTCOME_UNKNOWN');

    // compose_text with no matched node (targetNodeId & targetResourceId both undefined) must not verify via undefined===undefined.
    const composeAttempt = progress.begin(
      { kind: 'compose_text', text: '你好' },
      obs({ package: 'com.tencent.mm', ui: [] }),
      2,
      null,
      '输入',
    );
    progress.dispatch(composeAttempt.id);
    progress.acknowledge(composeAttempt.id, { acknowledged: true, dispatched: true });
    const afterWithUndefinedId = obs({
      package: 'com.tencent.mm',
      ui: [
        {
          id: 'other-editor',
          text: '你好',
          description: '',
          resourceId: undefined as unknown as string,
          className: 'EditText',
          package: 'com.tencent.mm',
          bounds: [50, 200, 900, 300],
          clickable: true,
          editable: true,
          password: false,
        },
      ],
    });
    const observedCompose = progress.observe(composeAttempt.id, before, afterWithUndefinedId, {
      acknowledged: true,
    });
    assert.equal(observedCompose.stage, 'ACKNOWLEDGED_OUTCOME_UNKNOWN');
  });
});

test('shelving invariants: NOT_DISPATCHED never shelves, expired shelf reopens cleanly on drifted point, and distant same-label buttons stay distinct', () => {
  withProgress((progress, store) => {
    const topBtn: UiNode = {
      id: 'item-top',
      text: '详情',
      description: '',
      resourceId: 'list:detail',
      className: 'Button',
      package: 'com.example.shop',
      bounds: [800, 200, 1020, 300],
      clickable: true,
      editable: false,
      password: false,
    };
    const bottomBtn: UiNode = {
      id: 'item-bottom',
      text: '详情',
      description: '',
      resourceId: 'list:detail',
      className: 'Button',
      package: 'com.example.shop',
      bounds: [800, 1700, 1020, 1800],
      clickable: true,
      editable: false,
      password: false,
    };
    const frame = obs({ ui: [topBtn, bottomBtn] });

    // 1. Repeated NOT_DISPATCHED attempts must not trigger shelving.
    for (let i = 1; i <= 3; i++) {
      const a = progress.begin({ kind: 'tap', nodeId: 'item-top' }, frame, i, null, '点详情');
      progress.dispatch(a.id);
      progress.fail(a.id, Object.assign(new Error('disconnected'), { code: 'DEVICE_NOT_CONNECTED' }));
    }
    assert.equal(progress.assess({ kind: 'tap', nodeId: 'item-top' }, frame).allowed, true);
    assert.equal(progress.blockedMethods().length, 0);

    // 2. Two real acknowledged no-progress attempts on topBtn shelve topBtn, NOT distant bottomBtn.
    for (let i = 4; i <= 5; i++) {
      const a = progress.begin({ kind: 'tap', nodeId: 'item-top' }, frame, i, null, '点顶部详情');
      progress.dispatch(a.id);
      progress.acknowledge(a.id, { acknowledged: true, dispatched: true });
      progress.observe(a.id, frame, frame, { acknowledged: true });
    }
    assert.equal(progress.assess({ kind: 'tap', nodeId: 'item-top' }, frame).allowed, false);
    assert.equal(
      progress.assess({ kind: 'tap', nodeId: 'item-bottom' }, frame).allowed,
      true,
      'distant same-label button must not be shelved by top button failures',
    );

    // 3. Expired shelf with slightly drifted coordinate point reopens cleanly for a fresh trial.
    const canvas = obs({ ui: [] });
    for (let i = 6; i <= 7; i++) {
      const a = progress.begin({ kind: 'tap', x: 500, y: 900 }, canvas, i, null, '画布点位', 'coordinate');
      progress.dispatch(a.id);
      progress.acknowledge(a.id, { acknowledged: true, dispatched: true });
      progress.observe(a.id, canvas, canvas, { acknowledged: true });
    }
    assert.equal(progress.assess({ kind: 'tap', x: 500, y: 900 }, canvas, 'coordinate').allowed, false);

    // Expire the blocked shelf entry and force a distinct key via slight coordinate drift.
    const blocks = progress.blockedMethods().map((b) => ({
      ...b,
      retryAt: new Date(Date.now() - 1000).toISOString(),
    }));
    store.set('executionBlockedMethods', blocks);
    const reopened = progress.assess({ kind: 'tap', x: 530, y: 900 }, canvas, 'coordinate');
    assert.equal(reopened.allowed, true, 'expired shelf must grant a fresh trial even when point drifts slightly');
  });
});

test('acknowledge handles contradictory receipts fail-closed and freeRoam preserves verified existing draft; fail() respects VERIFIED', () => {
  withProgress((progress, store) => {
    const frame = obs();
    const a1 = progress.begin({ kind: 'send_chat', conversationId: 'c1', expectedText: 'hi' }, frame, 1, null, '发消息');
    progress.dispatch(a1.id);
    const ack1 = progress.acknowledge(a1.id, { dispatched: false, acknowledged: true });
    assert.equal(ack1.stage, 'DISPATCH_OUTCOME_UNKNOWN');
    assert.equal(ack1.dispatched, null);

    // Verified existing draft in freeRoam must keep VERIFIED stage and not be overwritten by fail().
    store.saveConfig({ ...store.config(), freeRoam: true });
    const a2 = progress.begin({ kind: 'compose_text', text: '草稿' }, frame, 2, null, '填字');
    const draftResult = {
      source: 'phone-life-visible-editor',
      status: 'already-present',
      dispatched: false,
      acknowledged: false,
      verified: true,
      sent: false,
      execution: {
        phase: 'not-dispatched',
        inputAcknowledged: false,
        textAttempted: false,
        focusAttempted: false,
        postObservationAvailable: true,
        verified: true,
      },
    };
    const ack2 = progress.acknowledge(a2.id, draftResult);
    assert.equal(ack2.stage, 'VERIFIED');
    const afterFail = progress.fail(a2.id, Object.assign(new Error('late error'), { code: 'DEVICE_NOT_CONNECTED', dispatched: false }));
    assert.equal(afterFail.stage, 'VERIFIED');
  });
});

test('observe refuses to verify or mark navigation progress from disconnected, cross-device, or non-current observations', () => {
  withProgress((progress) => {
    const before = obs({ package: 'com.example.a' });
    const cases: Array<{ name: string; after: Observation }> = [
      { name: 'disconnected', after: obs({ package: 'com.example.target', connected: false }) },
      { name: 'wrong-serial', after: obs({ package: 'com.example.target', serial: 'OTHER' }) },
      {
        name: 'stale-screen',
        after: obs({
          package: 'com.example.target',
          screen: {
            protocolVersion: 1,
            observationId: 'obs-old',
            windowId: '1',
            windowFingerprint: 'w',
            structureFingerprint: 't',
            activity: 'Main',
            geometry: {
              width: 1080,
              height: 2400,
              rotation: 0,
              displayId: 0,
              insets: { left: 0, top: 0, right: 0, bottom: 0, known: true },
              safeBounds: [0, 0, 1080, 2400],
            },
            windows: [],
            tree: { source: 'accessibility', status: 'complete', capturedAt: before.observedAt, elapsedMs: 1, passwordEvidence: 'negative' },
            protection: { secureWindow: false, secureEvidence: 'system', passwordEvidence: 'negative' },
            diagnostics: [],
            expiresAt: before.observedAt,
            current: false,
          },
        }),
      },
    ];
    for (const c of cases) {
      const a = progress.begin({ kind: 'launch', package: 'com.example.target' }, before, 1, null, '打开目标');
      progress.dispatch(a.id);
      progress.acknowledge(a.id, { acknowledged: true, dispatched: true });
      const res = progress.observe(a.id, before, c.after, { acknowledged: true });
      assert.equal(res.stage, 'ACKNOWLEDGED_OUTCOME_UNKNOWN', `${c.name} must not verify launch`);
      assert.equal(res.progress, 'unknown', `${c.name} must not record navigation progress`);
    }
  });
});

test('unknown free-mode send_chat without conversationId does not block different messages in other chats', () => {
  withProgress((progress) => {
    const chatA = obs({
      package: 'com.tencent.mm',
      ui: [
        {
          id: 'h',
          text: '朋友甲',
          description: '',
          resourceId: 'obf_1',
          className: 'TextView',
          package: 'com.tencent.mm',
          bounds: [200, 60, 500, 120],
          clickable: false,
          editable: false,
          password: false,
        },
      ],
    });
    const chatB = obs({
      package: 'com.tencent.mm',
      ui: [
        {
          id: 'h',
          text: '朋友乙',
          description: '',
          resourceId: 'obf_1',
          className: 'TextView',
          package: 'com.tencent.mm',
          bounds: [200, 60, 500, 120],
          clickable: false,
          editable: false,
          password: false,
        },
      ],
    });
    const legacyFreeSend = progress.begin(
      { kind: 'send_chat', expectedText: '给甲的消息' },
      chatA,
      1,
      null,
      '自由模式发送',
    );
    progress.dispatch(legacyFreeSend.id);
    progress.acknowledge(legacyFreeSend.id, { acknowledged: true, dispatched: true });

    const sendToB = progress.assess(
      { kind: 'send_chat', conversationId: 'chat-b', expectedText: '给乙的另一条消息' },
      chatB,
    );
    assert.equal(sendToB.allowed, true);
  });
});
