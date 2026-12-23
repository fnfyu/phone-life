import type { Runtime } from './runtime.js';
import type { Store } from './store.js';
import { computeLifeRhythm } from './life-rhythm.js';

export function createLifeHandlers({
  store,
  runtime,
}: {
  store: Store;
  runtime: Runtime;
}): Record<string, (payload: any, signal: AbortSignal) => Promise<unknown>> {
  return {
    'life-rhythm': async () => {
      return computeLifeRhythm(store, new Date(), runtime.cachedObservation()?.package);
    },
    'curiosity-list': async (payload) => {
      const limit = Number.isInteger(payload?.limit) ? Math.min(100, Math.max(1, payload.limit)) : 30;
      return runtime.lifeStudio.listCuriositySeeds(limit);
    },
    'curiosity-add': async (payload) => {
      if (typeof payload?.topic !== 'string' || !payload.topic.trim())
        throw new Error('好奇心主题不能为空');
      const created = runtime.lifeStudio.applyCuriosityProposal(
        {
          topic: payload.topic,
          sparkReason: typeof payload.sparkReason === 'string' ? payload.sparkReason : '主人一起种下的好奇心种子',
        },
        null,
      );
      if (!created) throw new Error('创建好奇心种子失败');
      return created;
    },
    'curiosity-update': async (payload) => {
      if (typeof payload?.id !== 'string' || !payload.id) throw new Error('种子 id 无效');
      return runtime.lifeStudio.updateCuriosityStatus(payload.id, payload.status, payload.harvestNote);
    },
    'owner-notes': async (payload) => {
      const limit = Number.isInteger(payload?.limit) ? Math.min(100, Math.max(1, payload.limit)) : 40;
      return runtime.lifeStudio.listOwnerNotes(limit);
    },
    'owner-note-drop': async (payload) => {
      return runtime.lifeStudio.addOwnerNote(payload?.content, payload?.kind);
    },
    'owner-note-archive': async (payload) => {
      if (typeof payload?.id !== 'string' || !payload.id) throw new Error('纸条 id 无效');
      return { archived: runtime.lifeStudio.archiveOwnerNote(payload.id) };
    },
    'scrapbook-list': async (payload) => {
      const limit = Number.isInteger(payload?.limit) ? Math.min(200, Math.max(1, payload.limit)) : 50;
      return runtime.lifeStudio.listScrapbook(limit);
    },
    'scrapbook-add': async (payload) => {
      return runtime.lifeStudio.addScrapbookEntry({
        title: payload?.title,
        content: payload?.content,
        quote: payload?.quote,
        mood: payload?.mood,
        tags: payload?.tags,
        assetId: payload?.assetId,
        voiceAssetId: payload?.voiceAssetId,
        source: 'human',
      });
    },
    'scrapbook-delete': async (payload) => {
      if (typeof payload?.id !== 'string' || !payload.id) throw new Error('手账 id 无效');
      return { deleted: runtime.lifeStudio.deleteScrapbookEntry(payload.id) };
    },
    'daily-postcard': async (payload) => {
      return runtime.lifeStudio.buildDailyPostcard(typeof payload?.day === 'string' ? payload.day : undefined);
    },
    'intelligence-telemetry': async () => {
      return runtime.intelligence.telemetry(new Date());
    },
    'export-trajectory': async (payload) => {
      const limit = Number.isInteger(payload?.limit) ? payload.limit : 500;
      return runtime.intelligence.exportTrajectoryDataset(limit);
    },
    'agi-skills': async (payload) => {
      const pkg = typeof payload?.package === 'string' && payload.package.trim() ? payload.package.trim() : undefined;
      return runtime.agiCognition.listSkills(pkg, 60);
    },
    'agi-skill-save': async (payload) => {
      const saved = runtime.agiCognition.applySkillProposal(payload, payload?.package ?? null);
      if (!saved) throw new Error('技能包需要名称与至少一个步骤');
      return saved;
    },
    'agi-facts': async (payload) => {
      return runtime.agiCognition.listFacts({
        includeHistorical: payload?.includeHistorical === true,
        subject: typeof payload?.subject === 'string' ? payload.subject : undefined,
        asOf: typeof payload?.asOf === 'string' ? payload.asOf : undefined,
        limit: Number.isInteger(payload?.limit) ? payload.limit : 80,
      });
    },
    'agi-fact-upsert': async (payload) => {
      const fact = runtime.agiCognition.upsertFact(payload);
      if (!fact && !payload?.invalidateOnly) throw new Error('事实需要主体、关系与内容');
      return fact ?? { invalidated: true };
    },
    'core-memory-list': async () => {
      return runtime.agiCognition.listCoreMemoryBlocks();
    },
    'core-memory-edit': async (payload) => {
      const updated = runtime.agiCognition.editCoreMemoryBlock(
        {
          slot: payload?.slot,
          mode: payload?.mode === 'append' ? 'append' : 'replace',
          content: String(payload?.content ?? ''),
        },
        'owner',
      );
      if (!updated) throw new Error('核心记忆槽位无效');
      return updated;
    },
    'dreams-list': async () => {
      return runtime.agiCognition.listDreams(20);
    },
    'dream-run': async (_payload, signal) => {
      return runtime.runDreamNow(signal);
    },
    'eval-runs': async () => {
      return runtime.agiCognition.listEvalRuns(15);
    },
    'eval-run': async (_payload, signal) => {
      return runtime.runPersonalEvalNow(signal);
    },
    'world-feeds': async () => {
      return runtime.worldFeeds.listFeeds();
    },
    'world-feed-add': async (payload) => {
      return runtime.worldFeeds.addFeed({
        kind: payload?.kind,
        name: payload?.name,
        target: payload?.target,
        intervalMinutes: payload?.intervalMinutes,
      });
    },
    'world-feed-toggle': async (payload) => {
      if (typeof payload?.id !== 'string') throw new Error('感知源 id 无效');
      return { ok: runtime.worldFeeds.toggleFeed(payload.id, Boolean(payload.enabled)) };
    },
    'world-feed-delete': async (payload) => {
      if (typeof payload?.id !== 'string') throw new Error('感知源 id 无效');
      return { deleted: runtime.worldFeeds.deleteFeed(payload.id) };
    },
    'world-feed-refresh': async (payload, signal) => {
      if (typeof payload?.id !== 'string') throw new Error('感知源 id 无效');
      return runtime.worldFeeds.refreshFeed(payload.id, fetch, signal);
    },
    'desktop-chat-history': async (payload) => {
      const limit = Number.isInteger(payload?.limit) ? Math.min(60, Math.max(1, payload.limit)) : 24;
      return runtime.worldFeeds.recentDesktopChats(limit);
    },
    'desktop-chat': async (payload, signal) => {
      const channel = payload?.channel === 'desktop-voice' ? 'desktop-voice' : 'desktop-chat';
      return runtime.desktopChat(payload?.text, channel, signal, {
        ...(typeof payload?.ownerEmotion === 'string' ? { ownerEmotion: payload.ownerEmotion } : {}),
        ...(typeof payload?.proactiveShareId === 'string'
          ? { proactiveShareId: payload.proactiveShareId }
          : {}),
      });
    },
    'desktop-voice-transcribe': async (payload, signal) => {
      return runtime.transcribeDesktopVoice(payload?.pcmBase64, signal);
    },
    'desktop-colisten-ingest': async (payload, signal) => {
      return runtime.ingestDesktopCoListen(payload?.pcmBase64, signal);
    },
    'desktop-colisten-status': async () => {
      return { snippets: runtime.desktopCoListenContext() };
    },
    'desktop-colisten-clear': async () => {
      runtime.clearDesktopCoListen();
      return { ok: true };
    },
    'visual-memories': async (payload, signal) => {
      const limit = Number.isInteger(payload?.limit) ? Math.min(60, Math.max(1, payload.limit)) : 24;
      const query = typeof payload?.query === 'string' ? payload.query.trim() : '';
      if (query) {
        return runtime.visualMemory.search(query, {
          package: typeof payload?.package === 'string' ? payload.package : undefined,
          limit,
          signal,
        });
      }
      return runtime.visualMemory.list(limit, true);
    },
    'visual-memory-delete': async (payload) => {
      if (typeof payload?.id !== 'string' || !payload.id) throw new Error('视觉记忆 id 无效');
      return { deleted: runtime.visualMemory.delete(payload.id) };
    },
    'ui-state-graph': async (payload) => {
      const limit = Number.isInteger(payload?.limit) ? Math.min(20, Math.max(1, payload.limit)) : 8;
      return runtime.uiStateGraph.summary(limit);
    },
    'proactive-shares': async (payload) => {
      const limit = Number.isInteger(payload?.limit) ? Math.min(12, Math.max(1, payload.limit)) : 12;
      return runtime.proactiveShares.list(limit);
    },
    'proactive-share-ack': async (payload) => {
      if (typeof payload?.id !== 'string' || typeof payload?.status !== 'string')
        throw new Error('分享确认参数无效');
      const updated = runtime.proactiveShares.ack(payload.id, payload.status as any);
      return { ok: Boolean(updated), item: updated };
    },
    'desktop-copresence': async (payload, signal) => {
      return runtime.desktopCoPresence(
        payload?.screenshotBase64,
        typeof payload?.windowHint === 'string' ? payload.windowHint : '',
        signal,
      );
    },
    experience: async (payload, signal) => {
      let value: unknown;
      value = {
        procedures: runtime.experience.procedures(),
        tips: runtime.experience.tips(),
        trials: runtime.experience.recentTrials(undefined, 40),
      };
      return value;
    },
    life: async (payload, signal) => {
      let value: unknown;
      value = runtime.snapshot().life;
      return value;
    },
    'life-plans': async (payload, signal) => {
      let value: unknown;
      value = runtime.continuity.plans();
      return value;
    },
    'save-life-plan': async (payload, signal) => {
      let value: unknown;
      value = runtime.continuity.save(payload, 'human');
      runtime.notebook.sync();
      return value;
    },
    'cancel-life-plan': async (payload, signal) => {
      let value: unknown;
      if (typeof payload?.id !== 'string') throw new Error('计划id无效');
      value = runtime.continuity.save({ id: payload.id, status: 'cancelled' }, 'human');
      runtime.notebook.sync();
      return value;
    },
    'notebook-status': async (payload, signal) => {
      let value: unknown;
      value = runtime.notebook.status();
      return value;
    },
    'notebook-sync': async (payload, signal) => {
      let value: unknown;
      value = runtime.notebook.sync();
      runtime.cognition.synchronize(true);
      return value;
    },
    'notebook-list': async (payload, signal) => {
      let value: unknown;
      runtime.notebook.sync();
      value = runtime.notebook.list();
      return value;
    },
    'notebook-read': async (payload, signal) => {
      let value: unknown;
      value = runtime.notebook.read(payload?.path);
      return value;
    },
    'notebook-save': async (payload, signal) => {
      let value: unknown;
      value = runtime.notebook.save(payload?.path, payload?.content, payload?.expectedRevision);
      runtime.cognition.synchronize(true);
      runtime.invalidateMemoryDecision();
      return value;
    },
    'notebook-search': async (payload, signal) => {
      let value: unknown;
      if (typeof payload?.query !== 'string' || payload.query.length > 500)
        throw new Error('检索文字最多500字');
      runtime.notebook.sync();
      value = runtime.notebook.search(payload.query, 20);
      return value;
    },
    journal: async (payload, signal) => {
      let value: unknown;
      const limit = payload?.limit ?? 100;
      if (!Number.isInteger(limit) || limit < 1 || limit > 500)
        throw new Error('日记数量须为 1–500 的整数');
      value = store.journalEntries(limit);
      return value;
    },
    'write-diary': async (payload, signal) => {
      let value: unknown;
      if (
        typeof payload?.content !== 'string' ||
        !payload.content.trim() ||
        payload.content.length > 1800
      )
        throw new Error('日记须为 1–1800 字');
      if (
        payload.mood !== undefined &&
        (typeof payload.mood !== 'string' || payload.mood.length > 80)
      )
        throw new Error('心情最多 80 字');
      value = store.writeDiary(payload.content, payload.mood ?? '');
      runtime.cognition.synchronize(true);
      runtime.invalidateMemoryDecision();
      return value;
    },
    'delete-diary': async (payload, signal) => {
      let value: unknown;
      if (!Number.isInteger(payload?.id) || payload.id < 1) throw new Error('日记 id 无效');
      const deleted = store.deleteDiary(payload.id);
      const deletedIds = deleted ? runtime.cognition.sourceRemoved('journal:' + payload.id) : [];
      value = { deleted, deletedIds };
      runtime.invalidateMemoryDecision();
      return value;
    },
    conversations: async (payload, signal) => {
      let value: unknown;
      value = store.conversations();
      return value;
    },
    'bind-conversation': async (payload, signal) => {
      let value: unknown;
      if (
        typeof payload?.id !== 'string' ||
        !payload.id.trim() ||
        (payload.personId !== null &&
          (typeof payload.personId !== 'string' || !payload.personId.trim()))
      )
        throw new Error('会话 id 与人物 id 格式无效');
      value = store.bindConversation(payload.id, payload.personId);
      runtime.cognition.synchronize(true);
      runtime.invalidateMemoryDecision();
      return value;
    },
    history: async (payload, signal) => {
      let value: unknown;
      value =
        payload?.scope === 'timeline'
          ? store.timelineEvents(payload?.limit, payload?.before)
          : store.events(payload?.limit, payload?.before);
      return value;
    },
    goals: async (payload, signal) => {
      let value: unknown;
      value = store.goals();
      return value;
    },
    'human-goal': async (payload, signal) => {
      let value: unknown;
      if (typeof payload?.title !== 'string' || !payload.title.trim())
        throw new Error('目标不能为空');
      value = runtime.addHumanGoal(payload.title);
      return value;
    },
    'resume-goal': async (payload, signal) => {
      let value: unknown;
      const g = store.goals().find((g) => g.id === payload?.id);
      if (!g) throw new Error('目标不存在');
      const current = store.activeGoal();
      if (current) store.updateGoal(current.id, { status: 'paused' });
      value = store.updateGoal(g.id, { status: 'active' });
      return value;
    },
    memories: async (payload, signal) => {
      let value: unknown;
      value = store.memories(payload?.query ?? '', 100);
      return value;
    },
    people: async (payload, signal) => {
      let value: unknown;
      value = store.companionPeople(payload?.limit ?? 100);
      return value;
    },
    'save-person': async (payload, signal) => {
      let value: unknown;
      if (
        typeof payload?.id !== 'string' ||
        typeof payload?.name !== 'string' ||
        !payload.id.trim() ||
        !payload.name.trim()
      )
        throw new Error('人物 id 与名字不能为空');
      for (const k of ['trait', 'fact', 'topic', 'pending'])
        if (payload[k] !== undefined && (typeof payload[k] !== 'string' || payload[k].length > 240))
          throw new Error('人物记忆字段格式无效');
      value = store.rememberCompanion(payload.id.slice(0, 100), {
        name: payload.name.slice(0, 80),
        trait: payload.trait,
        fact: payload.fact,
        topic: payload.topic,
        pending: payload.pending,
      });
      runtime.cognition.synchronize(true);
      runtime.invalidateMemoryDecision();
      return value;
    },
    'delete-person': async (payload, signal) => {
      let value: unknown;
      if (typeof payload?.id !== 'string') throw new Error('人物 id 无效');
      const deleted = store.deleteCompanionPerson(payload.id);
      const deletedIds = deleted ? runtime.cognition.sourceRemoved('person:' + payload.id) : [];
      value = { deleted, deletedIds };
      runtime.invalidateMemoryDecision();
      return value;
    },
    'delete-memory': async (payload, signal) => {
      let value: unknown;
      if (typeof payload?.id !== 'string' || !payload.id) throw Error('记忆id无效');
      value = { deleted: true, ...runtime.cognition.forgetMemory(payload.id) };
      runtime.invalidateMemoryDecision();
      runtime.notebook.sync();
      return value;
    },
  };
}
