import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AssetLibrary } from '../src/assets.js';
import {
  CharacterVoiceService,
  classifyUpstreamVoiceError,
  saveCharacterVoiceKey,
} from '../src/character-voice.js';
import { CompanionContent } from '../src/content.js';
import { performRuntimeAction } from '../src/runtime-perform.js';
import { Safety, parseAction } from '../src/safety.js';
import { Store } from '../src/store.js';
import type { Observation } from '../src/types.js';

function makeEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'pl-char-voice-'));
  const store = new Store(dir);
  const assets = new AssetLibrary(store);
  const base = store.config();
  store.saveConfig({
    ...base,
    serial: 'dev-1',
    dataConsent: true,
    dedicatedDeviceConfirmed: true,
    allowAutoMessages: true,
    allowMediaSharing: true,
    allowCharacterVoice: true,
    characterVoice: {
      ...base.characterVoice,
      speechProvider: 'dashscope',
      speechApiBase: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
      speechApiKeyEnv: 'TEST_DASHSCOPE_KEY_UNSET',
      speechModel: 'cosyvoice-v3.5-flash',
      voiceId: 'cosyvoice-v3.5-flash-whale-001',
      singingProvider: 'kie-suno',
      singingApiBase: 'https://api.kie.ai',
      singingApiKeyEnv: 'TEST_KIE_KEY_UNSET',
      musicModel: 'V6',
      speechCacheLimit: 10,
      songCacheRetentionDays: 30,
    },
  });
  return {
    dir,
    store,
    assets,
    cleanup: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

class FakeDashScopeWs extends EventTarget {
  readyState = 0;
  binaryType = 'arraybuffer';
  readonly sent: any[] = [];
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
    private readonly handler: (ws: FakeDashScopeWs, msg: any) => void,
  ) {
    super();
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    });
  }
  send(data: string) {
    const parsed = JSON.parse(data);
    this.sent.push(parsed);
    queueMicrotask(() => this.handler(this, parsed));
  }
  emitText(payload: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(payload) }));
  }
  emitBinary(buf: Buffer) {
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    this.dispatchEvent(new MessageEvent('message', { data: ab }));
  }
  close() {
    this.readyState = 3;
  }
}

test('classifyUpstreamVoiceError identifies DashScope, Kie.ai and MiniMax errors', () => {
  assert.equal(classifyUpstreamVoiceError(402, 402, 'Insufficient credits'), 'quota_exhausted');
  assert.equal(classifyUpstreamVoiceError(null, 'Arrearage', 'Account overdue'), 'quota_exhausted');
  assert.equal(classifyUpstreamVoiceError(200, 1008, 'insufficient balance'), 'quota_exhausted');
  assert.equal(classifyUpstreamVoiceError(401, 'InvalidApiKey', 'bad key'), 'auth_failed');
  assert.equal(classifyUpstreamVoiceError(429, 'Throttling.RateQuota', 'too fast'), 'rate_limited');
  assert.equal(
    classifyUpstreamVoiceError(null, 'SENSITIVE_WORD_ERROR', 'sensitive word'),
    'content_blocked',
  );
  assert.equal(
    classifyUpstreamVoiceError(null, 'DataInspectionFailed', 'blocked'),
    'content_blocked',
  );
});

test('DashScope cosyvoice-v3.5-flash WebSocket speaks, caches hits, and LRU evicts beyond limit', async () => {
  const env = makeEnv();
  try {
    saveCharacterVoiceKey(env.dir, 'speech', 'dashscope-test-key');
    let wsCalls = 0;
    let lastRunTask: any = null;
    const service = new CharacterVoiceService(env.store, env.assets, {
      wsFactory: (url, opts) => {
        wsCalls++;
        assert.equal(opts.headers.Authorization, 'bearer dashscope-test-key');
        const callIndex = wsCalls;
        return new FakeDashScopeWs(url, opts.headers, (ws, msg) => {
          const action = msg.header?.action;
          const taskId = msg.header?.task_id;
          if (action === 'run-task') {
            lastRunTask = msg;
            ws.emitText({ header: { task_id: taskId, event: 'task-started' } });
          } else if (action === 'continue-task') {
            ws.emitBinary(Buffer.from(`dashscope-mp3-${callIndex}-${msg.payload.input.text}`));
          } else if (action === 'finish-task') {
            ws.emitText({ header: { task_id: taskId, event: 'task-finished' } });
          }
        });
      },
    });

    const first = await service.speak('晚安问候', '主人晚上好呀', 'happy');
    assert.equal(first.ok, true);
    assert.equal(first.status, 'generated');
    assert.equal(first.provider, 'dashscope');
    assert.equal(wsCalls, 1);
    assert.equal(lastRunTask.payload.model, 'cosyvoice-v3.5-flash');
    assert.equal(lastRunTask.payload.parameters.voice, 'cosyvoice-v3.5-flash-whale-001');
    assert.match(lastRunTask.payload.parameters.instruction, /happy/);

    // 命中缓存不再建立 WebSocket
    const second = await service.speak('晚安问候2', '  主人晚上好呀 ', 'happy');
    assert.equal(second.ok, true);
    assert.equal(second.status, 'cached');
    assert.equal(second.assetId, first.assetId);
    assert.equal(wsCalls, 1);

    // 连续生成 10 句新台词，超过 speechCacheLimit=10，最久未使用的 first 被淘汰
    const ids: string[] = [first.assetId];
    for (let i = 1; i <= 10; i++) {
      const r = await service.speak(`台词${i}`, `第${i}句不一样的话`);
      assert.equal(r.ok, true);
      ids.push(r.assetId);
    }
    assert.equal(wsCalls, 11);
    const st = service.status();
    assert.equal(st.cache.speechCount, 10);
    assert.equal(st.cache.totalHits, 1);
    assert.throws(() => env.assets.path(first.assetId, false));
    assert.ok(env.assets.path(ids[ids.length - 1], false).asset.id);
  } finally {
    env.cleanup();
  }
});

test('DashScope Arrearage returns non-fatal quota_exhausted without disrupting singing status', async () => {
  const env = makeEnv();
  try {
    saveCharacterVoiceKey(env.dir, 'speech', 'dashscope-test-key');
    const service = new CharacterVoiceService(env.store, env.assets, {
      wsFactory: (url, opts) =>
        new FakeDashScopeWs(url, opts.headers, (ws, msg) => {
          if (msg.header?.action === 'run-task') {
            ws.emitText({
              header: {
                task_id: msg.header.task_id,
                event: 'task-failed',
                error_code: 'Arrearage',
                error_message: 'Access denied, please make sure your account is in good standing.',
              },
            });
          }
        }),
    });

    const res = await service.speak('测试', '你好呀');
    assert.equal(res.ok, false);
    assert.equal(res.status, 'quota_exhausted');
    assert.equal(res.provider, 'dashscope');
    assert.match(res.userExplanationHint, /额度|积分不够/);
    assert.equal(service.status().lastErrors.speech?.kind, 'quota_exhausted');
    assert.equal(service.status().lastErrors.singing, null);
  } finally {
    env.cleanup();
  }
});

test('kie.ai Suno V6 generates songs via polling, caches without count cap, and cleans stale LRU songs', async () => {
  const env = makeEnv();
  try {
    saveCharacterVoiceKey(env.dir, 'singing', 'kie-test-key');
    let generateCalls = 0;
    const pollCounts = new Map<string, number>();
    const payloads: any[] = [];

    const service = new CharacterVoiceService(env.store, env.assets, {
      pollIntervalMs: 20,
      fetcher: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/api/v1/generate')) {
          generateCalls++;
          assert.equal((init?.headers as any)?.Authorization, 'Bearer kie-test-key');
          payloads.push(JSON.parse(String(init?.body ?? '{}')));
          return jsonResponse({
            code: 200,
            msg: 'success',
            data: { taskId: `task-${generateCalls}` },
          });
        }
        if (url.includes('/api/v1/generate/record-info?taskId=')) {
          const taskId = new URL(url).searchParams.get('taskId')!;
          const count = (pollCounts.get(taskId) ?? 0) + 1;
          pollCounts.set(taskId, count);
          if (count === 1) {
            return jsonResponse({ code: 200, msg: 'success', data: { taskId, status: 'PENDING' } });
          }
          return jsonResponse({
            code: 200,
            msg: 'success',
            data: {
              taskId,
              status: 'SUCCESS',
              response: {
                sunoData: [
                  {
                    id: `track-${taskId}`,
                    audioUrl: `https://cdn.kie.test/${taskId}.mp3`,
                    duration: 88.4,
                  },
                ],
              },
            },
          });
        }
        if (url.startsWith('https://cdn.kie.test/')) {
          return new Response(Buffer.from(`suno-v6-audio-${url}`), {
            status: 200,
            headers: { 'Content-Type': 'audio/mpeg' },
          });
        }
        throw new Error('unexpected url: ' + url);
      },
    });

    const song1 = await service.sing('深海晚安曲', '[verse]\n星光落在海面', '轻快日系流行');
    assert.equal(song1.ok, true);
    assert.equal(song1.status, 'generated');
    assert.equal(song1.provider, 'kie-suno');
    assert.equal(song1.durationMs, 88400);
    assert.equal(generateCalls, 1);
    assert.equal(payloads[0].model, 'V6');
    assert.equal(payloads[0].customMode, true);
    assert.equal(payloads[0].instrumental, false);

    // 同一首歌命中缓存，不再花钱调用 kie.ai
    const song1Again = await service.sing('深海晚安曲', '[verse]\n  星光落在海面 ', '轻快日系流行');
    assert.equal(song1Again.ok, true);
    assert.equal(song1Again.status, 'cached');
    assert.equal(song1Again.assetId, song1.assetId);
    assert.equal(generateCalls, 1);

    // 唱 12 首不同歌（大于说话缓存上限 10），歌曲无数量上限全部保留
    for (let i = 1; i <= 12; i++) {
      const s = await service.sing(`鲸鱼歌${i}`, `[chorus]\n第${i}首歌词`);
      assert.equal(s.ok, true);
    }
    assert.equal(service.status().cache.songCount, 13);

    // 模拟 song1 超过 35 天未使用，定期清理时淘汰 song1
    const raw = env.store.get<any>('characterVoiceCacheV1');
    const oldEntry = raw.entries.find((e: any) => e.assetId === song1.assetId);
    oldEntry.lastUsedAt = new Date(Date.now() - 35 * 86_400_000).toISOString();
    env.store.set('characterVoiceCacheV1', raw);

    const cleaned = service.cleanupCache({ force: true });
    assert.equal(cleaned.removedSongs, 1);
    assert.equal(service.status().cache.songCount, 12);
    assert.throws(() => env.assets.path(song1.assetId, false));
  } finally {
    env.cleanup();
  }
});

test('kie.ai HTTP 402 insufficient credits returns non-fatal result through performRuntimeAction', async () => {
  const env = makeEnv();
  try {
    saveCharacterVoiceKey(env.dir, 'singing', 'kie-test-key');
    const content = new CompanionContent(env.store, env.assets, {
      characterVoicePollIntervalMs: 20,
      characterVoiceFetcher: async () =>
        jsonResponse({ code: 402, msg: 'Insufficient credits' }, 402),
    });

    const result = (await performRuntimeAction(
      {
        store: env.store,
        device: {
          status: async () => ({}) as any,
          observe: async () => ({}) as any,
          execute: async () => ({}),
          abort: () => {},
        },
        model: {} as any,
        safety: new Safety(env.store),
        assets: env.assets,
        content,
        media: {} as any,
        perception: {} as any,
        mode: () => 'running',
        isDisposed: () => false,
        lastObservation: () => null,
        lastVisualTitle: () => undefined,
        setReason: () => {},
        getPreRoll: () => undefined,
        setPreRoll: () => {},
        getPendingMedia: () => undefined,
        setPendingMedia: () => {},
        setPendingAttachment: () => {},
        setPendingTextTargets: () => {},
        sanitize: (o) => o,
        screenObservation: async () => ({}) as any,
      },
      { kind: 'asset_sing', title: '小星星', lyrics: '一闪一闪亮晶晶' },
      new AbortController().signal,
    )) as any;

    assert.equal(result.ok, false);
    assert.equal(result.status, 'quota_exhausted');
    assert.equal(result.provider, 'kie-suno');
    assert.equal(result.dispatched, false);
    assert.match(result.userExplanationHint, /额度\/积分不够/);
    assert.equal(content.characterVoiceStatus().lastErrors.singing?.kind, 'quota_exhausted');
  } finally {
    env.cleanup();
  }
});

test('parseAction and safety validate asset_sing and voice_message cleanly', () => {
  const env = makeEnv();
  try {
    const safety = new Safety(env.store);
    const asset = env.assets.add({
      title: '测试歌曲',
      filename: 'song.mp3',
      data: Buffer.from('ID3-fake-mp3-audio-bytes'),
      kind: 'audio',
      origin: 'character-voice:test',
      shareable: true,
    });
    const singAction = parseAction({
      kind: 'asset_sing',
      title: '深海之歌',
      lyrics: '[verse]\n海风轻轻吹',
      style: '日系民谣',
    });
    assert.equal(singAction.kind, 'asset_sing');

    const vmAction = parseAction({
      kind: 'voice_message',
      id: asset.id,
      nodeId: 'ui-5',
      offsetMs: 5000,
      maxDurationMs: 45000,
    });
    assert.equal(vmAction.kind, 'voice_message');

    const obs: Observation = {
      serial: 'dev-1',
      connected: true,
      package: 'com.tencent.mobileqq',
      width: 1080,
      height: 2400,
      battery: 80,
      temperature: 32,
      sensitive: false,
      fingerprint: 'fp-1',
      observedAt: new Date().toISOString(),
      ui: [
        {
          id: 'ui-5',
          package: 'com.tencent.mobileqq',
          text: '按住说话',
          description: '按住说话',
          resourceId: 'com.tencent.mobileqq:id/press_to_speak',
          className: 'android.widget.Button',
          clickable: true,
          editable: false,
          password: false,
          bounds: [200, 2100, 880, 2240],
        },
      ],
    };

    const verdict = safety.check(vmAction, obs, env.store.config(), null, false);
    assert.equal(verdict.allowed, true);
    assert.equal((verdict.action as any).x, 540);
    assert.equal((verdict.action as any).y, 2170);
  } finally {
    env.cleanup();
  }
});

test('local-cover matches local song folder, caches covers without count limit, and handles missing song gracefully', async () => {
  const env = makeEnv();
  try {
    const refFile = join(env.dir, 'ref.m4a');
    const songDir = join(env.dir, 'songs');
    mkdirSync(songDir, { recursive: true });
    writeFileSync(refFile, Buffer.from('fake-ref-audio-bytes'));
    writeFileSync(join(songDir, '小幸运.mp3'), Buffer.from('fake-song-mp3-bytes'));

    const cfg = env.store.config();
    env.store.saveConfig({
      ...cfg,
      characterVoice: {
        ...cfg.characterVoice,
        singingProvider: 'local-cover',
        coverReferencePath: refFile,
        coverSongDirectory: songDir,
        coverKeepAccompaniment: true,
        coverAutoPitch: true,
      },
    });

    const received: any[] = [];
    const service = new CharacterVoiceService(env.store, env.assets, {
      localCoverRunner: async (payload) => {
        received.push(payload);
        if (payload.sourceKind === 'query' && payload.query === '不存在的冷门歌') {
          throw new Error('没有搜到合适的原曲');
        }
        return {
          data: Buffer.from(`cover-${received.length}-${payload.title}`),
          filename: 'cover.mp3',
          durationMs: 92000,
          sourceTitle: String(payload.title),
          model: 'seed-vc-44k+hdemucs',
          provider: 'local-cover',
        };
      },
    });

    const st = service.status();
    assert.equal(st.singingReady, true);
    assert.equal(st.singing.localSongsCount, 1);

    // 匹配本地歌单里的《小幸运.mp3》
    const c1 = await service.sing({ title: '小幸运', songQuery: '小幸运' });
    assert.equal(c1.ok, true);
    assert.equal(c1.status, 'generated');
    assert.equal(c1.provider, 'local-cover');
    assert.equal(received[0].sourceKind, 'file');
    assert.match(String(received[0].sourceFile), /小幸运\.mp3$/);

    // 二次翻唱同一首歌命中缓存，不再跑 GPU
    const c2 = await service.sing({ title: '小幸运', songQuery: '小幸运' });
    assert.equal(c2.ok, true);
    assert.equal(c2.status, 'cached');
    assert.equal(c2.assetId, c1.assetId);
    assert.equal(received.length, 1);

    // 不在本地歌单则走在线搜歌 query
    const c3 = await service.sing({ title: '起风了', songQuery: '起风了 买辣椒也用券' });
    assert.equal(c3.ok, true);
    assert.equal(received[1].sourceKind, 'query');
    assert.equal(received[1].query, '起风了 买辣椒也用券');

    // 搜不到歌时非中断返回错误
    const miss = await service.sing({ title: '不存在的冷门歌', songQuery: '不存在的冷门歌' });
    assert.equal(miss.ok, false);
    assert.equal(service.status().lastErrors.singing !== null, true);

    // parseAction 允许翻唱动作不传 lyrics
    const parsed = parseAction({ kind: 'asset_sing', title: '小幸运', songQuery: '小幸运 田馥甄', pitchShift: 2 });
    assert.equal(parsed.kind, 'asset_sing');
    assert.equal((parsed as any).songQuery, '小幸运 田馥甄');
    assert.equal((parsed as any).pitchShift, 2);
  } finally {
    env.cleanup();
  }
});
