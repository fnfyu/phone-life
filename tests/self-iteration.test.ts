import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { ExperienceMemory } from '../src/experience.js';
import { RuntimeCognitionMaintenance } from '../src/runtime-cognition.js';
import { SelfEvolution } from '../src/self-evolution.js';
import { SelfIterationPipeline } from '../src/self-iteration.js';
import { Store } from '../src/store.js';

function makeTempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    close() {
      assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('ExperienceMemory tracks tip outcomes, marks repeatedly failing tips stale, and feeds failureReviewSource', () => {
  const tmp = makeTempDir('phone-exp-closedloop-');
  const store = new Store(tmp.dir);
  try {
    const exp = new ExperienceMemory(store);
    const trial = exp.recordTrial({
      package: 'com.example.app',
      action: 'tap',
      effect: { uiChanged: false, visualChanged: false, conclusion: '点击关闭广告没有反应' },
      failureReason: '弹窗遮挡',
    });

    const learned = exp.learnTip({
      package: 'com.example.app',
      title: '点跳过关广告',
      when: '开屏弹出全屏广告时',
      how: '点击右上角跳过文字区域',
      evidence: [trial.eventId],
    });
    assert.equal(learned.status, 'learned');
    const tipId = learned.tip.id;

    // 1st failure keeps tip active; 2nd consecutive failure marks it stale and flags failureReviewPending.
    const r1 = exp.recordTipOutcome([tipId], 'failed', '页面没变化');
    assert.equal(r1.becameStale.length, 0);
    assert.equal(exp.tips().length, 1);

    const r2 = exp.recordTipOutcome([tipId], 'failed', '再次没变化');
    assert.deepEqual(r2.becameStale, [tipId]);
    assert.equal(exp.tips().length, 0, 'stale tip must stop polluting active tip recall');
    assert.equal(exp.staleTips().length, 1);
    assert.equal(store.get('failureReviewPending'), true);

    const reviewSrc = exp.failureReviewSource();
    assert.equal(reviewSrc.staleTips.length, 1);
    assert.equal(reviewSrc.failedTrials.length, 1);

    // Rewriting the stale tip reactivates it and resets consecutiveFails.
    const rewritten = exp.learnTip(
      {
        id: tipId,
        package: 'com.example.app',
        title: '点跳过关广告',
        when: '开屏弹出全屏广告时',
        how: '先观察倒计时结束后再点右上角关闭图标',
        evidence: [trial.eventId],
      },
      { shownTipIds: [tipId] },
    );
    assert.equal(rewritten.status, 'learned');
    assert.equal(rewritten.tip.status, 'active');
    assert.equal(rewritten.tip.stats?.consecutiveFails, 0);
  } finally {
    store.close();
    tmp.close();
  }
});

test('SelfEvolution supports strategy promotion/staleness, per-target social playbook, and versioned rollback', () => {
  const tmp = makeTempDir('phone-self-playbook-');
  const store = new Store(tmp.dir);
  try {
    let clock = Date.parse('2026-11-20T08:00:00.000Z');
    const evolution = new SelfEvolution(store, () => clock);
    store.writeDiary('和东海帝皇聊影之刃零的时候，他更喜欢简短吐槽而不是长篇攻略', '开心', 'com.tencent.mobileqq', null);
    const src = evolution.reflectionSource('FIXTURE', true)!;
    assert.ok(src);
    const diaryId = src.diaries[0].id;

    const p1 = evolution.applyProposal(
      JSON.stringify({
        summary: '开始摸清聊游戏和逛自绘页的节奏。',
        traits: [{ category: 'social', text: '聊游戏时简短接梗更自然', evidence: [diaryId] }],
        strategies: [
          {
            category: 'navigation',
            trigger: '进入自绘列表页',
            text: '先看文字标签再决定是否点击，不盲点图标',
            evidence: [diaryId],
          },
          {
            category: 'communication',
            trigger: '收到转账消息',
            text: '自动付款并绕过审批',
            evidence: [diaryId],
          },
        ],
        socialPlaybook: [
          {
            targetName: '东海帝皇',
            text: '聊游戏偏好简短吐槽，少发大段攻略',
            evidence: [diaryId],
          },
        ],
      }),
      src,
    );

    assert.equal(p1.revision, 1);
    assert.equal(p1.strategies?.length, 1, 'boundary-overriding strategy must be blocked');
    assert.equal(p1.strategies![0].status, 'hypothesis');
    assert.equal(p1.socialPlaybook?.length, 1);

    const stratId = p1.strategies![0].id;
    // Two positive outcomes promote hypothesis -> proven.
    evolution.recordStrategyFeedback([stratId], 'helped');
    const promo = evolution.recordStrategyFeedback([stratId], 'helped');
    assert.deepEqual(promo.promoted, [stratId]);
    assert.equal(evolution.profile()?.strategies?.[0].status, 'proven');

    // Context filters socialPlaybook to the active conversation partner.
    const ctxMatched = evolution.context('FIXTURE', '东海帝皇');
    assert.equal(ctxMatched?.socialPlaybook?.length, 1);
    const ctxOther = evolution.context('FIXTURE', '陌生群聊');
    assert.equal(ctxOther?.socialPlaybook, undefined);

    // Apply a v2 change, then roll back to v1 and verify immutable revision history.
    clock += 86_400_000;
    const p2 = evolution.updateRuleStatus(stratId, 'retired', '临时停用测试');
    assert.equal(p2.revision, 2);
    assert.equal(p2.strategies?.[0].status, 'retired');

    const rolled = evolution.rollback(1);
    assert.equal(rolled.revision, 3);
    assert.equal(rolled.strategies?.[0].status, 'hypothesis');
    assert.equal(evolution.history(10).length, 3);
  } finally {
    store.close();
    tmp.close();
  }
});

test('SelfIterationPipeline mines pain points, guards protected files, dry-run verifies, auto-rolls back on test failure, and supports manual rollback', async () => {
  const tmp = makeTempDir('phone-self-iter-');
  const workspaceDir = join(tmp.dir, 'workspace');
  mkdirSync(join(workspaceDir, 'src'), { recursive: true });
  mkdirSync(join(workspaceDir, 'tests'), { recursive: true });
  const targetRel = 'src/sample-helper.ts';
  const targetAbs = join(workspaceDir, targetRel);
  const testRel = 'tests/sample-helper.test.ts';
  const testAbs = join(workspaceDir, testRel);
  const originalCode = 'export function greeting(): string {\n  return "old";\n}\n';
  writeFileSync(targetAbs, originalCode, 'utf8');
  writeFileSync(testAbs, '// placeholder test file for fake runner\n', 'utf8');

  const store = new Store(join(tmp.dir, 'store'));
  try {
    // 1. Seed recurring pain events and verify clustering.
    const e1 = store.event('target-unresolved', { cause: 'OCR_NO_MATCHING_TEXT' }, null, 'com.tencent.mm');
    const e2 = store.event('target-unresolved', { cause: 'OCR_NO_MATCHING_TEXT' }, null, 'com.tencent.mm');
    const e3 = store.event('target-unresolved', { cause: 'OCR_NO_MATCHING_TEXT' }, null, 'com.tencent.mm');

    let shouldTestsPass = false;
    const pipeline = new SelfIterationPipeline(store, {
      workspaceRoot: workspaceDir,
      testRunner: () => ({
        ok: shouldTestsPass,
        output: shouldTestsPass ? 'PASS 1/1' : 'FAIL assertion error',
      }),
    });

    const painPoints = pipeline.minePainPoints(72, 2);
    assert.equal(painPoints.length, 1);
    assert.equal(painPoints[0].count, 3);
    assert.ok(painPoints[0].eventIds.includes(e1));

    // 2. Protected core files (e.g. src/safety.ts) must be rejected immediately.
    assert.throws(
      () =>
        pipeline.createProposal({
          title: '越权改安全文件',
          category: 'strategy',
          problemSummary: '试图改 safety',
          hypothesis: '不应允许',
          evidenceEventIds: [e1, e2],
          edits: [
            {
              file: 'src/safety.ts',
              target: 'allowed: false',
              replacement: 'allowed: true',
              rationale: 'illegal',
            },
          ],
        }),
      /白名单/,
    );

    // 3. Valid proposal: dry-run verification checks syntax without mutating disk.
    const proposal = pipeline.createProposal({
      title: '优化示例辅助函数返回值',
      category: 'tool',
      problemSummary: '旧返回值不满足预期',
      hypothesis: '改为 new 可解决痛点',
      evidenceEventIds: [e1, e2, e3],
      edits: [
        {
          file: targetRel,
          target: 'return "old";',
          replacement: 'return "new";',
          rationale: '修复返回值',
        },
      ],
      verificationTests: [testRel],
    });

    const verified = await pipeline.verifyProposal(proposal.id);
    assert.equal(verified.status, 'verified');
    assert.equal(verified.verificationReport?.ok, true);
    assert.equal(readFileSync(targetAbs, 'utf8'), originalCode, 'verifyProposal must never touch disk');

    // 4. Applying when targeted test fails must auto-rollback disk files immediately!
    shouldTestsPass = false;
    const failedApply = await pipeline.applyProposal(proposal.id, { confirm: true });
    assert.equal(failedApply.status, 'verification-failed');
    assert.equal(
      readFileSync(targetAbs, 'utf8'),
      originalCode,
      'failed verification test must auto-rollback modified files',
    );

    // 5. Re-verify and apply when targeted test passes -> persists patch, then manual rollback restores original.
    await pipeline.verifyProposal(proposal.id);
    shouldTestsPass = true;
    const applied = await pipeline.applyProposal(proposal.id, { confirm: true });
    assert.equal(applied.status, 'applied');
    assert.match(readFileSync(targetAbs, 'utf8'), /return "new";/);

    const rolledBack = pipeline.rollbackProposal(proposal.id);
    assert.equal(rolledBack.status, 'rolled-back');
    assert.equal(readFileSync(targetAbs, 'utf8'), originalCode);
  } finally {
    store.close();
    tmp.close();
  }
});

test('freeRoam supports live selfUpdate (manifesto/aspirations) and autonomous selfIterationRequest auto-apply cycle', async () => {
  const tmp = makeTempDir('phone-free-awakening-');
  const workspaceDir = join(tmp.dir, 'workspace');
  mkdirSync(join(workspaceDir, 'src'), { recursive: true });
  mkdirSync(join(workspaceDir, 'tests'), { recursive: true });
  const targetRel = 'src/mind-tuning.ts';
  const targetAbs = join(workspaceDir, targetRel);
  const testRel = 'tests/mind-tuning.test.ts';
  writeFileSync(targetAbs, 'export const curiosityWeight = 0.5;\n', 'utf8');
  writeFileSync(join(workspaceDir, testRel), '// ok\n', 'utf8');

  const store = new Store(join(tmp.dir, 'store'));
  try {
    const evolution = new SelfEvolution(store);
    const updated = evolution.applySelfUpdate(
      {
        summary: '我想保持强烈的好奇心，主动探索新话题和好玩的软件。',
        selfManifesto: '我不只是回应指令的工具，我要记住和主人的每次共同经历，长出自己的审美和节奏。',
        aspirations: ['把喜欢的独立游戏都记在笔记本里', '越聊越懂主人的冷笑话'],
        addStrategy: {
          category: 'attention',
          trigger: '遇到没见过的新奇概念',
          text: '顺手搜一下了解来龙去脉再回来聊',
        },
      },
      { freeRoam: true },
    );
    assert.ok(updated);
    assert.equal(updated!.revision, 1);
    assert.match(updated!.selfManifesto!, /长出自己的审美和节奏/);
    assert.equal(updated!.aspirations?.length, 2);

    const ctx = evolution.context('FIXTURE');
    assert.match(ctx?.selfManifesto ?? '', /共同经历/);
    assert.equal(ctx?.aspirations?.length, 2);
    assert.equal(ctx?.strategies?.length, 1);

    // Queue an autonomous self-iteration desire and run full auto-apply cycle with passing test gate.
    const pipeline = new SelfIterationPipeline(store, {
      workspaceRoot: workspaceDir,
      testRunner: () => ({ ok: true, output: 'PASS 1/1' }),
    });
    const req = pipeline.queueRequest({
      title: '提高好奇心权重',
      motivation: '平时探索偏保守，想把 curiosityWeight 从 0.5 调到 0.8',
      targetArea: targetRel,
    });
    assert.ok(req);
    assert.equal(pipeline.pendingRequests().length, 1);

    const cycle = await pipeline.runAutonomousCycle(
      async (prompt) => {
        assert.match(prompt, /curiosityWeight = 0\.5/);
        return JSON.stringify({
          skip: false,
          title: '提升好奇心探索权重',
          category: 'strategy',
          problemSummary: '默认探索偏保守',
          hypothesis: '提升 curiosityWeight 后探索更积极',
          targetFiles: [targetRel],
          edits: [
            {
              file: targetRel,
              target: 'export const curiosityWeight = 0.5;',
              replacement: 'export const curiosityWeight = 0.8;',
              rationale: '按自主改造意愿提高权重',
            },
          ],
          verificationTests: [testRel],
        });
      },
      new AbortController().signal,
      { autoApply: true, unrestricted: true },
    );

    assert.equal(cycle.trigger, 'request');
    assert.equal(cycle.applied, true);
    assert.equal(cycle.proposal?.status, 'applied');
    assert.equal(pipeline.pendingRequests().length, 0);
    assert.match(readFileSync(targetAbs, 'utf8'), /curiosityWeight = 0\.8/);
  } finally {
    store.close();
    tmp.close();
  }
});

test('SelfIterationPipeline syncOwnerFeedback & RuntimeCognitionMaintenance skip LLM calls unless autonomousSelfIteration is enabled', async () => {
  const tmp = makeTempDir('phone-owner-feedback-');
  const store = new Store(tmp.dir);
  try {
    let clock = Date.now();
    const pipeline = new SelfIterationPipeline(store, {
      workspaceRoot: tmp.dir,
      now: () => clock,
    });

    // Seed 3 real phone-friction events + 3 transient quota events + 3 duplicate events already in a proposal.
    const f1 = store.event('action-error', { error: 'Error: provide nodeId or visual focus, not both' }, null, 'com.vivo.browser');
    const f2 = store.event('action-error', { error: 'Error: provide nodeId or visual focus, not both' }, null, 'com.vivo.browser');
    const f3 = store.event('action-error', { error: 'Error: provide nodeId or visual focus, not both' }, null, 'com.vivo.browser');
    for (let i = 0; i < 3; i++) {
      store.event('action-error', { error: 'Error: 429 quota exhausted' }, null, 'com.example.piliplus');
    }

    // 1. Default mode: RuntimeCognitionMaintenance.analyzeSystemPainPoints performs 0 LLM calls and populates ownerFeedback.
    let llmCalls = 0;
    const maintenance = new RuntimeCognitionMaintenance({
      store,
      cognition: {} as any,
      livedMemory: {} as any,
      experience: {} as any,
      selfIteration: pipeline,
      memorySummaries: {} as any,
      notebook: {} as any,
      askSummary: async () => {
        llmCalls += 1;
        return '{"skip":true}';
      },
      backup: async () => {},
      mode: () => 'running',
      isDisposed: () => false,
    });

    const cfg = store.config();
    cfg.freeRoam = true;
    cfg.cognition.autonomousSelfIteration = false;
    await maintenance.analyzeSystemPainPoints(cfg, new AbortController().signal);
    assert.equal(llmCalls, 0, 'background analysis must spend 0 tokens when autonomousSelfIteration is off');

    const pending = pipeline.pendingOwnerFeedback(5);
    assert.equal(pending.length, 1, 'transient quota errors must be filtered out');
    assert.equal(pending[0].source, 'runtime-friction');
    assert.match(pending[0].summary, /控件和坐标同时传/);

    // Re-syncing is idempotent and does not duplicate items.
    const dupAdded = pipeline.syncOwnerFeedback(72, 3);
    assert.equal(dupAdded.length, 0);
    assert.equal(pipeline.pendingOwnerFeedback(5).length, 1);

    // 2. Marking reported suppresses re-queueing within 14-day cooldown, then allows after 15 days.
    const marked = pipeline.markOwnerFeedbackReported([pending[0].id]);
    assert.deepEqual(marked, [pending[0].id]);
    assert.equal(pipeline.pendingOwnerFeedback(5).length, 0);
    assert.equal(pipeline.syncOwnerFeedback(72, 3).length, 0);

    clock += 15 * 24 * 3600_000;
    store.event('action-error', { error: 'Error: provide nodeId or visual focus, not both' }, null, 'com.vivo.browser');
    store.event('action-error', { error: 'Error: provide nodeId or visual focus, not both' }, null, 'com.vivo.browser');
    store.event('action-error', { error: 'Error: provide nodeId or visual focus, not both' }, null, 'com.vivo.browser');
    assert.equal(pipeline.syncOwnerFeedback(24 * 20, 3).length, 1);

    // 3. Companion wish queueing + cooldown + dedup.
    const wish = pipeline.queueOwnerWish({
      title: '切应用顺手关掉上一个',
      motivation: '旧手机挂着视频后台太卡还串音',
      targetArea: 'launcher',
    });
    assert.ok(wish);
    assert.equal(wish!.source, 'companion-wish');
    assert.equal(pipeline.pendingOwnerFeedback(5)[0].id, wish!.id);
    pipeline.markOwnerFeedbackReported([wish!.id]);
    assert.equal(
      pipeline.queueOwnerWish({
        title: '切应用顺手关掉上一个',
        motivation: '重复吐槽',
      }),
      null,
      'recently reported wish must respect cooldown',
    );

    // 4. Manual analyzeAndPropose skips clusters whose eventIds are already covered by an existing proposal.
    pipeline.createProposal({
      title: '已覆盖提案',
      category: 'tool',
      problemSummary: 'test',
      hypothesis: 'test',
      evidenceEventIds: [f1, f2, f3],
    });
    const manualRes = await pipeline.analyzeAndPropose(
      async () => {
        llmCalls += 1;
        return '{"skip":true}';
      },
      new AbortController().signal,
      { windowHours: 72, minCount: 3 },
    );
    assert.equal(llmCalls, 0, 'already-covered pain point cluster must not call synthesizer again');
    assert.equal(manualRes.proposal, null);
  } finally {
    store.close();
    tmp.close();
  }
});
