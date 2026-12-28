import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttentionInbox } from '../src/attention.js';
import { AttentionDynamics } from '../src/attention-state.js';
import { CognitiveMemory } from '../src/cognitive-memory.js';
import { Continuity } from '../src/continuity.js';
import { ExecutionProgress } from '../src/execution-progress.js';
import { ExperienceMemory } from '../src/experience.js';
import { LivedMemory } from '../src/lived-memory.js';
import { MemoryAgent } from '../src/memory-agent.js';
import { parseTickDecision, perceiveTick, thinkTick } from '../src/runtime-mind.js';
import { renderInputHint, renderStuckNotice } from '../src/runtime-prompt.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Observation } from '../src/types.js';

const futureIso = () => new Date(Date.now() + 60_000).toISOString();
const pastIso = () => new Date(Date.now() - 60_000).toISOString();

test('renderInputHint turns structured facts into prompt wording and respects freeRoam / expiry', () => {
  const sendHint = renderInputHint(
    { at: new Date().toISOString(), until: futureIso(), kind: 'send', code: 'CHAT_SCOPE_CHANGED' },
    { freeRoam: false },
  );
  assert.equal(sendHint?.kind, 'send');
  assert.equal(sendHint?.code, 'CHAT_SCOPE_CHANGED');
  assert.match(sendHint?.text ?? '', /像人一样来/);

  const freeMissingTarget = renderInputHint(
    { at: new Date().toISOString(), until: futureIso(), kind: 'send', status: 'needs-send-target' },
    { freeRoam: true },
  );
  assert.equal(freeMissingTarget?.status, 'needs-send-target');
  assert.match(freeMissingTarget?.text ?? '', /发送按钮/);

  // Focus hints are suppressed in freeRoam and expired hints always clear.
  assert.equal(
    renderInputHint(
      { at: new Date().toISOString(), until: futureIso(), kind: 'focus', code: 'INPUT_NOT_FOCUSED' },
      { freeRoam: true },
    ),
    null,
  );
  assert.equal(
    renderInputHint(
      { at: new Date().toISOString(), until: pastIso(), kind: 'focus', code: 'INPUT_NOT_FOCUSED' },
      { freeRoam: false },
    ),
    null,
  );
});

test('renderStuckNotice hides shelved-method guidance in freeRoam while keeping structured notice in normal mode', () => {
  const fact = {
    at: new Date().toISOString(),
    until: futureIso(),
    reason: '能力缺口',
    alternatives: ['换入口'],
  };
  assert.equal(renderStuckNotice(fact, { freeRoam: true }), null);
  assert.deepEqual(renderStuckNotice(fact, { freeRoam: false }), fact);
  assert.equal(renderStuckNotice({ ...fact, until: pastIso() }, { freeRoam: false }), null);
});

test('perceiveTick and thinkTick run purely from a fixed observation without touching a device', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-runtime-mind-'));
  const store = new Store(dir);
  const cognition = new CognitiveMemory(store, undefined, () => store.config().cognition);
  try {
    const config = {
      ...structuredClone(defaultConfig),
      serial: 'FIXTURE',
      freeRoam: true,
      dataConsent: true,
      dedicatedDeviceConfirmed: true,
      cognition: { ...defaultConfig.cognition, enabled: false },
      models: { planning: { provider: 'fixture', model: 'brain' }, vision: null, summary: null },
    };
    store.saveConfig(config);
    const observation: Observation = {
      serial: 'FIXTURE',
      connected: true,
      package: 'org.example.reader',
      battery: 85,
      temperature: 28,
      width: 1080,
      height: 1920,
      screenshot: 'ZmFrZQ==',
      ui: [
        {
          id: 'ui-1',
          text: '开始阅读',
          description: '',
          resourceId: 'btn_read',
          className: 'android.widget.Button',
          package: 'org.example.reader',
          bounds: [100, 200, 400, 300],
          clickable: true,
          editable: false,
          password: false,
        },
      ],
      observedAt: new Date().toISOString(),
      fingerprint: 'reader-home',
    };
    const perceived = await perceiveTick(
      {
        store,
        continuity: new Continuity(store),
        attention: new AttentionInbox(store),
        attentionDynamics: new AttentionDynamics(store),
        experience: new ExperienceMemory(store),
        executionProgress: new ExecutionProgress(store),
        livedMemory: new LivedMemory(store),
        cognition,
        memoryAgent: new MemoryAgent(store, cognition),
        askSummary: async () => '{}',
      },
      {
        config,
        observation,
        goal: undefined,
        canUseImage: true,
        pendingTextTargets: null,
        signal: new AbortController().signal,
      },
    );
    assert.equal(perceived.decisionHasImage, true);
    assert.equal(perceived.observation.package, 'org.example.reader');

    let recordedVision: boolean | undefined;
    let passedScreenshot: string | undefined;
    const decision = await thinkTick(
      {
        store,
        perception: {
          intentForNode: () => undefined,
          recordDecision: (_m, _p, vision) => {
            recordedVision = vision;
          },
        },
        buildPrompt: (p) => 'prompt:' + p.observation.package,
        ask: async (_prompt, _cfg, _sig, screenshot) => {
          passedScreenshot = screenshot;
          return JSON.stringify({
            reason: '先点开阅读',
            outcome: 'continue',
            action: { kind: 'tap', nodeId: 'ui-1' },
          });
        },
      },
      perceived,
      performance.now(),
      new AbortController().signal,
    );
    assert.equal(passedScreenshot, 'ZmFrZQ==');
    assert.equal(recordedVision, true);
    assert.equal(decision.outcome, 'continue');
    assert.deepEqual(decision.action, { kind: 'tap', nodeId: 'ui-1' });
    assert.ok(store.events(20).some((e) => e.kind === 'screen-observation-timing' && e.data.status === 'ok'));
  } finally {
    cognition.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseTickDecision accepts rest and infers continue/reason in freeRoam without needing Runtime', () => {
  const d1 = parseTickDecision(
    JSON.stringify({ reason: '想歇会', outcome: 'rest', restSeconds: 120 }),
    true,
    null,
    () => undefined,
  );
  assert.equal(d1.outcome, 'rest');
  assert.equal(d1.restSeconds, 120);

  const d2 = parseTickDecision(
    JSON.stringify({ evaluation: '直接返回上一页', action: { kind: 'key', key: 'back' } }),
    true,
    null,
    () => undefined,
  );
  assert.equal(d2.outcome, 'continue');
  assert.equal(d2.reason, '直接返回上一页');
  assert.deepEqual(d2.action, { kind: 'key', key: 'back' });
});

test('perceiveTick skips automatic MemoryAgent strong-cue lookup on casual non-chat feeds but runs for human goals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-runtime-mind-ma-'));
  const store = new Store(dir);
  const cognition = new CognitiveMemory(store, undefined, () => store.config().cognition);
  const memoryAgent = new MemoryAgent(store, cognition);
  try {
    const oldIso = new Date(Date.now() - 3600_000).toISOString();
    store.remember('episodic', '上次看到那个独立游戏小蓝鲸的新关卡，记得继续体验一下', 0.8, 0.9, 'feed');
    store.db.prepare('UPDATE memories SET createdAt=?, updatedAt=?').run(oldIso, oldIso);

    const config = {
      ...structuredClone(defaultConfig),
      serial: 'FIXTURE',
      freeRoam: true,
      dataConsent: true,
      dedicatedDeviceConfirmed: true,
      cognition: { ...defaultConfig.cognition, enabled: true, memoryAgentEnabled: true },
      models: {
        planning: { provider: 'fixture', model: 'brain' },
        vision: null,
        summary: { provider: 'fixture', model: 'sum' },
      },
    };
    store.saveConfig(config);

    const feedObs: Observation = {
      serial: 'FIXTURE',
      connected: true,
      package: 'com.ss.android.ugc.aweme',
      battery: 85,
      temperature: 28,
      width: 1080,
      height: 1920,
      screenshot: 'ZmFrZQ==',
      ui: [
        {
          id: 'ui-1',
          text: '上次看到那个小蓝鲸新关卡继续聊聊',
          description: '',
          resourceId: 'tv_feed',
          className: 'android.widget.TextView',
          package: 'com.ss.android.ugc.aweme',
          bounds: [40, 200, 900, 320],
          clickable: false,
          editable: false,
          password: false,
        },
      ],
      observedAt: new Date().toISOString(),
      fingerprint: 'feed-strong-cue',
    };

    let summaryCalls = 0;
    const baseDeps = {
      store,
      continuity: new Continuity(store),
      attention: new AttentionInbox(store),
      attentionDynamics: new AttentionDynamics(store),
      experience: new ExperienceMemory(store),
      executionProgress: new ExecutionProgress(store),
      livedMemory: new LivedMemory(store),
      cognition,
      memoryAgent,
      askSummary: async () => {
        summaryCalls++;
        return JSON.stringify({ selected: [] });
      },
    };

    // Casual autonomous feed browse: does not invoke background MemoryAgent even with cue words
    await perceiveTick(baseDeps, {
      config,
      observation: feedObs,
      goal: undefined,
      canUseImage: true,
      pendingTextTargets: null,
      signal: new AbortController().signal,
    });
    await memoryAgent.settle();
    assert.equal(summaryCalls, 0);

    // Human-directed goal: triggers MemoryAgent strong-cue lookup
    await perceiveTick(baseDeps, {
      config,
      observation: feedObs,
      goal: {
        id: 'goal-human-1',
        source: 'human',
        title: '看看小蓝鲸新关卡',
        reason: '主人提到过',
        status: 'active',
        actions: 0,
        budget: 10,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      canUseImage: true,
      pendingTextTargets: null,
      signal: new AbortController().signal,
    });
    await memoryAgent.settle();
    assert.equal(summaryCalls, 1);
  } finally {
    cognition.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
