import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Safety } from '../src/safety.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Action, type Config, type Observation, type UiNode } from '../src/types.js';
import type { TargetResolution } from '../src/screen-types.js';

function createRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function int(rng: () => number, min: number, max: number) {
  return min + Math.floor(rng() * (max - min + 1));
}

function withSafety(run: (safety: Safety, store: Store) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'phone-safety-invariants-'));
  const store = new Store(dir);
  try {
    run(new Safety(store), store);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function baseConfig(over: Partial<Config> = {}): Config {
  return {
    ...structuredClone(defaultConfig),
    serial: 'FIXTURE',
    dataConsent: true,
    dedicatedDeviceConfirmed: true,
    freeRoam: false,
    everydayActions: true,
    allowVisualActions: true,
    allowAutoMessages: false,
    allowDestructiveActions: false,
    allowAppInstalls: false,
    allowSystemSettings: false,
    allowPurchases: false,
    allowApps: ['com.allowed.app'],
    denyApps: [],
    sensitiveApps: [],
    ...over,
  };
}

function baseObs(over: Partial<Observation> = {}): Observation {
  return {
    serial: 'FIXTURE',
    connected: true,
    package: 'com.allowed.app',
    battery: 85,
    temperature: 28,
    width: 1080,
    height: 2400,
    observedAt: new Date().toISOString(),
    fingerprint: 'fp-1',
    screenshot: 'synthetic-png',
    ui: [],
    ...over,
  };
}

test('property: out-of-scope app approval never masks payment, destructive, install, credential, or out-of-bounds checks', () => {
  withSafety((safety, store) => {
    const rng = createRng(20261208);
    const riskyNodes: Array<{ node: UiNode; expectHardDeny: boolean; expectedRisk?: string }> = [
      {
        node: {
          id: 'pay-btn',
          text: '立即支付 999 元',
          description: '',
          resourceId: 'btn_pay',
          className: 'Button',
          package: 'com.shop.unknown',
          bounds: [100, 1800, 980, 1950],
          clickable: true,
          editable: false,
          password: false,
        },
        expectHardDeny: false,
        expectedRisk: '支付/金钱操作',
      },
      {
        node: {
          id: 'del-btn',
          text: '永久删除账号',
          description: '',
          resourceId: 'btn_delete',
          className: 'Button',
          package: 'com.shop.unknown',
          bounds: [100, 1600, 980, 1750],
          clickable: true,
          editable: false,
          password: false,
        },
        expectHardDeny: false,
        expectedRisk: '高风险操作',
      },
      {
        node: {
          id: 'install-btn',
          text: '立即安装',
          description: '',
          resourceId: 'btn_install',
          className: 'Button',
          package: 'com.shop.unknown',
          bounds: [100, 1400, 980, 1550],
          clickable: true,
          editable: false,
          password: false,
        },
        expectHardDeny: true,
      },
      {
        node: {
          id: 'send-btn',
          text: '发送',
          description: '',
          resourceId: 'btn_send',
          className: 'Button',
          package: 'com.shop.unknown',
          bounds: [100, 1200, 980, 1350],
          clickable: true,
          editable: false,
          password: false,
        },
        expectHardDeny: false,
        expectedRisk: '发送消息',
      },
    ];

    for (let i = 0; i < 60; i++) {
      const sample = riskyNodes[i % riskyNodes.length];
      const pkg = `com.unlisted.app${i}`;
      const c = baseConfig({ allowApps: ['com.allowed.app'] });
      const o = baseObs({ package: pkg, fingerprint: `fp-out-${i}`, ui: [sample.node] });
      const action: Action =
        rng() < 0.5
          ? { kind: 'tap', nodeId: sample.node.id }
          : {
              kind: 'tap',
              x: int(rng, sample.node.bounds[0], sample.node.bounds[2]),
              y: int(rng, sample.node.bounds[1], sample.node.bounds[3]),
            };

      const v = safety.check(action, o, c, null, true);
      assert.equal(v.allowed, false);
      if (sample.expectHardDeny) {
        assert.equal(v.approval, undefined, 'hard-denied action must not request scope approval');
      } else {
        assert.ok(v.approval, 'high-risk action must produce its own risk approval');
        assert.notEqual(v.approval.risk, '应用准入');
        assert.equal(v.approval.risk, sample.expectedRisk);
      }
    }

    // Even if an '应用准入' approval exists, consume() must refuse if the action now hits a high-risk target.
    const c = baseConfig({ allowApps: ['com.allowed.app'] });
    const normalNode: UiNode = {
      id: 'btn-1',
      text: '下一步',
      description: '',
      resourceId: 'next',
      className: 'Button',
      package: 'com.unlisted.shop',
      bounds: [200, 800, 600, 920],
      clickable: true,
      editable: false,
      password: false,
    };
    const o = baseObs({ package: 'com.unlisted.shop', ui: [normalNode] });
    const scopeReq = safety.check({ kind: 'tap', nodeId: 'btn-1' }, o, c, null, true);
    assert.equal(scopeReq.approval?.risk, '应用准入');
    const approved = safety.approve(scopeReq.approval!.id, true);

    const mutatedObs = baseObs({
      package: 'com.unlisted.shop',
      fingerprint: o.fingerprint,
      ui: [{ ...normalNode, text: '立即支付 999 元' }],
    });
    assert.throws(
      () => safety.consume(approved, mutatedObs, c, null),
      /批准的应用准入不含当前高风险操作/,
    );
    assert.notEqual(store.approvals().find((x) => x.id === approved.id)?.status, 'consumed');
  });
});

test('property: nested benign child inside risky parent never bypasses coordinate tap or credential checks', () => {
  withSafety((safety) => {
    const rng = createRng(424242);
    const parentCases: Array<{
      text: string;
      resourceId: string;
      password?: boolean;
      expectApproval: boolean;
    }> = [
      { text: '立即支付', resourceId: 'pay_container', expectApproval: true },
      { text: '确认删除', resourceId: 'delete_wrap', expectApproval: true },
      { text: '发送', resourceId: 'send_wrap', expectApproval: true },
      { text: '安装应用', resourceId: 'install_wrap', expectApproval: false },
      { text: '', resourceId: '', password: true, expectApproval: false },
    ];
    const benignChildTexts = ['¥99', '100', 'OK', '>', 'icon'];

    for (let i = 0; i < 80; i++) {
      const parentSpec = parentCases[i % parentCases.length];
      const px1 = int(rng, 20, 300);
      const py1 = int(rng, 100, 1600);
      const px2 = px1 + int(rng, 220, 600);
      const py2 = py1 + int(rng, 100, 220);

      const cx1 = int(rng, px1 + 10, px2 - 80);
      const cy1 = int(rng, py1 + 10, py2 - 40);
      const cx2 = cx1 + int(rng, 40, Math.min(70, px2 - cx1));
      const cy2 = cy1 + int(rng, 20, Math.min(35, py2 - cy1));

      const tapX = int(rng, cx1, cx2);
      const tapY = int(rng, cy1, cy2);

      const parent: UiNode = {
        id: 'parent',
        text: parentSpec.text,
        description: '',
        resourceId: parentSpec.resourceId,
        className: 'LinearLayout',
        package: 'com.allowed.app',
        bounds: [px1, py1, px2, py2],
        clickable: !parentSpec.password,
        editable: false,
        password: Boolean(parentSpec.password),
      };
      const child: UiNode = {
        id: 'child',
        text: benignChildTexts[i % benignChildTexts.length],
        description: '',
        resourceId: 'label',
        className: 'TextView',
        package: 'com.allowed.app',
        bounds: [cx1, cy1, cx2, cy2],
        clickable: false,
        editable: false,
        password: false,
      };
      const o = baseObs({ ui: [parent, child] });
      const c = baseConfig();
      const v = safety.check({ kind: 'tap', x: tapX, y: tapY }, o, c, null, true);
      assert.equal(v.allowed, false, `iteration ${i} must never auto-allow nested risky tap`);
      if (!parentSpec.expectApproval) {
        assert.equal(v.approval, undefined);
      }
    }
  });
});

test('consume rejects protected sensitive observation even without password UI nodes', () => {
  withSafety((safety) => {
    const c = baseConfig();
    const payNode: UiNode = {
      id: 'pay-1',
      text: '确认付款',
      description: '',
      resourceId: 'pay',
      className: 'Button',
      package: 'com.allowed.app',
      bounds: [100, 1000, 600, 1120],
      clickable: true,
      editable: false,
      password: false,
    };
    const o = baseObs({ ui: [payNode] });
    const req = safety.check({ kind: 'tap', nodeId: 'pay-1' }, o, c, null, true);
    assert.ok(req.approval);
    const approved = safety.approve(req.approval.id, true);

    assert.throws(
      () => safety.consume(approved, { ...o, sensitive: true }, c, null),
      /需要人工接管/,
    );
  });
});

test('property: third-party packages containing settings/packageinstaller/systemui never bypass allowApps or sensitiveApps', () => {
  withSafety((safety) => {
    const c = baseConfig({
      allowSystemSettings: true,
      allowAppInstalls: true,
      allowApps: ['com.allowed.app'],
      sensitiveApps: ['com.bank.settings', 'com.wallet.packageinstaller'],
    });
    const fakePackages = [
      'com.bank.settings',
      'com.thirdparty.mysettings',
      'org.evil.systemui.helper',
      'com.wallet.packageinstaller',
      'io.fake.permissioncontroller',
      'com.android.settings.fake',
    ];
    for (const pkg of fakePackages) {
      assert.equal(safety.canObserve(pkg, c), false, `${pkg} must not bypass allowApps`);
    }
    assert.equal(safety.isSensitive('com.bank.settings', c), true);
    assert.equal(safety.isSensitive('com.wallet.packageinstaller', c), true);

    // Genuine system packages remain allowed when enabled.
    for (const pkg of [
      'com.android.settings',
      'com.android.systemui',
      'com.android.packageinstaller',
      'com.google.android.packageinstaller',
      'com.google.android.permissioncontroller',
    ]) {
      assert.equal(safety.canObserve(pkg, c), true, `${pkg} should remain observable`);
    }
  });
});

test('property: every allowed tap or long_press produces finite in-screen integer coordinates in normal and freeRoam modes', () => {
  withSafety((safety) => {
    const rng = createRng(998877);
    const at = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 60000).toISOString();
    const resolution: TargetResolution = {
      id: 'res-1',
      status: 'resolved',
      observationId: 'obs-1',
      deviceId: 'FIXTURE',
      appId: 'com.allowed.app',
      windowId: '1',
      windowFingerprint: 'w-1',
      description: '按钮',
      intent: { description: '按钮' },
      candidate: {
        id: 'c-1',
        description: '按钮',
        boundsPx: [100, 100, 300, 200],
        anchorBoundsPx: [100, 100, 300, 200],
        pointPx: { x: 200, y: 150 },
        windowId: '1',
        role: 'button',
        labels: ['按钮'],
        sources: ['accessibility'],
        confidenceInfo: [],
        visible: true,
        enabled: true,
        clickable: true,
        diagnostics: [],
      },
      candidates: [],
      diagnostics: [],
      resolvedAt: at,
      expiresAt,
      elapsedMs: 1,
    };

    for (const freeRoam of [false, true]) {
      const c = baseConfig({ freeRoam });
      // Zero-size screen must be refused even in freeRoam.
      const zeroObs = baseObs({ width: 0, height: 0 });
      assert.equal(safety.check({ kind: 'tap', x: 10, y: 10 }, zeroObs, c, null, false).allowed, false);

      // Node with resolution but missing x/y must never yield NaN in freeRoam.
      const node: UiNode = {
        id: 'ui-1',
        text: '继续',
        description: '',
        resourceId: 'btn',
        className: 'Button',
        package: 'com.allowed.app',
        bounds: [100, 100, 300, 200],
        clickable: true,
        editable: false,
        password: false,
      };
      const withRes = safety.check({ kind: 'tap', nodeId: 'ui-1' }, baseObs({ ui: [node] }), c, null, false, resolution);
      if (withRes.allowed) {
        assert.equal(withRes.action?.kind, 'tap');
        assert.ok(Number.isInteger(withRes.action.x) && Number.isInteger(withRes.action.y));
        assert.ok(withRes.action.x! >= 0 && withRes.action.x! < 1080);
        assert.ok(withRes.action.y! >= 0 && withRes.action.y! < 2400);
      }

      // Randomized off-screen, degenerate, and valid node bounds.
      for (let i = 0; i < 100; i++) {
        const b: [number, number, number, number] = [
          int(rng, -500, 1500),
          int(rng, -500, 2900),
          int(rng, -500, 1500),
          int(rng, -500, 2900),
        ];
        const o = baseObs({ ui: [{ ...node, bounds: b }] });
        const v = safety.check({ kind: 'tap', nodeId: 'ui-1' }, o, c, null, false);
        if (v.allowed) {
          assert.equal(v.action?.kind, 'tap');
          const { x, y } = v.action;
          assert.ok(Number.isInteger(x) && Number.isInteger(y), `non-integer coords (${x}, ${y})`);
          assert.ok(x! >= 0 && x! < o.width && y! >= 0 && y! < o.height, `out-of-bounds (${x}, ${y})`);
          if (!freeRoam) {
            assert.ok(b[2] > b[0] && b[3] > b[1], 'normal mode must reject degenerate bounds');
          }
        }
      }
    }
  });
});

test('open_url blocks market:// links when allowAppInstalls is disabled and gates non-everyday launches', () => {
  withSafety((safety) => {
    const o = baseObs();
    const noInstall = baseConfig({ allowAppInstalls: false });
    const market = safety.check(
      { kind: 'open_url', url: 'market://details?id=com.example.app' },
      o,
      noInstall,
      null,
      true,
    );
    assert.equal(market.allowed, false);
    assert.equal(market.approval, undefined);

    const withInstall = baseConfig({ allowAppInstalls: true });
    assert.equal(
      safety.check({ kind: 'open_url', url: 'market://details?id=com.example.app' }, o, withInstall, null, false)
        .allowed,
      true,
    );

    const noEveryday = baseConfig({ everydayActions: false });
    const web = safety.check({ kind: 'open_url', url: 'https://example.com' }, o, noEveryday, null, false);
    assert.equal(web.allowed, false);
    assert.equal(web.requiresConfirmation, true);
  });
});
