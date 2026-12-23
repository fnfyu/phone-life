import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CognitiveMemory } from '../src/cognitive-memory.js';
import { cognitionDefaults } from '../src/cognitive-types.js';
import { ProactiveShareHub } from '../src/proactive-share.js';
import { Runtime, type DevicePort, type ModelPort } from '../src/runtime.js';
import { Store } from '../src/store.js';

function makeStore(prefix = 'phone-life-w2-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const store = new Store(dir);
  store.saveConfig({
    ...store.config(),
    serial: 'dev-1',
    dataConsent: true,
    freeRoam: true,
    allowMediaObservation: true,
    allowInternalAudio: true,
    allowContinuousHearing: true,
    models: {
      planning: { provider: 'p1', model: 'test-model' },
      vision: null,
      summary: null,
    },
  });
  return { dir, store };
}

test('ProactiveShareHub enforces safety, cooldown, dedup, bounded thumbnail, and ack lifecycle', () => {
  const { dir, store } = makeStore();
  try {
    let now = 1_700_000_000_000;
    const hub = new ProactiveShareHub(store, { cooldownMs: 60_000, now: () => now });

    // Sensitive & credential screens must never produce shares
    assert.equal(
      hub.propose({
        kind: 'media-highlight',
        package: 'com.bank.app',
        title: '转账页面',
        message: '看到一个页面',
        sensitive: true,
        screenshotBase64: 'A'.repeat(200),
      }),
      null,
    );
    assert.equal(
      hub.propose({
        kind: 'curiosity',
        package: 'com.example.login',
        title: '登录页',
        message: '准备输密码',
        hasCredentialInput: true,
        screenshotBase64: 'A'.repeat(200),
      }),
      null,
    );

    const validThumb = 'A'.repeat(200);
    const first = hub.propose({
      kind: 'media-highlight',
      package: 'com.example.piliplus',
      title: '手工折纸小鲸鱼教程',
      message: '这个折纸教程太绝了，要不要一起看？',
      mood: '惊喜',
      screenshotBase64: validThumb,
    });
    assert.ok(first);
    assert.equal(first.status, 'unread');
    assert.equal(first.thumbnailDataUrl, 'data:image/png;base64,' + validThumb);
    assert.equal(hub.unreadCount(), 1);
    assert.equal(hub.latestUnread()?.id, first.id);

    // Cooldown suppresses immediate second share
    now += 10_000;
    assert.equal(
      hub.propose({
        kind: 'scrapbook',
        package: 'com.example.piliplus',
        title: '另一条发现',
        message: '刚才顺手收藏了一段很有意思的话',
      }),
      null,
    );

    // After cooldown, identical dedupKey is still suppressed within 30 min
    now += 65_000;
    assert.equal(
      hub.propose({
        kind: 'media-highlight',
        package: 'com.example.piliplus',
        title: '手工折纸小鲸鱼教程',
        message: '这个折纸教程太绝了，要不要一起看？',
      }),
      null,
    );

    // Oversized thumbnail (> 900_000 base64 chars) is dropped while text share still succeeds
    const second = hub.propose({
      kind: 'scrapbook',
      package: 'com.example.reader',
      title: '晚风句子',
      message: '4张保留画面按顺序看完：刚记下一句很温柔的话想念给你听；自动转写较乱，不能当作可靠台词。',
      screenshotBase64: 'B'.repeat(950_000),
    });
    assert.ok(second);
    assert.equal(second.thumbnailDataUrl, undefined);
    assert.equal(second.message, '刚记下一句很温柔的话想念给你听');
    assert.equal(hub.unreadCount(), 2);

    // Ack updates status & unread counters
    const acked = hub.ack(second.id, 'replied');
    assert.equal(acked?.status, 'replied');
    assert.equal(hub.unreadCount(), 1);
    assert.equal(hub.latestUnread()?.id, first.id);

    hub.ack(first.id, 'dismissed');
    assert.equal(hub.unreadCount(), 0);
    assert.equal(hub.latestUnread(), null);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Runtime.transcribeDesktopVoice validates PCM, extracts emotion/events, and filters non-speech BGM', async () => {
  const { dir, store } = makeStore();
  let calls = 0;
  const desktopAsrAdapter = {
    transcribe: async () => {
      calls++;
      if (calls === 1) {
        return {
          ok: true,
          language: 'zh',
          latencyMs: 95,
          segments: [
            {
              startMs: 0,
              endMs: 1200,
              text: '你在看什么好玩的呀',
              emotion: 'happy',
              audioEvents: ['laughter'],
            },
          ],
        };
      }
      return {
        ok: true,
        language: 'zh',
        latencyMs: 40,
        segments: [{ startMs: 0, endMs: 1000, text: '[持续音乐/BGM，无人声]', audioEvents: ['bgm'] }],
      };
    },
    dispose: () => {},
  };
  const runtime = new Runtime(store, { abort: () => {} } as unknown as DevicePort, {} as ModelPort, {
    desktopAsrAdapter,
  });
  try {
    await assert.rejects(
      () => runtime.transcribeDesktopVoice('too-short', new AbortController().signal),
      /格式或长度无效/,
    );

    const pcm = Buffer.alloc(640).toString('base64');
    const speech = await runtime.transcribeDesktopVoice(pcm, new AbortController().signal);
    assert.equal(speech.ok, true);
    assert.equal(speech.text, '你在看什么好玩的呀');
    assert.equal(speech.emotion, 'happy');
    assert.deepEqual(speech.audioEvents, ['laughter']);

    const bgmOnly = await runtime.transcribeDesktopVoice(pcm, new AbortController().signal);
    assert.equal(bgmOnly.ok, true);
    assert.equal(bgmOnly.text, '');
    assert.equal(runtime.snapshot().desktopVoiceReady, true);
  } finally {
    await runtime.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Runtime.desktopChat shares live phone screen + hearing context, links proactive share, and hides sensitive screens', async () => {
  const { dir, store } = makeStore();
  const capturedPrompts: string[] = [];
  const model: ModelPort = {
    generate: async (input) => {
      capturedPrompts.push(input.prompt);
      return {
        text: JSON.stringify({ reply: '我在B站看手工小鲸鱼呢，BGM超治愈！', mood: '开心' }),
        inputTokens: 120,
        outputTokens: 30,
        usageKnown: true,
      };
    },
    resolve: () => ({}),
    catalog: () => ({}),
  };
  const fakeHearing: any = {
    context: () => ({
      status: { package: 'com.example.piliplus' },
      transcript: [
        {
          kind: 'speech',
          text: '今天教大家折一只蓝色小鲸鱼',
          emotion: 'happy',
          audioEvents: ['bgm'],
        },
      ],
      earlierInSession: [{ text: '刚才开头介绍了纸张尺寸' }],
    }),
    sync: () => {},
    target: async () => {},
    dispose: async () => {},
  };
  const runtime = new Runtime(store, { abort: () => {} } as unknown as DevicePort, model, {
    hearing: fakeHearing,
  });
  try {
    runtime.lastObservation = {
      serial: 'dev-1',
      connected: true,
      package: 'com.example.piliplus',
      width: 1080,
      height: 2400,
      capturedAt: new Date().toISOString(),
      ui: [
        {
          id: 'n1',
          text: '手工蓝色小鲸鱼折纸教程',
          description: '',
          resourceId: 'title',
          className: 'TextView',
          package: 'com.example.piliplus',
          bounds: [20, 40, 800, 120],
          clickable: false,
          editable: false,
          password: false,
          visible: true,
          enabled: true,
        },
      ],
      deviceSenses: { batteryPct: 86, charging: false, mediaVolumePct: 35, headsetConnected: true },
    } as any;

    const share = runtime.proactiveShares.propose({
      kind: 'media-highlight',
      package: 'com.example.piliplus',
      title: '折纸小鲸鱼',
      message: '这个折纸小鲸鱼好可爱！',
    });
    assert.ok(share);

    const res = await runtime.desktopChat('在看啥呀？', 'desktop-voice', new AbortController().signal, {
      ownerEmotion: 'happy',
      proactiveShareId: share.id,
    });
    assert.equal(res.mood, '开心');
    assert.match(res.reply, /小鲸鱼/);
    assert.equal(runtime.proactiveShares.get(share.id)?.status, 'replied');
    assert.equal(capturedPrompts.length, 1);
    assert.match(capturedPrompts[0], /phoneNow/);
    assert.match(capturedPrompts[0], /手工蓝色小鲸鱼折纸教程/);
    assert.match(capturedPrompts[0], /headsetConnected/);
    assert.match(capturedPrompts[0], /phoneHearingNow/);
    assert.match(capturedPrompts[0], /今天教大家折一只蓝色小鲸鱼/);
    assert.match(capturedPrompts[0], /ownerVoiceEmotion":"happy"/);
    assert.match(capturedPrompts[0], /youJustShared/);

    // Sensitive screen must be omitted from phoneNow
    runtime.lastObservation = {
      ...(runtime.lastObservation as any),
      sensitive: true,
      ui: [{ id: 's1', text: '银行卡余额 99999', description: '', visible: true, password: false }],
    };
    await runtime.desktopChat('现在呢？', 'desktop-chat', new AbortController().signal);
    assert.equal(capturedPrompts.length, 2);
    assert.doesNotMatch(capturedPrompts[1], /银行卡余额/);
    assert.doesNotMatch(capturedPrompts[1], /"phoneNow":/);
  } finally {
    await runtime.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CognitiveMemory.search caps semantic query length and reuses recent same-package query vectors', async () => {
  const { dir, store } = makeStore();
  try {
    let now = 1_700_000_000_000;
    const embeddedTexts: string[] = [];
    const embedding = {
      modelKey: 'test-embed-v1',
      dimensions: 4,
      status: () => ({ state: 'ready' }),
      embed: async (texts: string[]) => {
        embeddedTexts.push(...texts);
        return texts.map((t) => {
          const raw = [
            t.includes('小鲸鱼') ? 0.9 : 0.1,
            t.includes('折纸') ? 0.8 : 0.2,
            t.includes('天气') ? 0.9 : 0.1,
            0.5,
          ];
          const norm = Math.sqrt(raw.reduce((s, x) => s + x * x, 0));
          return raw.map((x) => x / norm);
        });
      },
    };
    const cm = new CognitiveMemory(
      store,
      embedding as any,
      () => ({ ...cognitionDefaults, enabled: true }),
      () => now,
    );
    store.writeDiary('主人很喜欢蓝色小鲸鱼折纸手工视频', '开心', 'com.example.piliplus');
    await cm.index();
    embeddedTexts.length = 0;

    // Long query (> 360 chars) is capped for CPU embedding while keeping full lexical signal
    const filler = ' 折纸步骤'.repeat(90);
    const q1 = `com.example.piliplus 小鲸鱼 折纸 手工 教程 评论区 弹幕${filler}`;
    const r1 = await cm.search(q1, { package: 'com.example.piliplus' }, undefined, 4);
    assert.ok(r1.hits.length >= 1);
    assert.equal(r1.mode, 'hybrid');
    assert.equal(embeddedTexts.length, 1);
    assert.ok(embeddedTexts[0].length <= 360);

    // Similar query on same package within 25s reuses cached semantic vector (no second embed call!)
    now += 4_000;
    const q2 = `com.example.piliplus 小鲸鱼 折纸 手工 教程 评论区 点赞 折纸步骤`;
    const r2 = await cm.search(q2, { package: 'com.example.piliplus' }, undefined, 4);
    assert.ok(r2.hits.length >= 1);
    assert.equal(r2.mode, 'hybrid');
    assert.equal(embeddedTexts.length, 1);

    // Switching package forces fresh semantic embedding
    now += 2_000;
    await cm.search('今天北京天气晴朗适合散步', { package: 'com.weather.app' }, undefined, 4);
    assert.equal(embeddedTexts.length, 2);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
