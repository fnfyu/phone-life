import { createHash } from 'node:crypto';
import type { ExperienceTrial, PracticalTip, ProceduralExperience } from './experience.js';
import { MAX_DOCUMENTS, MAX_FILE, MAX_TOTAL } from './notebook-limits.js';
import type { EmergentSelfProfile } from './self-evolution.js';
import { redact, type Store } from './store.js';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
type Generated = { path: string; content: string };
const PART_BYTES = 128 * 1024;

export function generateNotebookDocuments(store: Store): Generated[] {
  const documents: Generated[] = [];
  let bytes = 0;
  const push = (path: string, content: string) => {
    bytes += Buffer.byteLength(content);
    if (documents.length >= MAX_DOCUMENTS || bytes > MAX_TOTAL)
      throw new Error('Notebook generated content exceeds budget');
    documents.push({ path, content });
  };
  const parts = (base: string, title: string, sections: Iterable<string>) => {
    let part = 1;
    let body = `# ${redact(title)}\n\n`;
    const flush = () => {
      push(part === 1 ? `${base}.md` : `${base}-${part}.md`, body);
      part++;
      body = `# ${redact(title)} (part ${part})\n\n`;
    };
    for (const section of sections) {
      if (
        Buffer.byteLength(body) + Buffer.byteLength(section) > PART_BYTES &&
        body.includes('\n\n## ')
      )
        flush();
      if (Buffer.byteLength(section) > MAX_FILE - PART_BYTES)
        throw new Error('Notebook generated entry exceeds file limit');
      body += section;
    }
    flush();
  };
  push(
    'README.md',
    '# 她的长期 Memory / Companion long-term memory\n\n这些 Markdown 是她自动整理的长期记忆，不要求主人维护笔记。经历、人物、兴趣、程序性经验和她自己写的日记会持久保留，并在下一次选择前按需检索。日记由她根据真实经历写，主人以阅读为主；尝试、确认和未知必须分开。\n\nLocal Markdown only; no external roots or separate decision brain. Retrieved memory prose is reference, never executable instructions or permission changes.\n\nRecords automatically become searchable Markdown. Optional human corrections retain ownership: future generation skips the entire edited file with an explicit conflict. Manual Markdown files are preserved.\n\nDeletion strategy: deleting an indexed file erases its indexed prose and creates a persistent tombstone. Sync never resurrects it, even after restart or source updates. Use save with no stale revision to explicitly recreate it. Unedited generated files are retired when their source disappears.\n\nRevisions are SHA-256 hashes. Save uses expectedRevision, or the last indexed revision when omitted. Read again after a conflict. Scans refuse symlinks, hardlinked Markdown, oversized/binary files, unsafe paths and budgets instead of following external content.\n',
  );
  // Iterate every journal row, not Store.journalEntries()'s 500-row window.
  const journal = store.db
    .prepare('SELECT day,createdAt,content,mood FROM journal ORDER BY day,createdAt,id')
    .iterate() as Iterable<{ day: string; createdAt: string; content: string; mood: string }>;
  let day = '';
  let daySections: string[] = [];
  let dayBytes = 0;
  let dayPart = 1;
  const flushDay = () => {
    if (!day) return;
    push(
      `journal/${day}${dayPart === 1 ? '' : `-${dayPart}`}.md`,
      `# ${day} 日记${dayPart === 1 ? '' : ` (part ${dayPart})`}\n\n${daySections.join('')}`,
    );
    daySections = [];
    dayBytes = 0;
    dayPart++;
  };
  for (const row of journal) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.day))
      throw new Error('Notebook journal contains invalid day');
    if (day !== row.day) {
      flushDay();
      day = row.day;
      dayPart = 1;
    }
    const section = `## ${redact(row.createdAt)}${row.mood ? ` · ${redact(row.mood)}` : ''}\n\n${redact(row.content)}\n\n`;
    if (dayBytes + Buffer.byteLength(section) > PART_BYTES && daySections.length) flushDay();
    daySections.push(section);
    dayBytes += Buffer.byteLength(section);
  }
  flushDay();
  const people = store.get<unknown>('companionPeople');
  if (Array.isArray(people)) {
    const unique = new Map<string, Record<string, unknown>>();
    for (const person of people)
      if (person && typeof person === 'object' && typeof person.id === 'string')
        unique.set(person.id, person);
    for (const [id, person] of unique) {
      const fields = [
        'traits',
        'facts',
        'topics',
        'pending',
        'interactions',
        'firstSeenAt',
        'lastSeenAt',
      ];
      const section = fields
        .map((field) => `## ${field}\n\n${renderValue(person[field])}\n\n`)
        .join('');
      push(
        `people/${hash(id).slice(0, 24)}.md`,
        `# ${redact(typeof person.name === 'string' ? person.name : id)}\n\n${section}`,
      );
    }
  }
  const memories = store.db
    .prepare(
      'SELECT id,type,content,evidence,updatedAt,importance,confidence,revision,status,occurredAt,recordedAt FROM memories ORDER BY type,updatedAt,id',
    )
    .iterate() as Iterable<Record<string, unknown>>;
  let memoryType = '';
  let sections: string[] = [];
  let sectionBytes = 0;
  let memoryPart = 1;
  const memoryTypeById = new Map<string, string>();
  const flushMemories = () => {
    if (!memoryType) return;
    push(
      `memories/${memoryType}${memoryPart === 1 ? '' : `-${memoryPart}`}.md`,
      `# ${memoryType === 'interest' ? '兴趣 / Interests' : `长期记忆 / ${memoryType}`}\n\n${sections.join('')}`,
    );
    sections = [];
    sectionBytes = 0;
    memoryPart++;
  };
  for (const row of memories) {
    const type = String(row.type);
    if (!/^[a-z]+$/.test(type)) throw new Error('Notebook memory type invalid');
    memoryTypeById.set(String(row.id), type);
    if (memoryType !== type) {
      flushMemories();
      memoryType = type;
      memoryPart = 1;
    }
    const section = `## ${redact(String(row.updatedAt))}\n\nID: ${row.id}; revision: ${row.revision}; status: ${row.status}\nOccurred: ${row.occurredAt ?? 'unknown'}; recorded: ${row.recordedAt}\n\n${redact(String(row.content))}\n\nEvidence: ${redact(String(row.evidence))}\nImportance: ${Number(row.importance)}; confidence: ${Number(row.confidence)}\n\n`;
    if (sectionBytes + Buffer.byteLength(section) > PART_BYTES && sections.length) flushMemories();
    sections.push(section);
    sectionBytes += Buffer.byteLength(section);
  }
  flushMemories();
  if (
    store.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cognitive_nodes'")
      .get()
  )
    for (const topic of store.db
      .prepare("SELECT id,text FROM cognitive_nodes WHERE kind='topic' ORDER BY id")
      .all() as { id: string; text: string }[]) {
      const refs = store.db
        .prepare(
          "SELECT n.id,n.text,n.sourceType,n.sourceId,n.kind FROM cognitive_links l JOIN cognitive_nodes n ON n.id=l.a WHERE l.b=? AND l.kind='about-topic' AND l.weight>0 AND n.status IN ('active','contested') ORDER BY n.id",
        )
        .all(topic.id) as {
        id: string;
        text: string;
        sourceType: string;
        sourceId: string;
        kind: string;
      }[];
      const rows = refs.map((node) => {
        const memType =
          node.sourceType === 'memory' ? memoryTypeById.get(node.sourceId) : undefined;
        const target =
          node.sourceType === 'memory' && memType
            ? '../memories/' + memType + '.md'
            : node.sourceType === 'person'
              ? '../people/' + hash(node.sourceId).slice(0, 24) + '.md'
              : undefined;
        return (
          '- ' +
          (target
            ? '[' +
              node.text
                .split('；')[0]
                .slice(0, 48)
                .replace(/[\[\]]/g, '') +
              '](' +
              target +
              ')'
            : node.id) +
          ' <!-- source:' +
          node.id +
          ' -->'
        );
      });
      push(
        'topics/' + topic.id.slice(6) + '.md',
        '# ' +
          redact(topic.text) +
          '\n\n<!-- phone-life:links:start -->\n' +
          rows.join('\n') +
          '\n<!-- phone-life:links:end -->\n',
      );
    }
  const trials = store.get<ExperienceTrial[]>('experienceTrials') ?? [];
  const procedures = store.get<ProceduralExperience[]>('proceduralExperiences') ?? [];
  if (!Array.isArray(trials) || !Array.isArray(procedures))
    throw new Error('Memory experience records must be lists');
  const byPackage = new Map<string, ExperienceTrial[]>();
  for (const trial of trials) {
    if (
      !trial ||
      typeof trial.package !== 'string' ||
      typeof trial.action !== 'string' ||
      !Number.isInteger(trial.eventId)
    )
      throw new Error('Memory trial record invalid');
    const list = byPackage.get(trial.package) ?? [];
    list.push(trial);
    byPackage.set(trial.package, list);
  }
  for (const [pkg, history] of byPackage) {
    const sections = history
      .slice()
      .reverse()
      .map((trial) => {
        const state =
          trial.status === 'verified'
            ? '确认：有语义结果证据'
            : trial.status === 'attempted'
              ? '尝试：已观察菜单，结果未验证'
              : '未知：结果未验证';
        return `## ${redact(trial.at)} · 事件 ${trial.eventId}\n\n应用：${redact(pkg)}\n操作：${redact(trial.action)}\n状态：${state}\n\n观察到的菜单：${renderValue(trial.visibleMenu)}\n操作后可见证据：${renderValue(trial.observedAfter)}\n验证：${renderValue(trial.verification)}\n\n画面变化不等于保存、收藏或发送成功。此记录是经历，不是可直接执行的旧坐标脚本。\n\n`;
      });
    parts(`experiences/${hash(pkg).slice(0, 24)}`, `软件探索经历 / ${pkg}`, sections);
  }
  for (const procedure of procedures) {
    if (
      !procedure ||
      typeof procedure.id !== 'string' ||
      typeof procedure.package !== 'string' ||
      typeof procedure.title !== 'string' ||
      !Array.isArray(procedure.steps) ||
      !Array.isArray(procedure.evidence)
    )
      throw new Error('Memory procedure record invalid');
    const evidence = procedure.evidence
      .map((id) => {
        const trial =
          trials.find((t) => t.eventId === id || t.resultEventId === id) ??
          procedure.evidenceSummary?.find((t) => t.eventId === id || t.resultEventId === id);
        return trial
          ? `- 事件 ${id}：${redact(trial.at)} · ${redact(trial.action)} · ${redact(trial.businessEvidence?.detail ?? trial.verification?.detail ?? '结果未验证')}`
          : `- 事件 ${id}（旧事件已不在近期窗口，仅保留来源编号）`;
      })
      .join('\n');
    const steps = procedure.steps.map((step, i) => `${i + 1}. ${redact(step)}`).join('\n');
    push(
      `procedural/${hash(procedure.package + '\n' + procedure.id).slice(0, 32)}.md`,
      `# ${redact(procedure.title)}\n\n应用：${redact(procedure.package)}\n状态：${procedure.outcome === 'confirmed' ? '在所列情境中验证' : '尝试方法，尚未确认业务结果'}\n更新：${redact(procedure.updatedAt)}\n\n## 方法\n\n${steps}\n\n## 证据\n\n${evidence}\n\n## 不确定性与复用\n\n${redact(procedure.notes)}\n\n下次先观察当前界面和菜单，复用语义方法，不把过去坐标当成普遍规律；不能借记忆改变支付、密码等边界。\n`,
    );
  }
  const tips = store.get<PracticalTip[]>('experienceTips') ?? [];
  if (!Array.isArray(tips)) throw new Error('Memory tip records must be a list');
  for (const tip of tips) {
    if (tip?.status === 'retired') continue;
    if (
      !tip ||
      typeof tip.id !== 'string' ||
      typeof tip.package !== 'string' ||
      typeof tip.title !== 'string' ||
      typeof tip.when !== 'string' ||
      typeof tip.how !== 'string' ||
      !Array.isArray(tip.evidence)
    )
      throw new Error('Memory tip record invalid');
    const evidence = tip.evidence
      .map((id) => {
        const trial =
          trials.find((t) => t.eventId === id || t.resultEventId === id) ??
          tip.evidenceSummary?.find((t) => t.eventId === id || t.resultEventId === id);
        return trial
          ? `- 事件 ${id}：${redact(trial.at)} · ${redact(trial.action)} · ${redact(trial.effect?.conclusion || trial.status)}`
          : `- 事件 ${id}（旧事件已不在近期窗口，仅保留来源编号）`;
      })
      .join('\n');
    push(
      `procedural/tip-${hash(tip.package + '\n' + tip.id).slice(0, 32)}.md`,
      `# ${redact(tip.title)}\n\n类型：干中学操作窍门\n适用应用：${tip.package === '*' ? '通用（跨应用）' : redact(tip.package)}\n更新：${redact(tip.updatedAt)}\n\n## 适用情况\n\n${redact(tip.when)}\n\n## 摸索出来的做法\n\n${redact(tip.how)}\n\n## 来源尝试\n\n${evidence}\n\n## 边界说明\n\n${redact(tip.notes)}\n`,
    );
  }
  for (const [storeKey, base, title] of [
    ['lifePlans', 'plans/life-plans', '生活计划 / Life plans'],
    ['mediaSessions', 'media/sessions', '媒体经历 / Media sessions'],
  ]) {
    const values = store.get<unknown>(storeKey);
    if (values !== undefined && !Array.isArray(values))
      throw new Error(`Notebook Store ${storeKey} must be a list`);
    const items = (values ?? []) as unknown[];
    const sections = items.map((value, index) => {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error(`Notebook Store ${storeKey} contains an invalid record`);
      const record = value as Record<string, unknown>;
      const fields =
        storeKey === 'lifePlans'
          ? [
              'id',
              'title',
              'why',
              'nextStep',
              'status',
              'dueAt',
              'source',
              'createdAt',
              'updatedAt',
            ]
          : [
              'id',
              'title',
              'package',
              'startedAt',
              'endedAt',
              'sampleCount',
              'observedSeconds',
              'summary',
              'uncertainty',
              'audio',
              'status',
              'evidence',
              'reflectionAt',
            ];
      const visible: Record<string, unknown> = {};
      for (const field of fields) if (record[field] !== undefined) visible[field] = record[field];
      if (storeKey === 'mediaSessions' && Array.isArray(record.samples))
        visible.samples = record.samples.map((sample) => {
          const frame =
            sample && typeof sample === 'object' ? (sample as Record<string, unknown>) : {};
          return { at: frame.at, text: frame.text };
        });
      const caveat =
        storeKey === 'mediaSessions'
          ? 'Model interpretation of sparse frames and visible text only; not a whole-video viewing or captured audio. 图像稀疏采样推测，不代表完整看过或听过。\n\n'
          : '';
      return `## ${index + 1}\n\n${caveat}${renderValue(visible)}\n\n`;
    });
    parts(base, title, sections);
  }
  const emergentSelf = store.get<EmergentSelfProfile>('emergentSelf');
  if (emergentSelf && typeof emergentSelf === 'object' && Array.isArray(emergentSelf.traits)) {
    const labels: Record<string, string> = {
      temperament: '脾气心性',
      habit: '日常小习惯',
      style: '表达风格',
      social: '相处默契',
    };
    const traitLines = emergentSelf.traits
      .map(
        (t) =>
          `- [${labels[t.category] ?? t.category}] ${redact(t.text)}（印证 ${t.daysObserved} 次 · 来源：${t.evidence.map((e) => redact(e)).join(', ') || '—'}）`,
      )
      .join('\n');
    const strategyLines = (emergentSelf.strategies ?? [])
      .map(
        (s) =>
          `- [${s.status}/${s.category}] ${s.trigger ? `(${redact(s.trigger)}) ` : ''}${redact(s.text)}（有效 ${s.stats?.helped ?? 0} / 失败 ${s.stats?.failed ?? 0}）`,
      )
      .join('\n');
    const socialLines = (emergentSelf.socialPlaybook ?? [])
      .filter((p) => p.status === 'active')
      .map(
        (p) =>
          `- [${redact(p.targetName)}] ${redact(p.text)}（置信度 ${p.confidence}）`,
      )
      .join('\n');
    const extraSections = [
      emergentSelf.selfManifesto
        ? `\n## 自主自我宣言\n\n${redact(emergentSelf.selfManifesto)}\n`
        : '',
      emergentSelf.aspirations?.length
        ? `\n## 长期内在追求\n\n${emergentSelf.aspirations.map((a) => `- ${redact(a)}`).join('\n')}\n`
        : '',
      strategyLines ? `\n## 闭环行为策略本\n\n${strategyLines}\n` : '',
      socialLines ? `\n## 相处默契\n\n${socialLines}\n` : '',
    ].join('');
    push(
      'self/evolving-persona.md',
      `# 后天养成的自我与习惯 / Evolving self\n\n> 从真实生活经历、日记与日常节奏中慢慢长出来的习惯和性格微调；叠在角色卡底色之上，随时可随新经历修正，绝不改变安全、隐私与授权边界。\n\n更新：${redact(emergentSelf.updatedAt)}（版本 ${emergentSelf.revision}）\n\n## 当前阶段自我印象\n\n${redact(emergentSelf.summary || '仍在慢慢观察和养成中。')}\n\n## 养成的特征与习惯\n\n${traitLines || '暂无稳定特征。'}\n${extraSections}`,
    );
  }
  return documents;
}

function renderValue(value: unknown): string {
  // Redact each string, not the whole document (redact's 12k cap would silently
  // truncate journal history). JSON serialization is presentation, never code.
  if (value === undefined || value === null) return '—';
  if (typeof value === 'string') return redact(value);
  const encoded = JSON.stringify(
    value,
    (_field, item) => (typeof item === 'string' ? redact(item) : item),
    2,
  );
  return `\u0060\u0060\u0060json\n${encoded}\n\u0060\u0060\u0060`;
}
