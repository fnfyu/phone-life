import * as settingsDraft from '../src/settings-draft.js';
import * as toggle from '../src/toggle.js';
import * as dashboard from '../src/life-dashboard.js';
import * as clientStyles from '../src/client-styles.js';
import { defaultConfig } from '../src/types.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');
const source = readFileSync('src/client.tsx', 'utf8');
const code = ts.transpileModule(source, {
  fileName: 'client.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText;
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6m0AAAAASUVORK5CYII=';
const referenceId = '11111111-1111-4111-8111-111111111111';

function harness(overrides: Record<string, any> = {}) {
  let slots: any[] = [];
  const mainSlots = slots;
  const panelSlots: any[] = [];
  let cursor = 0;
  let pending: { slot: any; callback: () => any }[] = [];
  let tree: any;
  let disposed = false;
  const calls: { method: string; payload: any }[] = [];
  const lateUpdates: number[] = [];

  const config: any = {
    ...structuredClone(defaultConfig),
    companionName: 'fixture',
    companionRole: 'companion',
    personality: '',
    roleCard: '',
    serial: 'fixture',
    adbPath: '',
    pythonPath: '',
    dataConsent: true,
    dedicatedDeviceConfirmed: true,
    everydayActions: true,
    allowApps: [],
    denyApps: [],
    sensitiveApps: [],
    allowVoice: true,
    allowAppInstalls: false,
    allowPurchases: false,
    allowAutoMessages: false,
    models: { planning: null, vision: null, summary: null },
    budget: { requests: 100, inputTokens: 100000, outputTokens: 10000, cny: null },
    ...overrides.config,
  };

  const values: any = {
    state: {
      mode: 'paused',
      phase: 'paused',
      reason: 'fixture',
      version: 'fixture-version',
      plans: [],
      mediaSessions: [],
      usage: { requests: 0, input: 0, output: 0, cost: 0, unknown: 0 },
      ...overrides.state,
    },
    config,
    models: [],
    journal: [],
    history: [],
    approvals: [],
    'vision-config': {
      config: { enabled: false, endpoint: '', model: '', apiKeyEnv: 'fixture', timeoutMs: 1000 },
      capability: 'unknown',
    },
    'bridge-status': { status: 'unavailable', completed: false },
    ...overrides.values,
  };

  const hooks = {
    ...React,
    useState(initial: any) {
      const i = cursor++;
      if (!slots[i]) {
        slots[i] = { kind: 'state', value: typeof initial === 'function' ? initial() : initial };
      }
      const slot = slots[i];
      return [
        slot.value,
        (value: any) => {
          if (disposed) lateUpdates.push(i);
          slot.value = typeof value === 'function' ? value(slot.value) : value;
        },
      ];
    },
    useRef(initial: any) {
      const i = cursor++;
      return (slots[i] ??= { kind: 'ref', current: initial });
    },
    useMemo(factory: () => any, deps?: any[]) {
      const i = cursor++;
      const slot = (slots[i] ??= { kind: 'memo' });
      if (!slot.deps || !deps || deps.some((v, idx) => !Object.is(v, slot.deps[idx]))) {
        slot.deps = deps;
        slot.value = factory();
      }
      return slot.value;
    },
    useEffect(callback: () => any, deps?: any[]) {
      const i = cursor++;
      const slot = (slots[i] ??= { kind: 'effect' });
      if (!slot.deps || !deps || deps.some((value, index) => !Object.is(value, slot.deps[index]))) {
        slot.deps = deps;
        pending.push({ slot, callback });
      }
    },
  };

  const timers = new Map<number, () => void>();
  let timerId = 0;
  const panelDocument = { hidden: false };
  const exports: any = {};
  const panelExports: any = {};

  const panelCode = ts.transpileModule(readFileSync('src/settings-panel.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;

  runInNewContext(panelCode, {
    document: panelDocument,
    setTimeout: (fn: () => void) => {
      const id = ++timerId;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
    exports: panelExports,
    require: (name: string) =>
      name === 'react'
        ? hooks
        : name === './settings-draft.js'
          ? settingsDraft
          : name === './toggle.js'
            ? toggle
            : name === './confirm-dialog.js'
              ? { ConfirmDialogHost: () => null, requestConfirm: async () => true }
              : name === './model-settings.js'
              ? { ModelSettings: () => null }
              : require(name),
    window: { confirm: () => true, addEventListener() {}, removeEventListener() {} },
    console,
  });

  const workspaceModules: Record<string, any> = {};
  const clientContext: Record<string, any> = {
    exports,
    require: (name: string) =>
      ['./notebook-workspace.js', './client-format.js'].includes(name)
        ? loadWorkspace(name)
        : name === './settings-panel.js'
          ? panelExports
          : name === './toggle.js'
            ? toggle
            : name === './confirm-dialog.js'
              ? { ConfirmDialogHost: () => null, requestConfirm: async () => true }
              : name === './life-dashboard.js'
              ? dashboard
              : name === './client-styles.js'
                ? clientStyles
                : name === 'react'
                  ? hooks
                  : name === './types.js'
                    ? { isAppAllowed: () => true }
                    : name === './memory-graph.js'
                      ? { MemoryGraph: () => null }
                      : name === './model-settings.js'
                        ? { ModelSettings: () => null }
                        : require(name),
    window: { confirm: () => true, addEventListener() {}, removeEventListener() {} },
    document: { hidden: true },
    navigator: {},
    setInterval: () => 1,
    clearInterval() {},
    crypto: { randomUUID: () => referenceId },
    console,
  };
  const loadWorkspace = (name: string): any => {
    if (workspaceModules[name]) return workspaceModules[name];
    const modExports = {};
    workspaceModules[name] = modExports;
    const path =
      'src/' + name.slice(2).replace(/\.js$/, ['./client-format.js'].includes(name) ? '.ts' : '.tsx');
    const modCode = ts.transpileModule(readFileSync(path, 'utf8'), {
      fileName: path,
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText;
    runInNewContext(modCode, { ...clientContext, exports: modExports });
    return modExports;
  };

  runInNewContext(code, clientContext);

  const call = async (_channel: string, method: string, payload: any) => {
    calls.push({ method, payload });
    try {
      if (method === 'save-config') {
        const saved = values[method] ? await values[method](payload) : payload;
        Object.assign(config, saved);
        values.config = config;
        return { ok: true, value: structuredClone(config) };
      }
      const response = values[method];
      if (response === undefined) return { ok: false, error: { message: 'Unknown method: ' + method } };
      return { ok: true, value: typeof response === 'function' ? await response(payload) : response };
    } catch (error) {
      return { ok: false, error: { message: String(error) } };
    }
  };

  const rpc = async (method: string, payload: any = {}) => {
    const r = await call('/phone-life', method, payload);
    if (!r.ok) throw new Error(r.error?.message);
    return structuredClone(r.value);
  };

  const expand = (node: any): any => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object') return node;
    if (node.type === panelExports.SettingsPanel) {
      slots = panelSlots;
      cursor = 0;
      const result = expand(node.type(node.props));
      slots = mainSlots;
      return result;
    }
    return node.props?.children
      ? { ...node, props: { ...node.props, children: expand(node.props.children) } }
      : node;
  };

  const render = () => {
    slots = mainSlots;
    cursor = 0;
    pending = [];
    tree = expand(exports.PhoneLife({ rpc }));
    for (const item of pending) {
      item.slot.cleanup?.();
      item.slot.cleanup = item.callback();
    }
    return tree;
  };

  const entries = (root = tree, ancestors: any[] = []): any[] => {
    if (root == null || typeof root === 'boolean') return [];
    if (Array.isArray(root)) return root.flatMap((child) => entries(child ?? null, ancestors));
    if (typeof root !== 'object' || (root.props?.['data-settings-panel'] && root.props.hidden))
      return [];
    return [{ element: root, ancestors }, ...entries(root.props?.children ?? null, [...ancestors, root])];
  };

  const text = (node: any): string =>
    Array.isArray(node)
      ? node.map(text).join('')
      : node == null || typeof node === 'boolean'
        ? ''
        : typeof node !== 'object'
          ? String(node)
          : node.type === 'style' || (node.props?.['data-settings-panel'] && node.props.hidden)
            ? ''
            : text(node.props?.children);

  const find = (type: string, label: string) => {
    const row = entries().find((r) => r.element.type === type && text(r.element).includes(label));
    assert.ok(row, `missing ${type}: ${label}`);
    return row.element;
  };

  const settle = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    render();
    await new Promise<void>((resolve) => setImmediate(resolve));
    render();
  };

  const click = async (label: string) => {
    const button = find('button', label);
    assert.equal(!!button.props.disabled, false, `disabled: ${label}`);
    if (button.props.onClick) await button.props.onClick();
    else if (button.props.type === 'submit') {
      const entry = entries().find((row) => row.element === button)!;
      const form = [...entry.ancestors].reverse().find((node: any) => node.type === 'form');
      assert.ok(form, 'submit button has a form');
      await form.props.onSubmit({ preventDefault() {} });
    } else assert.fail('button has no action');
    await settle();
  };

  const change = async (label: string, value: any) => {
    const labelNode = find('label', label);
    const field = entries(labelNode).find((row) =>
      ['input', 'select', 'textarea'].includes(row.element.type),
    )?.element;
    assert.ok(field, `missing field: ${label}`);
    await field.props.onChange({
      target:
        field.props.type === 'checkbox'
          ? { checked: value }
          : field.props.type === 'file'
            ? { files: value }
            : { value },
    });
    await settle();
  };

  const unmount = () => {
    disposed = true;
    for (const slot of [...mainSlots, ...panelSlots]) if (slot?.kind === 'effect') slot.cleanup?.();
  };

  render();
  return {
    timers,
    panelDocument,
    calls,
    config,
    values,
    lateUpdates,
    entries,
    text,
    find,
    settle,
    click,
    change,
    unmount,
    render,
    get tree() {
      return tree;
    },
  };
}

const fieldValue = (h: ReturnType<typeof harness>, label: string) =>
  h.entries(h.find('label', label)).find((row) =>
    ['input', 'select', 'textarea'].includes(row.element.type),
  )!.element.props.value;

const dashboardConfig = (h: ReturnType<typeof harness>) =>
  h.entries().find((row) => row.element.type === dashboard.LifeDashboard)!.element.props.config;

test('a broken Codex connection does not strand the page before settings can be opened', async () => {
  const h = harness({
    values: {
      models: () => {
        throw new Error('Codex 程序路径已失效，请在设置中重新选择 Codex 可执行文件');
      },
    },
  });
  try {
    await h.settle();
    assert.doesNotMatch(h.text(h.tree), /正在连接伙伴状态/);
    assert.match(h.text(h.tree), /Codex 程序路径已失效/);
    await h.click('设置');
    assert.ok(h.entries().some((row) => row.element.type?.name === 'ModelSettings'));
  } finally {
    h.unmount();
  }
});

test('pending model discovery does not delay local state and settings', async () => {
  let finish!: (value: any) => void;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  const h = harness({ values: { models: () => pending } });
  try {
    await h.settle();
    assert.doesNotMatch(h.text(h.tree), /正在连接伙伴状态/);
    await h.click('设置');
  } finally {
    h.unmount();
    finish([]);
    await h.settle();
  }
  assert.equal(h.lateUpdates.length, 0);
});

test('settings expose independent hearing/reading opt-ins and bounded notification scope', async () => {
  const h = harness();
  try {
    await h.settle();
    await h.click('设置');
    await h.change('通知监听范围', 'all');
    await h.change('持续内部听觉', true);
    await h.change('原件阅读', true);
    await h.click('保存配置');
    const saved = h.calls.filter((call) => call.method === 'save-config').at(-1)!.payload;
    assert.equal(saved.allowContinuousHearing, true);
    assert.equal(saved.allowAttachmentReading, true);
    assert.equal(saved.notificationPackages, 'all');
    assert.equal(saved.budget.requests, 100);
    assert.equal(h.calls.some((call) => /hearing-start|capture-audio/.test(call.method)), false);
  } finally {
    h.unmount();
  }
});

test('routine rest cap is labelled, defaults to 120 seconds and saves without raising budgets', async () => {
  const h = harness();
  try {
    await h.settle();
    await h.click('设置');
    const label = h.find('label', '自主休息上限（秒）');
    const input = h.entries(label).find((row) => row.element.type === 'input')!.element;
    assert.equal(input.props.value, 120);
    await h.change('自主休息上限（秒）', '90');
    await h.click('保存配置');
    const saved = h.calls.filter((call) => call.method === 'save-config').at(-1)!.payload;
    assert.equal(saved.maxRestSeconds, 90);
    assert.equal(saved.budget.requests, 100);
  } finally {
    h.unmount();
  }
});

test('settings preserve validated server defaults and custom values through saving', async () => {
  const h = harness({
    config: {
      maxRestSeconds: 300,
      socialCooldownSeconds: 90,
      socialHourlyLimit: 7,
      voiceApiKeyEnv: 'CUSTOM_VOICE_TOKEN',
    },
  });
  try {
    await h.settle();
    await h.click('设置');
    await h.click('保存配置');
    const saved = h.calls.filter((call) => call.method === 'save-config').at(-1)!.payload;
    for (const [key, value] of Object.entries(h.config)) assert.deepEqual(saved[key], value, key);
  } finally {
    h.unmount();
  }
});

test('settings drafts survive navigation without changing the saved configuration used by overview', async () => {
  const h = harness();
  try {
    await h.settle();
    await h.click('设置');
    await h.change('伙伴名字', '尚未保存');
    await h.click('概览');
    assert.equal(dashboardConfig(h).companionName, 'fixture');
    await h.click('设置');
    assert.equal(fieldValue(h, '伙伴名字'), '尚未保存');
    assert.equal(h.calls.filter((call) => call.method === 'save-config').length, 0);
  } finally {
    h.unmount();
  }
});

test('rejected config saves retain the draft and refresh the paused runtime', async () => {
  const h = harness({
    state: { mode: 'running' },
    values: {
      'save-config': () => {
        h.values.state.mode = 'paused';
        throw new Error('名字无效');
      },
    },
  });
  try {
    await h.settle();
    await h.click('设置');
    await h.change('伙伴名字', '草稿');
    await h.click('保存配置');
    assert.equal(fieldValue(h, '伙伴名字'), '草稿');
    assert.match(h.text(h.tree), /名字无效/);
    await h.click('概览');
    const view = h.entries().find((row) => row.element.type === dashboard.LifeDashboard)!.element;
    assert.equal(view.props.state.mode, 'paused');
  } finally {
    h.unmount();
  }
});

test('successful config saves publish server normalization and retain edits made during the request', async () => {
  let finish!: (value: any) => void;
  const h = harness({
    values: {
      'save-config': () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
  });
  try {
    await h.settle();
    await h.click('设置');
    await h.change('伙伴名字', ' first ');
    const saving = h.find('button', '保存配置').props.onClick();
    await h.settle();
    await h.change('伙伴名字', 'second');
    const sent = h.calls.find((call) => call.method === 'save-config')!.payload;
    finish({ ...sent, companionName: 'first', companionRole: 'server role' });
    await saving;
    await h.settle();
    assert.equal(fieldValue(h, '伙伴名字'), 'second');
    assert.equal(fieldValue(h, '伙伴身份'), 'server role');
    await h.click('概览');
    assert.equal(dashboardConfig(h).companionName, 'first');
  } finally {
    h.unmount();
  }
});

test('model provider saves merge the server selection while preserving unrelated settings edits', async () => {
  const h = harness();
  try {
    await h.settle();
    await h.click('设置');
    await h.change('伙伴名字', '草稿');
    h.config.models.planning = { provider: 'fixture', model: 'auto-selected' };
    await h.entries().find((row) => row.element.type?.name === 'ModelSettings')!.element.props.onSaved();
    await h.settle();
    assert.equal(fieldValue(h, '伙伴名字'), '草稿');
    assert.equal(JSON.parse(fieldValue(h, '规划模型')).model, 'auto-selected');
    await h.click('保存配置');
    assert.equal(h.config.models.planning.model, 'auto-selected');
  } finally {
    h.unmount();
  }
});

test('independent vision drafts survive navigation and refreshes', async () => {
  const h = harness();
  try {
    await h.settle();
    await h.click('设置');
    await h.change('API Key 环境变量名', 'MY_VISION_KEY');
    await h.click('概览');
    await h.click('设置');
    assert.equal(fieldValue(h, 'API Key 环境变量名'), 'MY_VISION_KEY');
    assert.equal(h.calls.filter((call) => call.method === 'save-vision-config').length, 0);
  } finally {
    h.unmount();
  }
});

test('a late settings save after unmount does not update React state', async () => {
  let finish!: (value: any) => void;
  const h = harness({
    values: {
      'save-config': () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
  });
  await h.settle();
  await h.click('设置');
  const saving = h.find('button', '保存配置').props.onClick();
  h.unmount();
  finish(structuredClone(h.config));
  await saving;
  assert.equal(h.lateUpdates.length, 0);
});

const liveBridge = (authorized = true) => ({
  status: 'completed',
  completed: true,
  protocolVersion: 1,
  notifications: { enabled: true, listenerGranted: authorized, connected: authorized },
  capture: { authorized, active: false, paused: true },
});
const pollBridge = async (h: ReturnType<typeof harness>) => {
  const entry = [...h.timers.entries()][0];
  assert.ok(entry, 'bridge poll scheduled');
  h.timers.delete(entry[0]);
  await entry[1]();
  await h.settle();
};

test('bridge UI uses validated protocol status and discards last success after disconnect', async () => {
  const h = harness({ values: { 'bridge-status': liveBridge() } });
  try {
    await h.settle();
    await h.click('设置');
    assert.match(h.text(h.tree), /在线/);
    h.values['bridge-status'] = () => {
      throw Error('device offline');
    };
    await h.click('刷新连接状态');
    assert.match(h.text(h.tree), /device offline/);
    h.values['bridge-status'] = liveBridge(false);
    await pollBridge(h);
    assert.match(h.text(h.tree), /在线/);
    assert.match(h.text(h.tree), /未授权/);
    assert.doesNotMatch(h.text(h.tree), /device offline/);
  } finally {
    h.unmount();
  }
});

test('bridge monitoring stops off-page and does not request permissions automatically', async () => {
  const h = harness({ values: { 'bridge-status': liveBridge() } });
  try {
    await h.settle();
    await h.click('设置');
    h.values['bridge-status'] = liveBridge(false);
    await pollBridge(h);
    assert.equal(h.calls.filter((c) => c.method === 'bridge-settings').length, 0);
    h.panelDocument.hidden = true;
    const reads = h.calls.filter((c) => c.method === 'bridge-status').length;
    await pollBridge(h);
    assert.equal(h.calls.filter((c) => c.method === 'bridge-status').length, reads);
    await h.click('概览');
    assert.equal(h.timers.size, 0);
  } finally {
    h.unmount();
  }
  assert.equal(h.timers.size, 0);
});

test('saving a new device invalidates an older pending bridge response', async () => {
  let finish!: (value: any) => void;
  const h = harness({
    values: {
      'bridge-status': () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
  });
  try {
    await h.settle();
    await h.click('设置');
    await h.change('设备序列号', 'new-device');
    assert.equal(h.find('button', '打开手机通知授权').props.disabled, true);
    h.values['bridge-status'] = liveBridge(false);
    await h.click('保存配置');
    assert.match(h.text(h.tree), /new-device/);
    finish(liveBridge(true));
    await h.settle();
    assert.match(h.text(h.tree), /未授权/);
  } finally {
    h.unmount();
  }
});

test('notebook visual workspace retains revision on rejected save and ignores stale list responses', async () => {
  const document = {
    path: 'user/known.md',
    title: '记忆样本',
    category: 'user',
    revision: 'original',
    updatedAt: '2026-11-21T10:00:00Z',
    content: '# 记忆样本\n\n原始内容',
  };
  let callCount = 0;
  let resolveOld!: (value: any) => void;
  const h = harness({
    values: {
      'notebook-list': () =>
        ++callCount === 1
          ? [document]
          : callCount === 2
            ? new Promise((resolve) => {
                resolveOld = resolve;
              })
            : [{ ...document, title: '最新记忆' }],
      'notebook-read': document,
      'notebook-save': () => {
        throw Error('revision conflict');
      },
    },
  });
  try {
    await h.settle();
    await h.click('长期记忆');
    await h.click('记忆样本');
    await h.click('编辑');
    const editor = h.entries().find((row) => row.element.type === 'textarea')!.element;
    await editor.props.onChange({ target: { value: '未保存修改' } });
    await h.settle();
    await h.click('保存');
    assert.match(h.text(h.tree), /revision conflict/);
    const saved = h.calls.find((call) => call.method === 'notebook-save')!;
    assert.deepEqual(structuredClone(saved.payload), {
      path: document.path,
      content: '未保存修改',
      expectedRevision: 'original',
    });

    await h.click('概览');
    await h.click('长期记忆');
    await h.click('概览');
    await h.click('长期记忆');
    resolveOld([{ ...document, title: '过期记忆' }]);
    await h.settle();
    assert.match(h.text(h.tree), /最新记忆/);
    assert.doesNotMatch(h.text(h.tree), /过期记忆/);
  } finally {
    h.unmount();
  }
});

test('switching devices clears cached observation and prevents delayed old screenshot restore', async () => {
  const observed = {
    serial: 'fixture',
    connected: true,
    package: 'com.tencent.mm',
    observedAt: new Date().toISOString(),
    screenshot: png,
    ui: [],
  };
  const h = harness({
    state: { mode: 'paused', observation: observed },
    values: { 'latest-observation': observed },
  });
  try {
    await h.settle();
    assert.equal(
      h.entries().find((row) => row.element.type === dashboard.LifeDashboard)!.element.props.screen?.serial,
      'fixture',
    );
    await h.click('设置');
    await h.change('设备序列号', 'new-device');
    await h.click('保存配置');
    await h.click('概览');
    assert.equal(
      h.entries().find((row) => row.element.type === dashboard.LifeDashboard)!.element.props.screen,
      null,
    );
  } finally {
    h.unmount();
  }
});
