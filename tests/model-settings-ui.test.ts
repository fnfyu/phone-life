import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as drafts from '../src/settings-draft.js';
const require = createRequire(import.meta.url),
  React = require('react');
const code = ts.transpileModule(readFileSync('src/model-settings.tsx', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText;
const provider = (id = 'one') => ({
  id,
  name: id,
  endpoint: 'https://example.test/v1',
  model: 'model',
  supportsImages: false,
  apiKeyEnv: '',
  timeoutMs: 1000,
  hasApiKey: false,
});
const status = (executablePath = '', enabled = false) => ({
  config: { enabled, executablePath },
  signedIn: false,
  plan: null,
});
function deferred<T = any>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function harness(overrides: Record<string, any> = {}, onSaved?: () => Promise<void>) {
  const slots: any[] = [],
    calls: { method: string; payload: any }[] = [];
  let cursor = 0,
    effects: any[] = [],
    tree: any,
    disposed = false,
    late = 0,
    saved = 0,
    refreshed = 0,
    serial = 0;
  const values: Record<string, any> = {
    'provider-config': [provider()],
    'subscription-status': status(),
    ...overrides,
  };
  const hooks = {
    ...React,
    useState(initial: any) {
      const i = cursor++;
      const slot = (slots[i] ??= { value: typeof initial === 'function' ? initial() : initial });
      return [
        slot.value,
        (next: any) => {
          if (disposed) late++;
          slot.value = typeof next === 'function' ? next(slot.value) : next;
        },
      ];
    },
    useRef(initial: any) {
      return (slots[cursor++] ??= { current: initial });
    },
    useEffect(callback: () => any, deps: any[]) {
      const slot = (slots[cursor++] ??= {});
      if (!slot.deps || deps.some((value, i) => !Object.is(value, slot.deps[i]))) {
        slot.deps = deps;
        effects.push({ slot, callback });
      }
    },
  };
  const exports: any = {};
  runInNewContext(code, {
    exports,
    require: (name: string) =>
      name === 'react'
        ? hooks
        : name === './settings-draft.js'
          ? drafts
          : name === './model-usage-panel.js'
            ? { ModelUsagePanel: () => null }
            : require(name),
    crypto: { randomUUID: () => 'new-' + ++serial },
  });
  const props = {
    rpc: async (method: string, payload?: unknown) => {
      calls.push({ method, payload });
      const response = values[method];
      if (response === undefined) throw new Error('Unknown method: ' + method);
      return structuredClone(typeof response === 'function' ? await response(payload) : response);
    },
    onSaved: async () => {
      saved++;
      await onSaved?.();
    },
    onRuntimeChange: async () => {
      refreshed++;
    },
  };
  const render = () => {
    cursor = 0;
    effects = [];
    tree = exports.ModelSettings(props);
    for (const { slot, callback } of effects) {
      slot.cleanup?.();
      slot.cleanup = callback();
    }
  };
  const entries = (node = tree): any[] =>
    !node || typeof node !== 'object'
      ? []
      : Array.isArray(node)
        ? node.flatMap((child) => entries(child ?? null))
        : [node, ...entries(node.props?.children ?? null)];
  const text = (node: any): string =>
    node == null || typeof node === 'boolean'
      ? ''
      : Array.isArray(node)
        ? node.map(text).join('')
        : typeof node !== 'object'
          ? String(node)
          : text(node.props?.children);
  const find = (type: string, label: string, index = 0) => {
    const node = entries().filter((node) => node.type === type && text(node).includes(label))[
      index
    ];
    assert.ok(node, `missing ${type}: ${label}`);
    return node;
  };
  const field = (label: string, index = 0) => {
    const node = entries(find('label', label, index)).find((node) =>
      ['input', 'select', 'textarea'].includes(node.type),
    );
    assert.ok(node);
    return node;
  };
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      render();
    }
  };
  const change = async (label: string, value: any, index = 0) => {
    const input = field(label, index);
    assert.ok(!input.props.disabled);
    input.props.onChange({ target: { value, checked: value } });
    await settle();
  };
  const click = (label: string, index = 0) => {
    const button = find('button', label, index);
    assert.ok(!button.props.disabled);
    return button.props.onClick();
  };
  const unmount = () => {
    disposed = true;
    for (const slot of slots) slot.cleanup?.();
  };
  render();
  return {
    values,
    calls,
    render,
    settle,
    field,
    find,
    change,
    click,
    unmount,
    get text() {
      return text(tree);
    },
    get late() {
      return late;
    },
    get saved() {
      return saved;
    },
    get refreshed() {
      return refreshed;
    },
  };
}

test('late subscription loading preserves edited fields and fills untouched settings', async () => {
  const load = deferred();
  const h = harness({ 'subscription-status': () => load.promise });
  try {
    await h.settle();
    await h.change('Codex 程序路径', 'edited');
    load.resolve(status('server', true));
    await h.settle();
    assert.equal(h.field('Codex 程序路径').props.value, 'edited');
    assert.equal(h.field('使用 ChatGPT 账户').props.checked, true);
    assert.equal(h.find('button', '登录 ChatGPT').props.disabled, true);
  } finally {
    h.unmount();
  }
});

for (const [method, button, label, value] of [
  ['save-provider-config', '保存模型连接', '连接名称', 'draft'],
  ['save-subscription-config', '保存订阅连接', 'Codex 程序路径', 'draft-path'],
] as const)
  test(`${method} rejection retains drafts and refreshes paused runtime`, async () => {
    const h = harness({
      [method]: () => {
        throw new Error('invalid settings');
      },
    });
    try {
      await h.settle();
      await h.change(label, value);
      await h.click(button);
      await h.settle();
      assert.equal(h.field(label).props.value, value);
      assert.match(h.text, /invalid settings/);
      assert.equal(h.refreshed, 1);
      assert.equal(h.saved, 0);
    } finally {
      h.unmount();
    }
  });

test('provider saves reconcile by identity, preserve concurrent list edits and clear submitted credentials', async () => {
  const save = deferred();
  const h = harness({
    'provider-config': [provider('one'), provider('two')],
    'save-provider-config': () => save.promise,
  });
  try {
    await h.settle();
    await h.change('API 密钥', 'old-secret');
    const saving = h.click('保存模型连接');
    await h.settle();
    await h.change('连接名称', 'newer name');
    await h.click('移除此连接', 1);
    await h.settle();
    await h.click('添加模型连接');
    await h.settle();
    save.resolve([
      { ...provider('one'), endpoint: 'https://normalized.test', hasApiKey: true },
      provider('two'),
    ]);
    await saving;
    await h.settle();
    assert.equal(h.field('连接名称').props.value, 'newer name');
    assert.equal(h.field('API 基础地址').props.value, 'https://normalized.test');
    assert.equal(h.field('API 密钥').props.value, '');
    assert.equal(h.field('连接名称', 1).props.value, '新模型');
    assert.equal(h.saved, 1);
    assert.equal(h.refreshed, 1);
  } finally {
    h.unmount();
  }
});

test('new credentials entered during a save survive while unchanged clear-key commands are removed', async () => {
  const save = deferred();
  const h = harness({
    'provider-config': [{ ...provider(), hasApiKey: true }],
    'save-provider-config': () => save.promise,
  });
  try {
    await h.settle();
    await h.change('清除本机保存的密钥', true);
    const saving = h.click('保存模型连接');
    await h.settle();
    await h.change('API 密钥', 'new-secret');
    save.resolve([{ ...provider(), hasApiKey: false }]);
    await saving;
    await h.settle();
    assert.equal(h.field('API 密钥').props.value, 'new-secret');
    h.values['save-provider-config'] = (rows: any[]) => {
      assert.equal(rows[0].clearApiKey, undefined);
      return rows.map(({ apiKey, clearApiKey, ...row }) => ({ ...row, hasApiKey: true }));
    };
    await h.click('保存模型连接');
    await h.settle();
    assert.equal(h.field('API 密钥').props.value, '');
  } finally {
    h.unmount();
  }
});

test('subscription save preserves new edits and ignores an older initial status response', async () => {
  const initial = deferred(),
    save = deferred();
  const h = harness({
    'subscription-status': () => initial.promise,
    'save-subscription-config': () => save.promise,
  });
  try {
    await h.settle();
    await h.change('Codex 程序路径', 'submitted');
    const saving = h.click('保存订阅连接');
    await h.settle();
    await h.change('Codex 程序路径', 'newer');
    h.values['subscription-status'] = status('normalized');
    save.resolve(status('normalized').config);
    await saving;
    initial.resolve(status('stale', true));
    await h.settle();
    assert.equal(h.field('Codex 程序路径').props.value, 'newer');
    assert.equal(h.field('使用 ChatGPT 账户').props.checked, false);
    assert.equal(h.refreshed, 1);
  } finally {
    h.unmount();
  }
});

test('post-save account and catalog failures still refresh runtime and retain the accepted config', async () => {
  const h = harness({ 'save-subscription-config': (config: any) => config }, async () => {
    throw Error('catalog unavailable');
  });
  try {
    await h.settle();
    await h.change('Codex 程序路径', 'saved');
    h.values['subscription-status'] = { ...status('saved'), error: 'account unavailable' };
    await h.click('保存订阅连接');
    await h.settle();
    assert.equal(h.field('Codex 程序路径').props.value, 'saved');
    assert.match(h.text, /订阅连接已保存/);
    assert.match(h.text, /account unavailable/);
    assert.equal(h.saved, 1);
    assert.equal(h.refreshed, 1);
  } finally {
    h.unmount();
  }
});

test('failed provider loading offers a working retry', async () => {
  const h = harness({
    'provider-config': () => {
      throw Error('offline');
    },
  });
  try {
    await h.settle();
    assert.match(h.text, /offline/);
    assert.doesNotMatch(h.text, /正在读取模型连接/);
    h.values['provider-config'] = [provider()];
    await h.click('重新读取模型连接');
    await h.settle();
    assert.equal(h.field('连接名称').props.value, 'one');
    assert.doesNotMatch(h.text, /offline/);
  } finally {
    h.unmount();
  }
});

test('pending login results cannot restore a link after subscription edits', async () => {
  const login = deferred();
  const h = harness({
    'subscription-status': status('saved', true),
    'subscription-login': () => login.promise,
  });
  try {
    await h.settle();
    const pending = h.click('登录 ChatGPT');
    await h.change('Codex 程序路径', 'new');
    login.resolve({ authUrl: 'https://example.test/login' });
    await pending;
    await h.settle();
    assert.doesNotMatch(h.text, /打开 ChatGPT 登录页面/);
  } finally {
    h.unmount();
  }
});

for (const reject of [false, true])
  test(`late provider save ${reject ? 'failure' : 'success'} after unmount causes no state updates or parent callbacks`, async () => {
    const save = deferred();
    const h = harness({ 'save-provider-config': () => save.promise });
    await h.settle();
    const pending = h.click('保存模型连接');
    h.unmount();
    if (reject) save.reject(Error('late'));
    else save.resolve([provider()]);
    await pending;
    assert.equal(h.late, 0);
    assert.equal(h.saved, 0);
    assert.equal(h.refreshed, 0);
  });

test('rapid duplicate saves dispatch only once', async () => {
  const save = deferred();
  const h = harness({ 'save-provider-config': () => save.promise });
  try {
    await h.settle();
    const button = h.find('button', '保存模型连接');
    const first = button.props.onClick(),
      second = button.props.onClick();
    assert.equal(h.calls.filter((call) => call.method === 'save-provider-config').length, 1);
    save.resolve([provider()]);
    await Promise.all([first, second]);
  } finally {
    h.unmount();
  }
});

test('runtime refresh completes while post-save model discovery is still pending', async () => {
  const discovery = deferred();
  const h = harness({ 'save-provider-config': () => [provider()] }, () => discovery.promise);
  try {
    await h.settle();
    const saving = h.click('保存模型连接');
    await h.settle();
    assert.equal(h.refreshed, 1);
    discovery.resolve(undefined);
    await saving;
  } finally {
    h.unmount();
  }
});

for (const method of [
  'provider-config',
  'subscription-status',
  'subscription-login',
  'save-subscription-config',
])
  test(`late ${method} completion after unmount is ignored`, async () => {
    const pending = deferred();
    const h = harness(
      method === 'subscription-login' || method === 'save-subscription-config'
        ? { 'subscription-status': status('saved', true), [method]: () => pending.promise }
        : { [method]: () => pending.promise },
    );
    await h.settle();
    const action =
      method === 'subscription-login'
        ? h.click('登录 ChatGPT')
        : method === 'save-subscription-config'
          ? h.click('保存订阅连接')
          : Promise.resolve();
    h.unmount();
    pending.resolve(
      method === 'provider-config'
        ? [provider()]
        : method === 'subscription-login'
          ? { authUrl: 'https://example.test/login' }
          : method === 'save-subscription-config'
            ? status('saved').config
            : status('late'),
    );
    await action;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(h.late, 0);
    assert.equal(h.saved, 0);
    assert.equal(h.refreshed, 0);
  });

test('preset buttons add prefilled Gemini connection and test button reports result inline', async () => {
  const h = harness({
    'provider-config': [],
    'test-provider': async (draft: any) => ({
      ok: true,
      model: draft.model,
      latencyMs: 123,
      replyPreview: 'OK',
      supportsImagesTested: draft.supportsImages,
      proxyUsed: true,
      inputTokens: 8,
      outputTokens: 2,
      usageKnown: true,
    }),
  });
  try {
    await h.settle();
    h.click('添加 Gemini');
    await h.settle();
    assert.equal(
      h.field('API 基础地址').props.value,
      'https://generativelanguage.googleapis.com/v1beta/openai',
    );
    assert.equal(h.field('模型 ID').props.value, 'gemini-2.5-flash');
    assert.equal(h.field('密钥环境变量（可选）').props.value, 'GEMINI_API_KEY');
    assert.equal(h.field('这个模型支持图片输入').props.checked, true);

    h.click('测试连接');
    await h.settle();
    const call = h.calls.find((c) => c.method === 'test-provider');
    assert.ok(call);
    assert.equal(call.payload.model, 'gemini-2.5-flash');
    assert.match(h.text, /连接正常（123ms，已验证图片输入，经代理）/);

    await h.change('模型 ID', 'gemini-2.5-pro');
    assert.doesNotMatch(h.text, /连接正常/);
  } finally {
    h.unmount();
  }
});

test('Antigravity (agy) subscription auto-fills detected path, saves, and displays inline test result', async () => {
  const detectedPath = 'C:\\Users\\demo\\AppData\\Local\\agy\\bin\\agy.exe';
  let savedConfig = { enabled: false, executablePath: '' };
  const h = harness({
    'provider-config': [],
    'agy-status': async () => ({
      config: savedConfig,
      signedIn: savedConfig.enabled,
      modelCount: savedConfig.enabled ? 8 : 0,
      version: savedConfig.enabled ? '1.5.13' : null,
      detectedPath,
    }),
    'save-agy-config': async (payload: any) => {
      savedConfig = { enabled: payload.enabled, executablePath: payload.executablePath };
      return savedConfig;
    },
    'test-agy': async () => ({
      ok: true,
      model: 'gemini-3.8-flash-low',
      latencyMs: 310,
      replyPreview: 'OK',
      supportsImagesTested: true,
      inputTokens: 120,
      outputTokens: 4,
      usageKnown: true,
    }),
  });
  try {
    await h.settle();
    assert.match(h.text, /检测到本机路径/);

    await h.change('使用 Antigravity / Gemini 订阅（复用本机 agy 账号额度）', true);
    assert.equal(h.field('agy 程序路径').props.value, detectedPath);

    h.click('保存 agy 订阅');
    await h.settle();
    assert.match(h.text, /已连接 v1\.5\.13 · 8 个可用模型/);
    assert.equal(h.saved, 1);

    h.click('测试 agy 连接');
    await h.settle();
    assert.match(h.text, /连接正常（gemini-3\.8-flash-low，310ms，已验证图片输入） · 回复：OK/);
  } finally {
    h.unmount();
  }
});

test('API subscription fills the Get It For Free gateway, saves API Key + URL, and displays discovered models', async () => {
  const endpoint = 'http://127.0.0.1:8326/v1';
  let savedConfig = { enabled: false, endpoint, apiKeyEnv: '', timeoutMs: 180000 };
  let keySaved = false;
  const payloads: any[] = [];
  const h = harness({
    'provider-config': [],
    'api-subscription-status': async () => ({
      config: savedConfig,
      hasApiKey: keySaved,
      keySource: keySaved ? 'saved' : 'get-it-for-free',
      gatewayEndpoint: endpoint,
      gatewayAvailable: true,
      models: keySaved
        ? [{ provider: 'api-subscription', model: 'deepseek-official/deepseek-flash', name: 'DeepSeek Flash', vision: 'supported' }]
        : [],
    }),
    'save-api-subscription-config': async (payload: any) => {
      payloads.push(payload);
      keySaved = payload.clearApiKey ? false : payload.apiKey ? true : keySaved;
      savedConfig = {
        enabled: payload.enabled,
        endpoint: payload.endpoint,
        apiKeyEnv: payload.apiKeyEnv,
        timeoutMs: payload.timeoutMs,
      };
      return savedConfig;
    },
  });
  try {
    await h.settle();
    assert.match(h.text, /API 订阅（API URL \+ API Key）/);
    h.click('填入 Get It For Free 网关');
    await h.settle();
    assert.equal(h.field('启用 API 订阅').props.checked, true);
    assert.equal(h.field('API 订阅地址').props.value, endpoint);
    assert.match(h.text, /直接读取其本机密钥/);
    await h.change('API Key', 'sk-user-entered');
    await h.click('保存 API 订阅');
    await h.settle();
    assert.equal(payloads[0].apiKey, 'sk-user-entered');
    assert.equal(payloads[0].enabled, true);
    assert.equal(payloads[0].endpoint, endpoint);
    assert.equal(h.field('API Key').props.value, '');
    assert.match(h.text, /已连接 · 1 个模型/);
    assert.equal(h.field('API Key').props.placeholder, '已保存，留空保留');
    assert.equal(h.saved, 1);
    assert.equal(h.refreshed, 1);
    await h.change('清除本机保存的 API Key', true);
    await h.click('保存 API 订阅');
    await h.settle();
    assert.equal(payloads[1].clearApiKey, true);
    assert.equal(Object.hasOwn(payloads[1], 'apiKey'), false);
    assert.equal(h.saved, 2);
  } finally {
    h.unmount();
  }
});

test('disabling API subscription reflects saved status and unsaved indicator until explicitly saved', async () => {
  const endpoint = 'http://127.0.0.1:8326/v1';
  let savedConfig = { enabled: true, endpoint, apiKeyEnv: '', timeoutMs: 180000 };
  const h = harness({
    'provider-config': [],
    'api-subscription-status': async () => ({
      config: savedConfig,
      hasApiKey: true,
      keySource: 'get-it-for-free',
      gatewayEndpoint: endpoint,
      gatewayAvailable: true,
      models: savedConfig.enabled
        ? [{ provider: 'api-subscription', model: 'deepseek-chat', name: 'DeepSeek', vision: 'unsupported' }]
        : [],
    }),
    'save-api-subscription-config': async (payload: any) => {
      savedConfig = {
        enabled: payload.enabled,
        endpoint: payload.endpoint,
        apiKeyEnv: payload.apiKeyEnv,
        timeoutMs: payload.timeoutMs,
      };
      return savedConfig;
    },
  });
  try {
    await h.settle();
    assert.match(h.text, /已连接 · 1 个模型/);
    assert.doesNotMatch(h.text, /未保存 · 请点击保存/);

    await h.change('启用 API 订阅', false);
    assert.equal(h.field('启用 API 订阅').props.checked, false);
    assert.match(h.text, /已连接 · 1 个模型/);
    assert.match(h.text, /未保存 · 请点击保存/);
    assert.equal(h.find('button', '保存 API 订阅').props.className, 'primary');

    await h.click('保存 API 订阅');
    await h.settle();
    assert.equal(savedConfig.enabled, false);
    assert.match(h.text, /未启用/);
    assert.doesNotMatch(h.text, /未保存 · 请点击保存/);
    assert.equal(h.find('button', '保存 API 订阅').props.className, undefined);
  } finally {
    h.unmount();
  }
});

test('ChatGPT subscription surfaces detected Codex executable path and fills on enable or button click', async () => {
  const detected = 'C:\\Users\\demo\\AppData\\Local\\OpenAI\\Codex\\bin\\latest\\codex.exe';
  const h = harness({
    'subscription-status': { ...status('', false), detectedPath: detected },
  });
  try {
    await h.settle();
    assert.match(h.text, /检测到本机路径：/);
    assert.equal(h.field('Codex 程序路径').props.placeholder, detected);
    await h.change('使用 ChatGPT 账户', true);
    assert.equal(h.field('Codex 程序路径').props.value, detected);
    assert.match(h.text, /未保存 · 请点击保存/);
    await h.change('Codex 程序路径', 'C:\\old\\codex.exe');
    await h.click('填入此路径');
    await h.settle();
    assert.equal(h.field('Codex 程序路径').props.value, detected);
  } finally {
    h.unmount();
  }
});
