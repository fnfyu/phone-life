import {
  conversationLinkProposals,
  inspectChatObservation,
  inspectConversationIdentity,
  resolveConversationIdentity,
  saveConversationIdentity,
  type ChatIdentityOptions,
  type IdentityConfidence,
  type IdentityEvidence,
  type IdentityLinkProposal,
} from './conversation-identity.js';
import type { Conversation, Observation } from './types.js';
import type { Store } from './store.js';
import type { ConversationIdentity } from './conversation-identity.js';
import { createHash } from 'node:crypto';
import {
  classifyChatBubble,
  computeChatBodyVisualHash,
  createBubbleColorSampler,
  detectAvatarSide,
  refineVisualMessages,
  type ObservedChatMessage,
} from './chat-bubble.js';

export interface VisualChatReading {
  title: string;
  kind?: 'contact' | 'group' | 'self';
  messages: {
    text: string;
    direction: 'incoming' | 'outgoing' | 'unknown';
    bounds?: [number, number, number, number];
    background?: 'white' | 'tinted';
  }[];
  screenshotFingerprint?: string;
  observedAt?: string;
}

export interface VisualChatContext {
  /** Trusted Runtime navigation generation, never a model claim. */ navigationEpoch?:
    string | number;
}
interface VisualSession {
  id: string;
  serial: string;
  channel: string;
  title: string;
  focusKey: string;
  activity: string;
  navigationEpoch?: string | number;
  observedAt: string;
  frameHash: string;
  visible: string;
}
const visualSessionKey = 'visualConversationSessionV1';
const chatBodySnapshotsKey = 'chatBodySnapshotsV1';
const MAX_CHAT_BODY_SNAPSHOTS = 40;

interface ChatBodySnapshot {
  key: string;
  bodyHash: string;
  firstSeenAt: string;
  lastSeenAt: string;
  seenCount: number;
}

function trackChatBodySnapshot(
  store: Store,
  channel: 'qq' | 'wechat',
  title: string,
  o: Observation,
  visible: string,
): { screenUnchangedSince?: string; screenUnchangedCount?: number } {
  const normTitle = title.trim().toLowerCase();
  if (!normTitle) return {};
  const trimmedVisible = visible.trim();
  const bodyHash = trimmedVisible
    ? 'txt:' + createHash('sha256').update(trimmedVisible).digest('hex').slice(0, 24)
    : (() => {
        const visualHash = computeChatBodyVisualHash(o.screenshot);
        return visualHash ? 'vis:' + visualHash : '';
      })();
  if (!bodyHash) return {};

  const key = `${channel}:${normTitle}`;
  const raw = store.get<ChatBodySnapshot[]>(chatBodySnapshotsKey);
  const list = Array.isArray(raw) ? raw : [];
  const prev = list.find((item) => item.key === key);
  const nowIso = o.observedAt || new Date().toISOString();
  if (prev && prev.bodyHash === bodyHash) {
    const next: ChatBodySnapshot = {
      key,
      bodyHash,
      firstSeenAt: prev.firstSeenAt,
      lastSeenAt: nowIso,
      seenCount: prev.seenCount + 1,
    };
    store.set(
      chatBodySnapshotsKey,
      [next, ...list.filter((item) => item.key !== key)].slice(0, MAX_CHAT_BODY_SNAPSHOTS),
    );
    return {
      screenUnchangedSince: prev.firstSeenAt,
      screenUnchangedCount: next.seenCount,
    };
  }
  const fresh: ChatBodySnapshot = {
    key,
    bodyHash,
    firstSeenAt: nowIso,
    lastSeenAt: nowIso,
    seenCount: 1,
  };
  store.set(
    chatBodySnapshotsKey,
    [fresh, ...list.filter((item) => item.key !== key)].slice(0, MAX_CHAT_BODY_SNAPSHOTS),
  );
  return {};
}

const CHAT_TIMESTAMP_RE =
  /^(?:(?:\d{2,4}[年/-]\d{1,2}[月/-]\d{1,2}日?|\d{1,2}月\d{1,2}日|今天|昨天|前天|星期[一二三四五六日天]|周[一二三四五六日天])\s*)?(?:凌晨|早上|上午|中午|下午|傍晚|晚上|深夜)?\s*\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?$/i;

export function isChatNoiseText(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (
    /^(发送|返回|消息|聊天设置|语音|相册|拍照|表情|更多功能|在线|send|back|已读|未读|对方正在输入\.{0,3})$/i.test(
      s,
    )
  )
    return true;
  return CHAT_TIMESTAMP_RE.test(s);
}

/** 过滤明显属于误读通知/长句聊天正文的标题，避免把一句消息当成联系人名字入库。 */
export function isPlausibleContactTitle(raw: string): boolean {
  const s = raw.trim();
  if (!s || s.length > 36) return false;
  if (isChatNoiseText(s)) return false;
  if (s.length >= 12 && /[，。！？、,.!?~～]|(?:看下你的|给你发的|发的消息|请查看|回复了你)/.test(s))
    return false;
  return true;
}

/** Perception facts from this same brain's current screenshot, never actionable UI nodes. */
export function observeVisualChat(
  store: Store,
  o: Observation,
  reading: VisualChatReading,
  context: VisualChatContext = {},
): ObservedConversation | null {
  const channel =
    o.package === 'com.tencent.mobileqq' ? 'qq' : o.package === 'com.tencent.mm' ? 'wechat' : null;
  const proof = rawChatEditorProof(o);
  if (!channel || !validVisualReading(o, reading) || !proof) {
    store.set(visualSessionKey, null);
    return null;
  }
  if (
    context.navigationEpoch !== undefined &&
    !(
      (typeof context.navigationEpoch === 'string' && context.navigationEpoch.length <= 120) ||
      (typeof context.navigationEpoch === 'number' && Number.isSafeInteger(context.navigationEpoch))
    )
  )
    return null;
  const refinedMessages = refineVisualMessages(o, reading.messages);
  const visible = refinedMessages.map((m) => m.direction + ': ' + m.text).join('\n');
  const incoming = refinedMessages
    .filter((m) => m.direction === 'incoming')
    .map((m) => m.text)
    .join('\n');
  const outgoing = refinedMessages
    .filter((m) => m.direction === 'outgoing')
    .map((m) => m.text)
    .join('\n');
  const observedMessages: ObservedChatMessage[] = refinedMessages.map((m) => ({
    text: m.text.trim().slice(0, 600),
    direction: m.direction,
    ...(m.background !== undefined ? { background: m.background } : {}),
  }));
  const frameHash = createHash('sha256').update(o.screenshot!).digest('hex');
  const previous = store.get<VisualSession | null>(visualSessionKey);
  const gap = previous ? Date.parse(o.observedAt) - Date.parse(previous.observedAt) : Infinity;
  const overlap = Boolean(
    previous?.visible &&
    visible &&
    visible.split('\n').some((line) => previous.visible.split('\n').includes(line)),
  );
  const continuous =
    previous &&
    previous.serial === o.serial &&
    previous.channel === channel &&
    previous.title === reading.title.trim() &&
    previous.focusKey === proof.key &&
    previous.activity === proof.activity &&
    previous.navigationEpoch === context.navigationEpoch &&
    previous.observedAt.slice(0, 10) === o.observedAt.slice(0, 10) &&
    gap >= 0 &&
    gap <= 300000 &&
    (overlap || (!visible && !previous.visible && previous.frameHash === frameHash));
  const identity = resolveConversationIdentity(
    store,
    { ...o, ui: [] },
    channel,
    reading.title.trim(),
    visible,
    {},
    { kind: reading.kind, frameHash, continuityId: continuous ? previous.id : undefined },
  );
  identity.identityConfidence = 'provisional';
  identity.needsInspection = true;
  identity.evidence = [
    {
      source: 'same-brain-vision',
      value:
        'Same-brain screenshot interpretation may misread title/text/direction; not sender, account or message-delivery proof',
      observedAt: o.observedAt,
      fingerprint: o.fingerprint,
      screenshotFingerprint: frameHash,
      capturedAt: o.capturedAt ?? o.observedAt,
    },
    {
      source: 'ui-structure',
      value:
        'Positive raw chat editor; activity=' +
        proof.activity +
        '; focusKey=' +
        proof.key +
        '; navigation continuity is provisional, not peer-account proof',
      observedAt: o.observedAt,
      fingerprint: o.fingerprint,
    },
  ];
  store.set('lastChatIdentityObservation', {
    channel,
    view: 'chat',
    title: reading.title,
    reason: 'same-brain-vision-with-raw-editor',
    observedAt: o.observedAt,
    fingerprint: o.fingerprint,
    needsInspection: true,
  });
  const result = recordObservedConversation(
    store,
    o,
    identity,
    visible,
    incoming,
    outgoing,
    observedMessages,
  );
  store.set(visualSessionKey, {
    id: result.id,
    serial: o.serial,
    channel,
    title: result.title,
    focusKey: proof.key,
    activity: proof.activity,
    navigationEpoch: context.navigationEpoch,
    observedAt: o.observedAt,
    frameHash,
    visible,
  } satisfies VisualSession);
  return result;
}

function validVisualReading(o: Observation, reading: VisualChatReading): boolean {
  if (
    !o.connected ||
    o.sensitive ||
    o.ui.some((n) => n.password) ||
    typeof o.screenshot !== 'string' ||
    !o.screenshot.trim() ||
    !reading ||
    typeof reading !== 'object'
  )
    return false;
  const at = Date.parse(o.observedAt),
    captured = Date.parse(o.capturedAt ?? o.observedAt);
  if (!Number.isFinite(at) || !Number.isFinite(captured) || Math.abs(at - captured) > 30000)
    return false;
  if (reading.observedAt !== undefined && reading.observedAt !== o.observedAt) return false;
  const imageHash = createHash('sha256').update(o.screenshot).digest('hex');
  if (
    reading.screenshotFingerprint !== undefined &&
    reading.screenshotFingerprint !== o.visualFingerprint &&
    reading.screenshotFingerprint !== imageHash
  )
    return false;
  if (
    typeof reading.title !== 'string' ||
    !reading.title.trim() ||
    reading.title.length > 120 ||
    /[\r\n\x00-\x1f]/.test(reading.title)
  )
    return false;
  if (reading.kind !== undefined && !['contact', 'group', 'self'].includes(reading.kind))
    return false;
  if (!Array.isArray(reading.messages) || reading.messages.length > 60) return false;
  let total = 0;
  return reading.messages.every((m) => {
    if (
      !m ||
      typeof m.text !== 'string' ||
      !m.text.trim() ||
      m.text.length > 2000 ||
      !['incoming', 'outgoing', 'unknown'].includes(m.direction)
    )
      return false;
    if (m.background !== undefined && m.background !== 'white' && m.background !== 'tinted')
      return false;
    total += m.text.length;
    if (total > 24000) return false;
    if (m.bounds !== undefined) {
      const b = m.bounds;
      if (
        !Array.isArray(b) ||
        b.length !== 4 ||
        !b.every(Number.isFinite) ||
        b[0] < 0 ||
        b[1] < 0 ||
        b[2] > o.width ||
        b[3] > o.height ||
        b[2] <= b[0] ||
        b[3] <= b[1]
      )
        return false;
    }
    return true;
  });
}

function rawChatEditorProof(o: Observation): { key: string; activity: string } | null {
  if (
    o.ui.some(
      (n) =>
        n.package === o.package && /conversation_list|chat_list|contact_list/.test(n.resourceId),
    )
  )
    return null;
  for (const n of o.ui) {
    if (
      n.package !== o.package ||
      !n.editable ||
      !n.focused ||
      n.password ||
      /search|搜索/i.test(n.resourceId + ' ' + n.description)
    )
      continue;
    const raw = n as typeof n & {
      source?: string;
      imeFocusKey?: string;
      imeActivity?: string;
      imeEditorRole?: string;
    };
    if (raw.source === 'ime-focus') {
      if (n.resourceId !== 'phone-life:ime-focus' || !/^[a-f0-9]{64}$/i.test(raw.imeFocusKey ?? ''))
        continue;
      const activity = raw.imeActivity ?? '';
      const message =
        raw.imeEditorRole === 'message' &&
        /(?:\.chatting\.ChattingUI|\.activity\.ChatActivity|\.activity\.aio\.AIOActivity|\.aio\.activity\.AIOActivity)$/.test(
          activity,
        );
      const launcher =
        o.package === 'com.tencent.mm' &&
        activity === 'com.tencent.mm.ui.LauncherUI' &&
        raw.imeEditorRole === 'plain' &&
        n.className === 'com.tencent.mm.ui.widget.MMEditText';
      if (message || launcher) return { key: raw.imeFocusKey!, activity };
    } else if (
      /(?:MMEditText|QQEditText|XEditText)$/.test(n.className) ||
      /composer|chat_input|message_input/.test(n.resourceId)
    ) {
      if (
        n.bounds[1] > o.height * 0.45 &&
        n.bounds[0] >= 0 &&
        n.bounds[2] <= o.width &&
        n.bounds[3] <= o.height &&
        n.bounds[2] > n.bounds[0] &&
        n.bounds[3] > n.bounds[1]
      )
        return {
          key: [o.package, n.id, n.resourceId, n.className].join('|'),
          activity: 'raw-chat-editor',
        };
    }
  }
  return null;
}

/** UI titles are screen-local identifiers, not proof of a person's account ID. */
export type ObservedConversation = Conversation & {
  identityConfidence: IdentityConfidence;
  needsInspection: boolean;
  kind: 'contact' | 'group' | 'self';
  identityEvidence: IdentityEvidence[];
  linkProposals: IdentityLinkProposal[];
};
export function observeChat(
  store: Store,
  o: Observation,
  options: ChatIdentityOptions = {},
): ObservedConversation | null {
  const surface = inspectChatObservation(o);
  const channel = surface.channel;
  // A titleless canvas with a still-positive raw editor is an observation gap, not room navigation.
  if (surface.view !== 'unknown' || !rawChatEditorProof(o)) store.set(visualSessionKey, null);
  const inspection = options.inspection
    ? inspectConversationIdentity(store, o, options.inspection)
    : undefined;
  const surfaceRecord = {
    ...surface,
    observedAt: o.observedAt,
    fingerprint: o.fingerprint,
    needsInspection: surface.view === 'unknown' || surface.view === 'profile',
    inspection,
  };
  if (!channel || surface.view !== 'chat') {
    store.set('lastChatIdentityObservation', surfaceRecord);
    store.set('qqCurrentConversationId', null);
    store.set('wechatCurrentConversationId', null);
    return null;
  }
  store.set((channel === 'qq' ? 'wechat' : 'qq') + 'CurrentConversationId', null);
  const title = surface.title;
  const topBound = Math.max(o.height * 0.15, surface.titleBottom);
  const bottom = Math.min(surface.composerTop, o.height * 0.9);
  const messages = o.ui.filter(
    (n) =>
      (!n.package || n.package === o.package) &&
      !n.editable &&
      n.text.trim() &&
      n.bounds[1] > topBound &&
      n.bounds[3] <= bottom &&
      !isChatNoiseText(n.text),
  );
  const sampler =
    messages.length > 0 && o.height > 0
      ? createBubbleColorSampler(o, topBound / o.height, bottom / o.height)
      : null;
  const texts: ObservedChatMessage[] = messages.map((n) => {
    const cls = classifyChatBubble({
      bounds: n.bounds,
      screenWidth: o.width,
      screenHeight: o.height,
      sampler,
      avatarSide: detectAvatarSide(n.bounds, o.ui, o.package, o.width, o.height),
    });
    return {
      text: n.text.trim().slice(0, 600),
      direction: cls.direction,
      ...(cls.background !== undefined ? { background: cls.background } : {}),
    };
  });
  const visible = texts
    .map((n) => `${n.direction}: ${n.text}`)
    .slice(-60)
    .join('\n');
  const incoming = texts
    .filter((n) => n.direction === 'incoming')
    .map((n) => n.text)
    .slice(-30)
    .join('\n');
  const outgoing = texts
    .filter((n) => n.direction === 'outgoing')
    .map((n) => n.text)
    .slice(-30)
    .join('\n');
  const identity = resolveConversationIdentity(store, o, channel, title, visible, options);
  store.set('lastChatIdentityObservation', surfaceRecord);
  return recordObservedConversation(
    store,
    o,
    identity,
    visible,
    incoming,
    outgoing,
    texts.slice(-60),
  );
}

function recordObservedConversation(
  store: Store,
  o: Observation,
  identity: ConversationIdentity,
  visible: string,
  incoming: string,
  outgoing: string,
  observedMessages?: ObservedChatMessage[],
): ObservedConversation {
  const { id, channel, title } = identity;
  const source = identity.evidence.some((e) => e.source === 'same-brain-vision')
    ? 'same-brain-vision'
    : 'ui-text';
  const update = store.observeConversation({
    id,
    channel,
    title,
    observedAt: o.observedAt,
    visible,
    incoming,
    outgoing,
  });
  store.set(channel + 'LastObservedAt', o.observedAt);
  store.set(channel + 'CurrentConversationId', id);
  if (update.visibleChanged && visible) {
    store.set(channel + 'LastVisibleChangedAt', o.observedAt);
    store.event(
      channel + '-visible-change',
      {
        conversationId: id,
        title,
        source,
        previous: '',
        current: visible.slice(-1600),
        observedAt: o.observedAt,
      },
      null,
      o.package,
    );
  }
  if (update.incomingChanged && incoming) {
    store.set(channel + 'LastIncomingChangedAt', o.observedAt);
    store.set(channel + 'LastIncomingText', incoming);
    store.event(
      channel + '-incoming-change',
      {
        conversationId: id,
        title,
        source,
        previous: update.previousIncoming.slice(-1000),
        current: incoming.slice(-1600),
        observedAt: o.observedAt,
      },
      null,
      o.package,
    );
  }
  if (identity.kind !== 'contact' && update.conversation.personId)
    update.conversation = store.bindConversation(id, null);
  if (
    identity.kind === 'contact' &&
    update.conversation.personId &&
    identity.personId !== update.conversation.personId
  ) {
    identity.identityConfidence = 'manual';
    identity.evidence = [
      ...identity.evidence,
      {
        source: 'manual-binding' as const,
        value: update.conversation.personId,
        observedAt: o.observedAt,
        fingerprint: o.fingerprint,
      },
    ].slice(-12);
  }
  if (identity.kind === 'contact' && !update.conversation.personId && isPlausibleContactTitle(title)) {
    const person = store.companionPerson('person:' + id, title);
    update.conversation = store.bindConversation(id, person.id);
  }
  identity.personId = update.conversation.personId;
  saveConversationIdentity(store, identity);
  const linkProposals = conversationLinkProposals(store, identity);
  const screenContinuity = trackChatBodySnapshot(store, channel, title, o, visible);
  const result = Object.assign(update.conversation, {
    identityConfidence: identity.identityConfidence,
    needsInspection: identity.needsInspection || linkProposals.length > 0,
    kind: identity.kind,
    identityEvidence: identity.evidence,
    linkProposals,
    ...screenContinuity,
  });
  store.set(
    'conversations',
    [result, ...store.conversations().filter((x) => x.id !== id)].slice(0, 200),
  );
  return observedMessages ? { ...result, observedMessages } : result;
}
