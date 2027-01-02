import { createHash, randomUUID } from 'node:crypto';
import type { Store } from './store.js';
import type { Observation } from './types.js';

export type ChatChannel = 'qq' | 'wechat';
export type IdentityConfidence = 'provisional' | 'verified' | 'manual';
export interface IdentityEvidence {
  source: 'ui-account' | 'ui-profile' | 'ui-structure' | 'manual-binding' | 'same-brain-vision';
  value: string;
  nodeId?: string;
  resourceId?: string;
  observedAt: string;
  fingerprint: string;
  screenshotFingerprint?: string;
  capturedAt?: string;
}
export interface ConversationIdentity {
  id: string;
  channel: ChatChannel;
  scope: string;
  title: string;
  personId: string | null;
  accountId?: string;
  kind: 'contact' | 'group' | 'self';
  identityConfidence: IdentityConfidence;
  needsInspection: boolean;
  evidence: IdentityEvidence[];
  lastFingerprint: string;
  lastVisible: string;
}
export interface ChatSurface {
  channel: ChatChannel | null;
  view: 'chat' | 'list' | 'profile' | 'unknown' | 'unsupported';
  title: string;
  titleBottom: number;
  composerTop: number;
  reason: string;
}
const noise =
  /^(发送|返回|消息|聊天设置|语音|相册|拍照|表情|更多功能|在线|send|back|\d{1,2}:\d{2})$/i;
export function inspectChatObservation(o: Observation): ChatSurface {
  const channel =
    o.package === 'com.tencent.mobileqq' ? 'qq' : o.package === 'com.tencent.mm' ? 'wechat' : null;
  const result: ChatSurface = {
    channel,
    view: channel ? 'unknown' : 'unsupported',
    title: '',
    titleBottom: 0,
    composerTop: o.height * 0.9,
    reason: 'missing-verifiable-chat-structure',
  };
  if (!channel) return result;
  const nodes = o.ui.filter((n) => !n.package || n.package === o.package);
  const composer = nodes.find(
    (n) =>
      n.editable &&
      !n.password &&
      n.bounds[1] > o.height * 0.45 &&
      !/search|搜索/i.test(n.resourceId + ' ' + n.description + ' ' + n.text),
  );
  const profile =
    !composer &&
    nodes.some(
      (n) =>
        /^(?:微信号|QQ号|QQ号码|群号)(?:\s*[:：]|\s*$)/i.test(n.text.trim()) &&
        n.bounds[1] > o.height * 0.15,
    ) &&
    nodes.some((n) =>
      /^(?:发消息|音视频通话|个人资料|详细资料|群聊信息|群资料)$/.test(n.text.trim()),
    );
  if (profile) return { ...result, view: 'profile', reason: 'profile-controls' };
  if (!composer) {
    const list =
      nodes.some((n) => /^(?:通讯录|联系人|发现|动态)$/.test(n.text.trim())) ||
      nodes.some((n) => /conversation_list|chat_list|recent_list/i.test(n.resourceId));
    return {
      ...result,
      view: list ? 'list' : 'unknown',
      reason: list ? 'conversation-list-controls' : 'no-chat-composer',
    };
  }
  const header = nodes.filter(
    (n) =>
      n.text.trim() &&
      !n.editable &&
      n.bounds[1] < o.height * 0.15 &&
      n.bounds[3] > o.height * 0.025 &&
      !noise.test(n.text.trim()) &&
      n.text.length < 100 &&
      !/account_id|group_id/.test(n.resourceId),
  );
  const titleNode =
    header.find((n) => /title|nickname|name/i.test(n.resourceId)) ??
    header.find((n) => n.bounds[0] > o.width * 0.12 && n.bounds[2] < o.width * 0.9);
  if (!titleNode) return { ...result, reason: 'missing-title-canvas-or-unknown' };
  return {
    ...result,
    view: 'chat',
    title: titleNode.text.trim(),
    titleBottom: titleNode.bounds[3],
    composerTop: composer.bounds[1],
    reason: 'title-and-bottom-composer',
  };
}
export interface ChatIdentityOptions {
  /** Runtime-owned navigation receipt, never copy this from model identity claims. */
  inspection?: { conversationId: string; fromFingerprint: string };
  /** Runtime-owned receipt for the ordinary Back navigation from that verified profile. */
  inspectionReturn?: { conversationId: string; fromFingerprint: string };
  /** Dedicated-device freeRoam opt-in: reuse existing same-channel contact thread by exact UI title instead of minting duplicate provisional IDs on empty-tree QQ/WeChat re-entry. */
  reuseStableContactByTitle?: boolean;
}
export interface IdentityLinkProposal {
  personId: string;
  reason: 'known-person-account-fact' | 'same-channel-account';
  confidence: 'candidate';
  automatic: false;
  proof: IdentityEvidence[];
  knownPersonFact?: string;
  uncertainty: string;
}
export interface InspectionResult {
  status: 'promoted' | 'rejected' | 'conflict';
  reason: string;
  conversationId: string;
  linkProposals: IdentityLinkProposal[];
}
const registryKey = 'conversationIdentitiesV1';
function validAccount(channel: ChatChannel, value: string, group = false) {
  return channel === 'qq'
    ? /^[1-9]\d{4,11}$/.test(value)
    : group
      ? /^[\w-]{3,80}(?:@chatroom)?$/.test(value)
      : /^[A-Za-z][A-Za-z0-9_-]{4,63}$/.test(value);
}

/** A receipt proves navigation continuity; the explicit UI field supplies account evidence. */
export function inspectConversationIdentity(
  store: Store,
  o: Observation,
  receipt: NonNullable<ChatIdentityOptions['inspection']>,
): InspectionResult {
  const surface = inspectChatObservation(o);
  const all = store.get<ConversationIdentity[]>(registryKey) ?? [];
  const identity = all.find((x) => x.id === receipt.conversationId);
  const rejected = (reason: string): InspectionResult => ({
    status: 'rejected',
    reason,
    conversationId: receipt.conversationId,
    linkProposals: [],
  });
  if (
    !identity ||
    identity.channel !== surface.channel ||
    identity.scope !== hash(o.serial) ||
    identity.lastFingerprint !== receipt.fromFingerprint ||
    store.get(identity.channel + 'CurrentConversationId') !== identity.id
  )
    return rejected('stale-or-unverified-navigation');
  if (surface.view !== 'profile' || identity.kind === 'self')
    return rejected('not-a-contact-or-group-profile');
  const fields = o.ui.filter(
    (n) => (!n.package || n.package === o.package) && !n.editable && n.bounds[1] > o.height * 0.15,
  );
  const accounts = fields.flatMap((n) => {
    const match = n.text.trim().match(/^(QQ号|QQ号码|微信号|群号)\s*[:：]?\s*([\w@-]+)?$/i);
    if (!match) return [];
    const group = match[1] === '群号';
    if (
      (identity.kind === 'group') !== group ||
      (identity.channel === 'qq' && match[1] === '微信号') ||
      (identity.channel === 'wechat' && /^QQ/.test(match[1]))
    )
      return [];
    const value =
      match[2] ??
      fields
        .find(
          (other) =>
            other.id !== n.id &&
            other.bounds[0] >= n.bounds[2] &&
            Math.abs(other.bounds[1] - n.bounds[1]) < 50,
        )
        ?.text.trim();
    return value && validAccount(identity.channel, value, group) ? [{ value, node: n }] : [];
  });
  const distinct = [...new Set(accounts.map((x) => x.value))];
  if (distinct.length !== 1) return rejected('missing-or-ambiguous-profile-account');
  const accountId = distinct[0];
  if (identity.accountId && identity.accountId !== accountId)
    return rejected('account-conflicts-with-current-identity');
  const evidence: IdentityEvidence = {
    source: 'ui-profile',
    value: accountId,
    nodeId: accounts[0].node.id,
    resourceId: accounts[0].node.resourceId,
    observedAt: o.observedAt,
    fingerprint: o.fingerprint,
  };
  const existing = all.find(
    (x) =>
      x.id !== identity.id &&
      x.scope === identity.scope &&
      x.channel === identity.channel &&
      x.kind === identity.kind &&
      x.accountId === accountId,
  );
  if (existing)
    return {
      status: 'conflict',
      reason: 'account-already-has-separate-history',
      conversationId: identity.id,
      linkProposals: existing.personId
        ? [
            {
              personId: existing.personId,
              reason: 'same-channel-account',
              confidence: 'candidate',
              automatic: false,
              proof: [evidence, ...existing.evidence],
              uncertainty:
                'Separate histories require an explicit merge policy; neither person was overwritten.',
            },
          ]
        : [],
    };
  identity.accountId = accountId;
  identity.identityConfidence = 'verified';
  identity.needsInspection = false;
  identity.evidence = [...identity.evidence, evidence].slice(-12);
  saveConversationIdentity(store, identity);
  return {
    status: 'promoted',
    reason: 'profile-account-and-navigation-receipt',
    conversationId: identity.id,
    linkProposals: [],
  };
}
function hash(value: string) {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

/** Only explicit peer-account controls in the header count; message text is never identity proof. */
export function resolveConversationIdentity(
  store: Store,
  o: Observation,
  channel: ChatChannel,
  title: string,
  visible: string,
  options: ChatIdentityOptions = {},
  perception?: { kind?: ConversationIdentity['kind']; frameHash: string; continuityId?: string },
): ConversationIdentity {
  const scope = hash(o.serial);
  const ownNodes = o.ui.filter((n) => !n.package || n.package === o.package);
  const groupNode = ownNodes.find(
    (n) =>
      !n.editable &&
      n.bounds[1] < o.height * 0.15 &&
      /(?:^|[:/])group_id$/.test(n.resourceId) &&
      n.text.trim(),
  );
  const kind: ConversationIdentity['kind'] =
    /^(?:文件传输助手|文件助手|我的电脑|我的设备|File Transfer|My Computer)$/i.test(title)
      ? 'self'
      : (perception?.kind ??
        (groupNode ||
        ownNodes.some((n) => /group_member|sender_name|^sender$/.test(n.resourceId)) ||
        /[（(]\d+[)）]$|群$/.test(title)
          ? 'group'
          : 'contact'));
  const accountCandidates = ownNodes.filter(
    (n) =>
      !n.editable &&
      n.bounds[1] < o.height * 0.15 &&
      /(?:^|[:/])(?:peer_account_id|contact_account_id|qq_account_id|wechat_account_id|group_id)$/.test(
        n.resourceId,
      ) &&
      validAccount(channel, n.text.trim(), kind === 'group') &&
      (kind === 'group' ? /group_id$/.test(n.resourceId) : !/group_id$/.test(n.resourceId)),
  );
  const account =
    [...new Set(accountCandidates.map((n) => n.text.trim()))].length === 1
      ? accountCandidates[0]
      : undefined;
  const accountId = account?.text.trim();
  const all = store.get<ConversationIdentity[]>(registryKey) ?? [];
  let activeId = store.get<string | null>(channel + 'CurrentConversationId');
  if (options.inspectionReturn) {
    const receipt = options.inspectionReturn;
    const previous = store.get<{ view: string; fingerprint: string }>(
      'lastChatIdentityObservation',
    );
    const inspected = all.find(
      (x) =>
        x.id === receipt.conversationId &&
        x.scope === scope &&
        x.channel === channel &&
        x.title === title &&
        x.evidence.some(
          (e) => e.source === 'ui-profile' && e.fingerprint === receipt.fromFingerprint,
        ),
    );
    if (
      inspected &&
      previous?.view === 'profile' &&
      previous.fingerprint === receipt.fromFingerprint
    )
      activeId = inspected.id;
  }
  const visualEligible = (x: ConversationIdentity) =>
    !perception ||
    (x.identityConfidence === 'provisional' &&
      !x.accountId &&
      x.personId === (x.kind === 'contact' ? 'person:' + x.id : null) &&
      store.conversations().find((c) => c.id === x.id)?.personId === x.personId &&
      x.evidence.some((e) => e.source === 'same-brain-vision'));
  // The adapter supplies only a raw-focus/navigation/anchor-validated active session, never a title lookup.
  if (perception) activeId = perception.continuityId;
  const overlap = (previous: string) =>
    Boolean(
      visible &&
      previous &&
      visible.split('\n').some((line) => previous.split('\n').includes(line)),
    );
  let identity = accountId
    ? all.find(
        (x) =>
          x.scope === scope &&
          x.channel === channel &&
          x.kind === kind &&
          x.accountId === accountId,
      )
    : all.find(
        (x) =>
          x.id === activeId &&
          visualEligible(x) &&
          x.scope === scope &&
          x.channel === channel &&
          x.kind === kind &&
          x.title === title &&
          (overlap(x.lastVisible) ||
            (!visible && !x.lastVisible && x.lastFingerprint === o.fingerprint)),
      );
  if (!identity && options.reuseStableContactByTitle && !perception && !accountId && kind === 'contact') {
    const normalizedTitle = title.replace(/\s+/g, ' ').trim();
    const plausibleTitle =
      normalizedTitle.length >= 1 &&
      normalizedTitle.length <= 40 &&
      !noise.test(normalizedTitle) &&
      !/^(?:微信|QQ|消息|联系人|聊天|搜索|通讯录)$/i.test(normalizedTitle);
    if (plausibleTitle) {
      const sameTitle = all.filter(
        (x) =>
          x.scope === scope &&
          x.channel === channel &&
          x.kind === 'contact' &&
          x.title.replace(/\s+/g, ' ').trim() === normalizedTitle &&
          !x.evidence.some((e) => e.source === 'same-brain-vision'),
      );
      if (sameTitle.length > 0) {
        const peopleById = new Map(store.companionPeople(200).map((p) => [p.id, p] as const));
        const convById = new Map(store.conversations().map((c) => [c.id, c] as const));
        const rank = (x: ConversationIdentity) => {
          const confScore = x.identityConfidence === 'verified' ? 3 : x.identityConfidence === 'manual' ? 2 : 1;
          const interactions = x.personId ? (peopleById.get(x.personId)?.interactions ?? 0) : 0;
          const observedMs = Date.parse(convById.get(x.id)?.observedAt ?? '') || 0;
          return [confScore, interactions, observedMs] as const;
        };
        sameTitle.sort((a, b) => {
          const ra = rank(a);
          const rb = rank(b);
          return rb[0] - ra[0] || rb[1] - ra[1] || rb[2] - ra[2];
        });
        identity = sameTitle[0];
      }
    }
  }
  if (!identity) {
    // Compatibility is intentionally weaker than account proof, and requires transcript overlap.
    const legacyId =
      channel + ':title:' + createHash('sha256').update(title).digest('hex').slice(0, 20);
    const legacy =
      !perception && !accountId && kind === 'contact' && !all.some((x) => x.id === legacyId)
        ? store.conversations().find((x) => x.id === legacyId && x.personId && overlap(x.visible))
        : undefined;
    const id =
      legacy?.id ??
      channel +
        ':' +
        (accountId
          ? 'account:' + hash(scope + ':' + kind + ':' + accountId)
          : 'provisional:' + randomUUID());
    identity = {
      id,
      channel,
      scope,
      title,
      personId: legacy?.personId ?? null,
      accountId,
      kind,
      identityConfidence: legacy ? 'manual' : accountId ? 'verified' : 'provisional',
      needsInspection: !accountId && kind !== 'self',
      evidence: legacy
        ? [
            {
              source: 'manual-binding',
              value: legacy.personId!,
              observedAt: o.observedAt,
              fingerprint: o.fingerprint,
            },
          ]
        : [],
      lastFingerprint: o.fingerprint,
      lastVisible: visible,
    };
    all.push(identity);
  }
  identity.title = title;
  identity.lastVisible = visible;
  identity.lastFingerprint = o.fingerprint;
  if (account)
    identity.evidence = [
      ...identity.evidence,
      {
        source: 'ui-account' as const,
        value: accountId!,
        nodeId: account.id,
        resourceId: account.resourceId,
        observedAt: o.observedAt,
        fingerprint: o.fingerprint,
      },
    ].slice(-12);
  else if (!identity.evidence.length)
    identity.evidence = [
      {
        source: 'ui-structure',
        value:
          'title-and-bottom-composer; kind=' +
          kind +
          '; title/transcript continuity is not account proof',
        observedAt: o.observedAt,
        fingerprint: o.fingerprint,
      },
    ];
  store.set(registryKey, all);
  return identity;
}

export function conversationLinkProposals(
  store: Store,
  identity: ConversationIdentity,
): IdentityLinkProposal[] {
  if (identity.kind !== 'contact' || !identity.accountId) return [];
  const prefix = identity.channel === 'qq' ? '(?:QQ号|QQ号码)' : '微信号';
  const proposals: IdentityLinkProposal[] = [];
  for (const person of store.companionPeople(500)) {
    if (person.id === identity.personId || !Array.isArray(person.facts)) continue;
    const fact = person.facts.find(
      (value: unknown) =>
        typeof value === 'string' &&
        new RegExp(
          '^' +
            prefix +
            '\\s*[:：]\\s*' +
            identity.accountId!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
            '\\s*$',
          'i',
        ).test(value),
    );
    if (fact)
      proposals.push({
        personId: person.id,
        reason: 'known-person-account-fact',
        confidence: 'candidate',
        automatic: false,
        proof: identity.evidence.filter(
          (e) => e.source === 'ui-account' || e.source === 'ui-profile',
        ),
        knownPersonFact: fact,
        uncertainty:
          'The stored person fact has no independently verified provenance; inspect before linking, especially across apps or to owner.',
      });
  }
  return proposals.slice(0, 10);
}

export function saveConversationIdentity(store: Store, identity: ConversationIdentity) {
  const all = store.get<ConversationIdentity[]>(registryKey) ?? [];
  store.set(registryKey, [...all.filter((x) => x.id !== identity.id), identity]);
}
