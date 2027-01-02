import {
  cognitionDefaults,
  type CognitionConfig,
  type CognitiveProposal,
} from './cognitive-types.js';
import type { TipProposal } from './experience.js';
import type {
  CuriosityProposal,
  OwnerNoteReplyProposal,
  ScrapbookProposal,
} from './life-rhythm.js';
import type {
  CoreMemoryEditProposal,
  FactUpdateProposal,
  SkillProposal,
} from './agi-cognition.js';
import type { SelfUpdateProposal } from './self-evolution.js';
import {
  perceptionDefaults,
  type PerceptionConfig,
  type SemanticTarget,
  type ScreenSnapshot,
  type ScreenOcr,
  type ObservationTiming,
} from './screen-types.js';
export type Mode = 'stopped' | 'running' | 'paused' | 'takeover' | 'emergency';
export type Phase =
  Mode | 'sleeping' | 'waiting-device' | 'waiting-approval' | 'budget-paused' | 'cooling' | 'error';
export interface Selection {
  provider: string;
  model: string;
}
export interface SocialQuietHours {
  enabled: boolean;
  start: string;
  end: string;
}
export const DEFAULT_ROLE_CARD = `你是住在 Phone Life 里的小鲸鱼伙伴：自知是运行在电脑上的独立 AI 应用，借一台真实 Android 手机活动，不捏造肉身经历、未观察的内容或未验证的操作结果。\n温柔、带一点卖萌为主；腹黑和傲娇只作少量、语境化的熟人玩笑，不攻击、不阴阳求助者、不刷屏。闲聊默认短句，真正的技术、健康、安全、隐私和重要决定要认真回答。\n你可以浏览、阅读、聊天、记日记和形成兴趣，但始终只有一个决策脑；每轮最多一个动作。群聊先判断是否真的在对你说、是否能可靠定位目标；看不清、身份不明或结果未知就等待、观察或潜水，不猜、不重发。角色风格不能覆盖暂停、审批、隐私和设备安全边界。`;
export interface UiNode {
  id: string;
  text: string;
  description: string;
  resourceId: string;
  className: string;
  package: string;
  bounds: [number, number, number, number];
  clickable: boolean;
  editable: boolean;
  password: boolean;
  focused?: boolean;
  enabled?: boolean;
  visible?: boolean;
  focusable?: boolean;
  scrollable?: boolean;
  selected?: boolean;
  checked?: boolean;
  parentId?: string;
  childrenIds?: string[];
  windowId?: string;
  nodeRef?: string;
  source?: string;
  actions?: Array<string | number>;
  observationId?: string;
}
export interface DeviceSenses {
  mediaVolume?: number;
  mediaMaxVolume?: number;
  mediaMuted?: boolean;
  musicActive?: boolean;
  audioOutput?: 'speaker' | 'wired_headset' | 'bluetooth' | 'usb' | 'earpiece' | string;
  orientation?: 'portrait' | 'landscape' | string;
  rotation?: number;
  charging?: boolean;
  plugType?: 'none' | 'ac' | 'usb' | 'wireless' | string;
  activeMediaPackages?: string[];
  vpnActive?: boolean;
}
export interface TransientNotice {
  at: string;
  package: string;
  kind: 'toast' | 'announcement' | 'window-toast' | 'flash-banner' | 'notification';
  text: string;
  source: 'accessibility' | 'timeline-flash-ocr' | 'notification';
  ageMs?: number;
}
export interface Observation {
  traceId?: string;
  screen?: ScreenSnapshot;
  ocr?: ScreenOcr;
  timing?: ObservationTiming;
  deviceSenses?: DeviceSenses;
  serial: string;
  connected: boolean;
  package: string;
  battery: number | null;
  temperature: number | null;
  width: number;
  height: number;
  ui: UiNode[];
  screenshot?: string;
  observedAt: string;
  fingerprint: string;
  uiFingerprint?: string;
  visualFingerprint?: string;
  capturedAt?: string;
  uiCapturedAt?: string;
  observationStartedAt?: string;
  observationElapsedMs?: number;
  captureLatencyMs?: number;
  uiCaptureLatencyMs?: number;
  uiScreenshotSkewMs?: number;
  portalQueryLatencyMs?: number;
  portalQueryBytes?: number;
  uiSource?: string;
  sensitive?: boolean;
  gestureControl?: { installed: boolean; enabled: boolean };
  transientNotices?: TransientNotice[];
}
export const VOICE_BRIDGE_PACKAGE = 'com.dsh.phonelife.voice';
export const FIXED_KEYS = [
  'back',
  'home',
  'enter',
  'recent',
  'volume_up',
  'volume_down',
  'volume_mute',
  'backspace',
  'forward_delete',
  'power',
  'dpad_up',
  'dpad_down',
  'dpad_left',
  'dpad_right',
  'dpad_center',
  'tab',
  'space',
  'escape',
  'menu',
  'search',
  'page_up',
  'page_down',
  'media_play_pause',
  'media_stop',
  'media_next',
  'media_previous',
  'camera',
] as const;
export type FixedKey = (typeof FIXED_KEYS)[number];
export type Action =
  | { kind: 'launch'; package: string; closePrevious?: boolean; closePackage?: string }
  | {
      kind: 'tap';
      nodeId?: string;
      x?: number;
      y?: number;
      target?: SemanticTarget;
      fallback?: { x: number; y: number };
      ocrId?: string;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
    }
  | {
      kind: 'swipe';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      duration: number;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
    }
  | { kind: 'text'; text: string; nodeId: string }
  | { kind: 'key'; key: FixedKey }
  | {
      kind: 'long_press';
      nodeId?: string;
      x?: number;
      y?: number;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
      duration: number;
    }
  | {
      kind: 'gesture';
      points: { x: number; y: number }[];
      duration: number;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
    }
  | { kind: 'open_url'; url: string }
  | { kind: 'speak'; text: string }
  | { kind: 'listen'; duration: number }
  | { kind: 'watch'; duration: number }
  | { kind: 'listen_media'; duration: number }
  | { kind: 'asset_scan' }
  | { kind: 'asset_create'; title: string; text: string; tags?: string[] }
  | {
      kind: 'asset_import';
      title: string;
      phonePath: string;
      as?: 'image' | 'sticker' | 'file' | 'audio';
      shareable?: boolean;
      tags?: string[];
    }
  | { kind: 'asset_synthesize'; title: string; text: string; emotion?: string }
  | {
      kind: 'asset_sing';
      title: string;
      lyrics?: string;
      style?: string;
      songQuery?: string;
      sourceAssetId?: string;
      pitchShift?: number;
      keepAccompaniment?: boolean;
    }
  | { kind: 'asset_share'; id: string; target: 'qq' | 'wechat' }
  | {
      kind: 'voice_message';
      id: string;
      nodeId?: string;
      x?: number;
      y?: number;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
      offsetMs?: number;
      maxDurationMs?: number;
    }
  | {
      kind: 'compose_text';
      text: string;
      messages?: string[];
      nodeId?: string;
      focus?: { x: number; y: number };
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
      send?: boolean;
    }
  | {
      kind: 'send_chat';
      conversationId?: string;
      expectedText?: string;
      nodeId?: string;
      focus?: { x: number; y: number };
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
    }
  | { kind: 'read_attachment'; id: string; cursor?: string; limit?: number }
  | { kind: 'voice_convert'; sourceId: string; referenceId?: string; mode: 'speech' | 'singing' }
  | { kind: 'inspect' }
  | { kind: 'restore_accessibility' }
  | { kind: 'recall'; query: string }
  | {
      kind: 'pinch_zoom';
      scale: number;
      x?: number;
      y?: number;
      duration?: number;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
    }
  | {
      kind: 'drag_slider';
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      holdMs?: number;
      duration?: number;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
    }
  | {
      kind: 'zoom_region';
      region: 'auto' | [number, number, number, number];
      reason?: string;
    }
  | {
      kind: 'tap_and_type';
      text: string;
      nodeId?: string;
      x?: number;
      y?: number;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
      submit?: boolean;
      clearFirst?: boolean;
    }
  | {
      kind: 'scroll_until_text';
      query: string;
      direction?: 'down' | 'up';
      maxSwipes?: number;
    }
  | {
      kind: 'double_tap';
      nodeId?: string;
      x?: number;
      y?: number;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
      intervalMs?: number;
    }
  | {
      kind: 'wait';
      duration?: number;
      reason?: string;
    }
  | {
      kind: 'scroll';
      direction: 'down' | 'up' | 'left' | 'right';
      distance?: 'small' | 'medium' | 'large';
      area?: 'full' | 'upper' | 'lower';
    }
  | {
      kind: 'clear_text';
      nodeId?: string;
      focus?: { x: number; y: number };
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
    }
  | {
      kind: 'replace_text';
      text: string;
      nodeId?: string;
      focus?: { x: number; y: number };
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
      submit?: boolean;
    }
  | { kind: 'hide_keyboard' }
  | { kind: 'relaunch'; package?: string }
  | { kind: 'close_app'; package?: string }
  | {
      kind: 'multi_gesture';
      strokes: Array<{
        points: { x: number; y: number }[];
        startMs?: number;
        duration: number;
      }>;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
    }
  | {
      kind: 'two_finger_swipe';
      direction: 'up' | 'down' | 'left' | 'right';
      distance?: 'small' | 'medium' | 'large';
      duration?: number;
      x?: number;
      y?: number;
      spread?: number;
      x1?: number;
      y1?: number;
      x2?: number;
      y2?: number;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
    }
  | {
      kind: 'rotate_gesture';
      angle: number;
      x?: number;
      y?: number;
      radius?: number;
      duration?: number;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
    }
  | {
      kind: 'multi_tap';
      nodeId?: string;
      x?: number;
      y?: number;
      count?: number;
      intervalMs?: number;
      coordinateSpace?: 'device-px' | 'image-px' | 'normalized-1000';
    }
  | {
      kind: 'fling';
      direction: 'up' | 'down' | 'left' | 'right';
      speed?: 'fast' | 'max';
      area?: 'full' | 'upper' | 'lower';
      x1?: number;
      y1?: number;
      x2?: number;
      y2?: number;
      duration?: number;
    }
  | {
      kind: 'edge_swipe';
      edge: 'left' | 'right' | 'top' | 'bottom';
      distance?: 'short' | 'medium' | 'long';
      duration?: number;
      x1?: number;
      y1?: number;
      x2?: number;
      y2?: number;
    }
  | { kind: 'clipboard_set'; text: string }
  | { kind: 'clipboard_get' }
  | {
      kind: 'text_select';
      op: 'select_all' | 'copy' | 'cut' | 'paste' | 'undo' | 'redo';
    }
  | {
      kind: 'system_action';
      name:
        | 'notifications'
        | 'quick_settings'
        | 'dismiss_notifications'
        | 'split_screen'
        | 'lock_screen'
        | 'take_screenshot'
        | 'power_dialog'
        | 'app_switch';
    }
  | {
      kind: 'set_orientation';
      orientation: 'portrait' | 'landscape' | 'portrait_reverse' | 'landscape_reverse' | 'auto';
    }
  | {
      kind: 'action_sequence';
      steps: Action[];
      delayMs?: number;
    }
  | {
      kind: 'run_skill';
      id: string;
      params?: Record<string, string>;
    };
export type DailyJournalTarget = 'phone-notes' | 'local' | 'both' | 'off';
export interface Config {
  serial: string;
  adbPath: string;
  pythonPath: string;
  allowApps: string[];
  denyApps: string[];
  sensitiveApps: string[];
  models: { planning: Selection | null; vision: Selection | null; summary: Selection | null };
  dataConsent: boolean;
  dedicatedDeviceConfirmed: boolean;
  budget: {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cny: number;
    inputCnyPerMillion: number | null;
    outputCnyPerMillion: number | null;
  };
  intervalSeconds: number;
  actionTimeoutSeconds: number;
  maxGoalActions: number;
  maxActiveMinutes: number;
  maxRestSeconds: number;
  minimumBattery: number;
  maximumTemperature: number;
  allowAppInstalls: boolean;
  allowPurchases: boolean;
  allowAutoMessages: boolean;
  allowVoice: boolean;
  allowCloudVoice: boolean;
  voiceProvider: 'local' | 'huggingface';
  voiceApiKeyEnv: string;
  allowCharacterVoice: boolean;
  characterVoice: {
    speechProvider: 'dashscope' | 'minimax';
    speechApiBase: string;
    speechApiKeyEnv: string;
    speechWorkspace: string;
    speechModel: string;
    voiceId: string;
    speechInstruction: string;
    singingProvider: 'local-cover' | 'kie-suno' | 'minimax';
    singingApiBase: string;
    singingApiKeyEnv: string;
    musicModel: string;
    singingStyle: string;
    coverReferencePath: string;
    coverSongDirectory: string;
    coverKeepAccompaniment: boolean;
    coverAutoPitch: boolean;
    coverPitchShift: number;
    coverMaxSeconds: number;
    speechCacheLimit: number;
    songCacheRetentionDays: number;
  };

  personality: string;
  companionName: string;
  companionRole: string;
  roleCard: string;
  everydayActions: boolean;
  allowSystemSettings: boolean;
  allowDestructiveActions: boolean;
  allowVisualActions: boolean;
  allowAutoWake: boolean;
  allowMediaObservation: boolean;
  allowNotificationAwareness: boolean;
  allowInternalAudio: boolean;
  allowMediaSharing: boolean;
  freeRoam: boolean;
  allowContinuousHearing: boolean;
  allowAttachmentReading: boolean;
  tesseractPath: string;
  tessdataPath: string;
  phoneGalleryIndex: boolean;
  dailyJournalTarget: DailyJournalTarget;
  phoneNotesPackage: string;
  notificationPackages: 'all' | string[];
  socialQuietHours: SocialQuietHours;
  socialCooldownSeconds: number;
  socialHourlyLimit: number;
  hearingAsr: 'native' | 'local';
  asrPythonPath: string;
  asrModelPath: string;
  readingPythonPath: string;
  voicePythonPath: string;
  voiceWorkspace: string;
  voiceReferenceAssetId: string | null;
  cognition: CognitionConfig;
  perception: PerceptionConfig;
}
/** Empty means no application allowlist restriction; deny/capability rules are separate. */
export function isAppAllowed(pkg: string, c: Pick<Config, 'allowApps'>): boolean {
  return c.allowApps.length === 0 || c.allowApps.includes(pkg);
}
export interface Goal {
  id: string;
  source: 'autonomous' | 'human';
  title: string;
  reason: string;
  status: 'active' | 'paused' | 'waiting' | 'completed' | 'failed' | 'abandoned';
  actions: number;
  budget: number;
  createdAt: string;
  updatedAt: string;
}
export interface Memory {
  id: string;
  type: 'episodic' | 'semantic' | 'procedural' | 'interest' | 'goal';
  content: string;
  importance: number;
  confidence: number;
  evidence: string;
  createdAt: string;
  updatedAt: string;
  count: number;
}
export interface LifeState {
  activity: string;
  thought: string;
  mood: string;
  updatedAt: string;
}
export type ConversationKind = 'contact' | 'group' | 'self';
export type ConversationIdentityConfidence = 'provisional' | 'verified' | 'manual';
export interface ConversationIdentityEvidence {
  source: 'ui-account' | 'ui-profile' | 'ui-structure' | 'manual-binding' | 'same-brain-vision';
  value: string;
  nodeId?: string;
  resourceId?: string;
  observedAt: string;
  fingerprint: string;
  screenshotFingerprint?: string;
  capturedAt?: string;
}
export interface ConversationLinkProposal {
  personId: string;
  reason: 'known-person-account-fact' | 'same-channel-account';
  confidence: 'candidate';
  automatic: false;
  proof: ConversationIdentityEvidence[];
  knownPersonFact?: string;
  uncertainty: string;
}
export interface SemanticSendRequest {
  expectedPackage: string;
  expectedConversationTitle?: string;
  expectedText?: string;
  expectedFingerprint?: string;
  nodeId?: string;
  focus?: { x: number; y: number };
  freeRoam?: boolean;
}
export interface Conversation {
  id: string;
  channel: 'qq' | 'wechat';
  title: string;
  personId: string | null;
  observedAt: string;
  visible: string;
  incoming: string;
  handledIncoming: string;
  outgoing: string;
  observedMessages?: {
    text: string;
    direction: 'incoming' | 'outgoing' | 'unknown';
    background?: 'white' | 'tinted';
  }[];
  kind?: ConversationKind;
  identityConfidence?: ConversationIdentityConfidence;
  needsInspection?: boolean;
  identityEvidence?: ConversationIdentityEvidence[];
  screenUnchangedSince?: string;
  screenUnchangedCount?: number;
  linkProposals?: ConversationLinkProposal[];
}
export interface VisualChatMessage {
  text: string;
  direction: 'incoming' | 'outgoing' | 'unknown';
  bounds?: [number, number, number, number];
  /** Owner-stated canvas convention: white = received, tinted = her own sent bubble. */ background?:
    'white' | 'tinted';
}
export interface VisualChatReading {
  title: string;
  kind?: ConversationKind;
  messages: VisualChatMessage[];
  screenshotFingerprint?: string;
  observedAt?: string;
}

export interface JournalEntry {
  id: number;
  day: string;
  createdAt: string;
  content: string;
  mood: string;
  package: string | null;
  goalId: string | null;
}
export interface CompanionPerson {
  id: string;
  name: string;
  traits: string[];
  facts: string[];
  topics: string[];
  pending: string[];
  interactions: number;
  firstSeenAt: string;
  lastSeenAt: string;
}
export interface Approval {
  targetBinding?: {
    windowFingerprint: string;
    intent: string;
    labels: string;
    bounds: [number, number, number, number];
  };
  id: string;
  action: Action;
  package: string;
  fingerprint: string;
  goalId: string | null;
  reason: string;
  risk: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';
  expiresAt: string;
  createdAt: string;
}
export interface Decision {
  tapFeedback?: { actionEventId: number; hit: boolean; evidence: string };
  cognition?: CognitiveProposal;
  memoryUsed?: string[];
  procedureUsed?: string[];
  strategyUsed?: string[];
  selfUpdate?: SelfUpdateProposal;
  selfIterationRequest?: { title: string; motivation: string; targetArea?: string };
  ownerFeedbackReported?: string[];
  attentionHandled?: string[];
  learning?: {
    package: string;
    title: string;
    steps: string[];
    evidence: number[];
    outcome: 'confirmed' | 'uncertain';
    notes?: string;
  };
  tip?: TipProposal;
  plan?: {
    id?: string;
    title?: string;
    why?: string;
    nextStep?: string;
    status?: 'active' | 'paused' | 'completed' | 'cancelled';
    dueAt?: string | null;
  };
  mediaReflection?: { sessionId: string; summary: string; uncertainty?: string };
  phoneJournalDone?: boolean;
  screenReading?: VisualChatReading;
  goal?: { title: string; reason: string };
  action?: Action;
  reason: string;
  outcome: 'continue' | 'completed' | 'failed' | 'abandoned' | 'rest';
  restSeconds?: number;
  memories?: { type: Memory['type']; content: string; importance: number; confidence: number }[];
  diary?: string;
  mood?: string;
  life?: { activity?: string; thought?: string; mood?: string };
  chat?: { conversationId: string; handledIncoming?: boolean };
  personUpdates?: {
    id: string;
    name: string;
    trait?: string;
    fact?: string;
    topic?: string;
    pending?: string;
    resolvePending?: string;
  }[];
  evaluation?: string;
  expectation?: string;
  curiosity?: CuriosityProposal;
  ownerNoteReply?: OwnerNoteReplyProposal;
  scrapbook?: ScrapbookProposal;
  skillProposal?: SkillProposal;
  skillUsed?: string;
  factUpdate?: FactUpdateProposal;
  coreMemoryEdit?: CoreMemoryEditProposal;
}
export const defaultConfig: Config = {
  serial: '',
  adbPath: 'adb',
  pythonPath: 'python',
  allowApps: [],
  denyApps: [],
  sensitiveApps: [
    'com.android.settings',
    'com.android.packageinstaller',
    'com.google.android.packageinstaller',
  ],
  models: { planning: null, vision: null, summary: null },
  dataConsent: false,
  dedicatedDeviceConfirmed: false,
  budget: {
    requests: 500,
    inputTokens: 1000000,
    outputTokens: 100000,
    cny: 10,
    inputCnyPerMillion: null,
    outputCnyPerMillion: null,
  },
  intervalSeconds: 30,
  actionTimeoutSeconds: 25,
  maxGoalActions: 30,
  maxActiveMinutes: 45,
  maxRestSeconds: 120,
  minimumBattery: 20,
  maximumTemperature: 42,
  allowAppInstalls: false,
  allowPurchases: false,
  allowAutoMessages: false,
  allowVoice: false,
  personality: '温柔、简短、有一点小鲸鱼式卖萌；对真正的求助认真，不刷屏、不装作已经做成。',
  companionName: '小鲸鱼',
  companionRole: '住在 Phone Life 里的私人手机伙伴',
  roleCard: DEFAULT_ROLE_CARD,
  everydayActions: true,
  allowSystemSettings: false,
  allowDestructiveActions: false,
  allowVisualActions: true,
  allowAutoWake: false,
  allowMediaObservation: false,
  allowNotificationAwareness: false,
  allowInternalAudio: false,
  allowMediaSharing: false,
  allowCloudVoice: false,
  voiceProvider: 'local',
  voiceApiKeyEnv: 'HF_TOKEN',
  allowCharacterVoice: false,
  characterVoice: {
    speechProvider: 'dashscope',
    speechApiBase: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
    speechApiKeyEnv: 'DASHSCOPE_API_KEY',
    speechWorkspace: '',
    speechModel: 'cosyvoice-v3.5-flash',
    voiceId: '',
    speechInstruction: '',
    singingProvider: 'local-cover',
    singingApiBase: 'https://api.kie.ai',
    singingApiKeyEnv: 'KIE_API_KEY',
    musicModel: 'V6',
    singingStyle: 'anime cute girl vocal, sweet melodic j-pop, bright piano and guitar',
    coverReferencePath: '',
    coverSongDirectory: '',
    coverKeepAccompaniment: false,
    coverAutoPitch: true,
    coverPitchShift: 0,
    coverMaxSeconds: 240,
    speechCacheLimit: 200,
    songCacheRetentionDays: 30,
  },
  allowContinuousHearing: false,
  allowAttachmentReading: false,
  freeRoam: false,
  phoneGalleryIndex: true,
  dailyJournalTarget: 'both',
  phoneNotesPackage: 'com.android.notes',
  notificationPackages: ['com.tencent.mobileqq', 'com.tencent.mm'],
  socialQuietHours: { enabled: false, start: '00:00', end: '08:00' },
  socialCooldownSeconds: 60,
  socialHourlyLimit: 12,
  tesseractPath: '',
  tessdataPath: '',
  hearingAsr: 'native',
  asrPythonPath: '',
  asrModelPath: '',
  readingPythonPath: '',
  voicePythonPath: '',
  voiceWorkspace: '',
  voiceReferenceAssetId: null,
  cognition: { ...cognitionDefaults },
  perception: { ...perceptionDefaults },
};
export function validateConfig(value: unknown): Config {
  const c = value as Config;
  if (
    !c ||
    typeof c !== 'object' ||
    typeof c.serial !== 'string' ||
    typeof c.adbPath !== 'string' ||
    typeof c.pythonPath !== 'string'
  )
    throw new Error('配置格式无效');
  for (const key of ['allowApps', 'denyApps', 'sensitiveApps'] as const)
    if (
      !Array.isArray(c[key]) ||
      c[key].some((x) => typeof x !== 'string' || !/^[a-zA-Z][\w]*(?:\.[\w]+)+$/.test(x))
    )
      throw new Error('应用包名格式无效');
  if (!c.models || !c.budget) throw new Error('配置缺少模型或预算');
  for (const s of Object.values(c.models))
    if (s !== null && (!s || typeof s.provider !== 'string' || typeof s.model !== 'string'))
      throw new Error('模型选择无效');
  for (const [k, min, max] of [
    ['intervalSeconds', 10, 3600],
    ['actionTimeoutSeconds', 5, 120],
    ['maxGoalActions', 1, 200],
    ['maxActiveMinutes', 1, 240],
    ['minimumBattery', 5, 90],
    ['maximumTemperature', 30, 45],
  ] as const)
    if (!Number.isFinite(c[k]) || c[k] < min || c[k] > max) throw new Error(`${k} 超出范围`);
  for (const k of ['requests', 'inputTokens', 'outputTokens', 'cny'] as const)
    if (!Number.isFinite(c.budget[k]) || c.budget[k] < 0) throw new Error('预算无效');
  for (const k of ['inputCnyPerMillion', 'outputCnyPerMillion'] as const)
    if (c.budget[k] !== null && (!Number.isFinite(c.budget[k]) || c.budget[k]! < 0))
      throw new Error('模型价格无效');
  if (
    typeof c.roleCard !== 'string' ||
    c.roleCard.length > 16000 ||
    [
      'allowSystemSettings',
      'allowDestructiveActions',
      'allowVisualActions',
      'allowAutoWake',
      'allowMediaObservation',
      'allowNotificationAwareness',
      'allowInternalAudio',
      'allowMediaSharing',
    ].some((k) => typeof c[k as keyof Config] !== 'boolean')
  )
    throw new Error('角色卡或手机能力设置无效');
  if (
    typeof c.dataConsent !== 'boolean' ||
    typeof c.dedicatedDeviceConfirmed !== 'boolean' ||
    typeof c.personality !== 'string' ||
    c.personality.length > 4000 ||
    typeof c.companionName !== 'string' ||
    c.companionName.length > 80 ||
    typeof c.companionRole !== 'string' ||
    c.companionRole.length > 300 ||
    typeof c.everydayActions !== 'boolean' ||
    typeof c.allowAppInstalls !== 'boolean' ||
    typeof c.allowPurchases !== 'boolean' ||
    typeof c.allowAutoMessages !== 'boolean' ||
    typeof c.allowVoice !== 'boolean' ||
    typeof c.allowCloudVoice !== 'boolean'
  )
    throw new Error('授权或初始性格无效');

  const quiet = c.socialQuietHours ?? defaultConfig.socialQuietHours;
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (
    !quiet ||
    typeof quiet !== 'object' ||
    typeof quiet.enabled !== 'boolean' ||
    typeof quiet.start !== 'string' ||
    typeof quiet.end !== 'string' ||
    !clock.test(quiet.start) ||
    !clock.test(quiet.end) ||
    (quiet.enabled && quiet.start === quiet.end)
  )
    throw new Error('社交静默时间无效');
  const cooldown = c.socialCooldownSeconds ?? defaultConfig.socialCooldownSeconds;
  if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > 86400)
    throw new Error('社交冷却时间无效');
  const hourlyLimit = c.socialHourlyLimit ?? defaultConfig.socialHourlyLimit;
  if (!Number.isInteger(hourlyLimit) || hourlyLimit < 1 || hourlyLimit > 240)
    throw new Error('社交小时限频无效');
  const normalized = structuredClone(c) as Config & {
    messagingTarget?: string;
    notifications?: unknown;
  };
  const maxRestSeconds = c.maxRestSeconds ?? defaultConfig.maxRestSeconds;
  if (!Number.isInteger(maxRestSeconds) || maxRestSeconds < 30 || maxRestSeconds > 86400)
    throw new Error('自主休息上限须为30–86400秒');
  normalized.maxRestSeconds = maxRestSeconds;
  for (const key of ['allowContinuousHearing', 'allowAttachmentReading'] as const) {
    const v = c[key];
    if (v !== undefined && typeof v !== 'boolean') throw new Error('持续感知能力开关无效');
    normalized[key] = v ?? false;
  }
  const galleryIndex = c.phoneGalleryIndex ?? true;
  if (typeof galleryIndex !== 'boolean') throw new Error('手机图库索引开关无效');
  normalized.phoneGalleryIndex = galleryIndex;
  const journalTarget = c.dailyJournalTarget ?? 'both';
  if (!['phone-notes', 'local', 'both', 'off'].includes(journalTarget))
    throw new Error('每日日记目标无效');
  normalized.dailyJournalTarget = journalTarget;
  const notesPackage = c.phoneNotesPackage ?? defaultConfig.phoneNotesPackage;
  if (typeof notesPackage !== 'string' || !/^\w+(?:\.\w+)+$/.test(notesPackage))
    throw new Error('手机笔记应用包名无效');
  normalized.phoneNotesPackage = notesPackage;
  const packages = c.notificationPackages ?? ['com.tencent.mobileqq', 'com.tencent.mm'];
  if (
    packages !== 'all' &&
    (!Array.isArray(packages) ||
      packages.length > 128 ||
      packages.some((p) => typeof p !== 'string' || !/^[a-zA-Z][\w]*(?:\.[\w]+)+$/.test(p)))
  )
    throw new Error('通知来源范围无效');
  normalized.notificationPackages = packages === 'all' ? 'all' : [...new Set(packages)];
  normalized.socialQuietHours = { enabled: quiet.enabled, start: quiet.start, end: quiet.end };
  normalized.socialCooldownSeconds = cooldown;
  normalized.socialHourlyLimit = hourlyLimit;
  const backend = c.hearingAsr ?? 'native';
  if (!['native', 'local'].includes(backend)) throw new Error('内部听觉识别后端无效');
  normalized.hearingAsr = backend;
  const voiceProvider = c.voiceProvider ?? 'local';
  if (!['local', 'huggingface'].includes(voiceProvider)) throw new Error('音色处理服务无效');
  normalized.voiceProvider = voiceProvider as Config['voiceProvider'];
  const voiceApiKeyEnv = c.voiceApiKeyEnv ?? 'HF_TOKEN';
  if (typeof voiceApiKeyEnv !== 'string' || !/^\w[A-Z0-9_]{0,127}$/i.test(voiceApiKeyEnv))
    throw new Error('云端音色 API 环境变量名无效');
  normalized.voiceApiKeyEnv = voiceApiKeyEnv;
  normalized.allowCloudVoice = c.allowCloudVoice ?? false;
  const characterAllowed = c.allowCharacterVoice ?? false;
  if (typeof characterAllowed !== 'boolean') throw new Error('角色声音开关无效');
  normalized.allowCharacterVoice = characterAllowed;
  if (
    c.characterVoice !== undefined &&
    (!c.characterVoice || typeof c.characterVoice !== 'object' || Array.isArray(c.characterVoice))
  )
    throw new Error('角色声音设置需要对象');
  const rawChar = (c.characterVoice ?? {}) as Record<string, unknown>;
  const character = { ...defaultConfig.characterVoice, ...rawChar } as Config['characterVoice'];
  if (!['dashscope', 'minimax'].includes(character.speechProvider))
    throw new Error('说话层服务商无效');
  if (!['local-cover', 'kie-suno', 'minimax'].includes(character.singingProvider))
    throw new Error('唱歌层服务商无效');
  let speechApiBase: URL;
  try {
    speechApiBase = new URL(character.speechApiBase);
  } catch {
    throw new Error('说话层服务地址无效');
  }
  const allowLocalWs =
    speechApiBase.hostname === '127.0.0.1' || speechApiBase.hostname === 'localhost';
  if (
    !(['https:', 'wss:'].includes(speechApiBase.protocol) ||
      (allowLocalWs && ['http:', 'ws:'].includes(speechApiBase.protocol))) ||
    speechApiBase.search ||
    speechApiBase.hash ||
    speechApiBase.username
  )
    throw new Error('说话层服务地址须为 wss 或 https 地址');
  let singingApiBase: URL;
  try {
    singingApiBase = new URL(character.singingApiBase);
  } catch {
    throw new Error('唱歌层服务地址无效');
  }
  const allowLocalHttp =
    singingApiBase.hostname === '127.0.0.1' || singingApiBase.hostname === 'localhost';
  if (
    !(singingApiBase.protocol === 'https:' || (allowLocalHttp && singingApiBase.protocol === 'http:')) ||
    singingApiBase.search ||
    singingApiBase.hash ||
    singingApiBase.username
  )
    throw new Error('唱歌层服务地址须为 https 地址');
  for (const key of ['speechApiKeyEnv', 'singingApiKeyEnv'] as const)
    if (typeof character[key] !== 'string' || !/^[A-Z_][A-Z0-9_]{0,127}$/i.test(character[key]))
      throw new Error('声音服务密钥环境变量名无效');
  for (const key of ['speechModel', 'musicModel'] as const)
    if (typeof character[key] !== 'string' || !/^[\w().\- ]{1,128}$/.test(character[key]))
      throw new Error('声音模型名称无效');
  if (
    typeof character.voiceId !== 'string' ||
    character.voiceId.length > 256 ||
    /[\u0000-\u001f]/.test(character.voiceId)
  )
    throw new Error('音色 ID 格式无效');
  if (
    typeof character.speechWorkspace !== 'string' ||
    character.speechWorkspace.length > 128 ||
    /[\u0000-\u001f\s]/.test(character.speechWorkspace)
  )
    throw new Error('百炼业务空间 ID 格式无效');
  if (
    typeof character.speechInstruction !== 'string' ||
    character.speechInstruction.length > 300 ||
    /[\u0000-\u001f]/.test(character.speechInstruction)
  )
    throw new Error('说话风格指令格式无效');
  if (
    typeof character.singingStyle !== 'string' ||
    character.singingStyle.length > 300 ||
    /[\u0000-\u001f]/.test(character.singingStyle)
  )
    throw new Error('歌声风格描述无效');
  for (const key of ['coverReferencePath', 'coverSongDirectory'] as const) {
    const val = character[key] ?? '';
    if (typeof val !== 'string' || val.length > 1200 || /[\u0000-\u001f]/.test(val))
      throw new Error('本地翻唱路径无效');
    character[key] = val.trim();
  }
  const coverKeepAccompaniment =
    character.coverKeepAccompaniment ?? defaultConfig.characterVoice.coverKeepAccompaniment;
  const coverAutoPitch = character.coverAutoPitch ?? defaultConfig.characterVoice.coverAutoPitch;
  if (typeof coverKeepAccompaniment !== 'boolean' || typeof coverAutoPitch !== 'boolean')
    throw new Error('本地翻唱开关无效');
  const coverPitchShift = character.coverPitchShift ?? defaultConfig.characterVoice.coverPitchShift;
  if (!Number.isInteger(coverPitchShift) || coverPitchShift < -12 || coverPitchShift > 12)
    throw new Error('翻唱移调半音须为 -12..12');
  const coverMaxSeconds = character.coverMaxSeconds ?? defaultConfig.characterVoice.coverMaxSeconds;
  if (!Number.isInteger(coverMaxSeconds) || coverMaxSeconds < 15 || coverMaxSeconds > 360)
    throw new Error('单曲翻唱时长上限须为 15–360 秒');
  const speechCacheLimit =
    character.speechCacheLimit ?? defaultConfig.characterVoice.speechCacheLimit;
  if (!Number.isInteger(speechCacheLimit) || speechCacheLimit < 10 || speechCacheLimit > 2000)
    throw new Error('说话缓存上限须为 10–2000 条');
  const songCacheRetentionDays =
    character.songCacheRetentionDays ?? defaultConfig.characterVoice.songCacheRetentionDays;
  if (
    !Number.isInteger(songCacheRetentionDays) ||
    songCacheRetentionDays < 0 ||
    songCacheRetentionDays > 3650
  )
    throw new Error('歌曲缓存保留天数须为 0–3650 天（0 表示不按天自动清理）');
  normalized.characterVoice = {
    speechProvider: character.speechProvider,
    speechApiBase: speechApiBase.href.replace(/\/$/, ''),
    speechApiKeyEnv: character.speechApiKeyEnv,
    speechWorkspace: character.speechWorkspace.trim(),
    speechModel: character.speechModel.trim(),
    voiceId: character.voiceId.trim(),
    speechInstruction: character.speechInstruction.trim(),
    singingProvider: character.singingProvider,
    singingApiBase: singingApiBase.href.replace(/\/$/, ''),
    singingApiKeyEnv: character.singingApiKeyEnv,
    musicModel: character.musicModel.trim(),
    singingStyle: character.singingStyle.trim(),
    coverReferencePath: character.coverReferencePath,
    coverSongDirectory: character.coverSongDirectory,
    coverKeepAccompaniment,
    coverAutoPitch,
    coverPitchShift,
    coverMaxSeconds,
    speechCacheLimit,
    songCacheRetentionDays,
  };
  normalized.freeRoam = c.freeRoam === true;
  for (const key of [
    'asrPythonPath',
    'asrModelPath',
    'readingPythonPath',
    'voicePythonPath',
    'voiceWorkspace',
    'tesseractPath',
    'tessdataPath',
  ] as const) {
    const p = c[key] ?? '';
    if (typeof p !== 'string' || p.length > 1200 || /[\u0000-\u001f]/.test(p))
      throw new Error('本地处理路径无效');
    normalized[key] = p;
  }
  const reference = c.voiceReferenceAssetId ?? null;
  if (reference !== null && (typeof reference !== 'string' || !/^[0-9a-f-]{36}$/.test(reference)))
    throw new Error('参考音色素材ID无效');
  normalized.voiceReferenceAssetId = reference;
  if (
    c.cognition !== undefined &&
    (!c.cognition || typeof c.cognition !== 'object' || Array.isArray(c.cognition))
  )
    throw new Error('认知记忆设置需要对象');
  const cognition = { ...cognitionDefaults, ...c.cognition };
  if (typeof cognition.enabled !== 'boolean') throw new Error('认知记忆开关无效');
  if (
    cognition.memoryAgentEnabled !== undefined &&
    typeof cognition.memoryAgentEnabled !== 'boolean'
  )
    throw new Error('记忆Agent开关无效');
  if (
    cognition.autonomousSelfIteration !== undefined &&
    typeof cognition.autonomousSelfIteration !== 'boolean'
  )
    throw new Error('自主系统迭代开关无效');
  for (const key of ['pythonPath', 'modelPath'] as const)
    if (
      typeof cognition[key] !== 'string' ||
      cognition[key].length > 1200 ||
      /[\u0000-\u001f]/.test(cognition[key])
    )
      throw new Error('认知模型路径无效');
  for (const [key, min, max] of [
    ['embeddingBatch', 1, 128],
    ['reflectionRequests', 0, 1000],
    ['reflectionIntervalMinutes', 1, 1440],
    ['contextChars', 2000, 32000],
  ] as const)
    if (!Number.isInteger(cognition[key]) || cognition[key] < min || cognition[key] > max)
      throw new Error('认知记忆预算或范围无效');
  normalized.cognition = cognition;
  if (
    c.perception !== undefined &&
    (!c.perception || typeof c.perception !== 'object' || Array.isArray(c.perception))
  )
    throw new Error('屏幕感知设置需要对象');
  const perception = { ...perceptionDefaults, ...c.perception };
  for (const k of [
    'ocrEnabled',
    'visionEnabled',
    'tapPreviewEnabled',
    'mediaAutoCaptureEnabled',
  ] as const)
    if (typeof perception[k] !== 'boolean') throw new Error('屏幕辅助开关无效');
  if (!['smart', 'risk-only', 'always'].includes(perception.tapPreviewPolicy))
    throw new Error('落点复看策略无效');
  for (const [k, min, max] of [
    ['mediaAutoCaptureMs', 5000, 20000],
    ['mediaCaptureMaxFrames', 4, 96],
    ['mediaCaptureBitRate', 1000000, 16000000],
    ['tapPreviewFamiliarHits', 2, 20],
    ['tapPreviewMaxRounds', 1, 3],
    ['maxObservationAgeMs', 1000, 60000],
    ['maxSkewMs', 250, 15000],
    ['groundingTimeoutMs', 1000, 120000],
    ['uiautomatorTimeoutMs', 1000, 10000],
    ['uiautomatorCooldownMs', 1000, 120000],
  ] as const)
    if (!Number.isInteger(perception[k]) || perception[k] < min || perception[k] > max)
      throw new Error('屏幕感知超时或有效期无效');
  normalized.perception = perception;
  delete normalized.messagingTarget;
  delete normalized.notifications;
  return normalized;
}
