export const evidenceText = (value: unknown) =>
  value === undefined ? '暂未获取到状态。' : JSON.stringify(value, null, 2);

export const assetSize = (bytes: number) =>
  Number.isFinite(bytes) && bytes >= 0
    ? bytes < 1024
      ? `${bytes} B`
      : bytes < 1024 * 1024
        ? `${(bytes / 1024).toFixed(1)} KB`
        : `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : '大小未知';

export const humanDateTime = (value: unknown, fallback = '未知时间'): string => {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleString('zh-CN', {
    ...(sameYear ? {} : { year: 'numeric' }),
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
};

export const humanMode = (mode: unknown): string => {
  const map: Record<string, string> = {
    running: '自主生活中',
    paused: '已暂停',
    takeover: '人工接管中',
    stopped: '未启动',
    emergency: '紧急停止',
    unknown: '未知',
  };
  return typeof mode === 'string' && map[mode] ? map[mode] : typeof mode === 'string' && mode ? mode : '未知';
};

export const humanAssetKind = (kind: unknown, mime?: unknown): string => {
  const m = typeof mime === 'string' ? mime.toLowerCase() : '';
  if (m.startsWith('image/gif') || kind === 'sticker' || kind === 'emoji') return '表情 / 动图';
  if (m.startsWith('image/') || kind === 'image') return '图片';
  if (m.startsWith('audio/') || kind === 'audio') return '音频';
  if (m.startsWith('video/') || kind === 'video') return '视频';
  if (m === 'application/pdf') return 'PDF 文档';
  if (m.startsWith('text/') || kind === 'text' || kind === 'note') return '文本手记';
  if (kind === 'document') return '文档';
  if (kind === 'file') return '文件';
  return typeof kind === 'string' && kind ? kind : '素材';
};

const ORIGIN_LABELS: Record<string, string> = {
  'companion-creation': '她自己创作',
  'companion-saved': '从手机收藏',
  'companion-collection': '从手机收藏',
  'phone-import': '从手机导入',
  'owner-upload': '由你上传',
  'manual-upload': '由你上传',
  'user-upload': '由你上传',
  'voice-conversion': '音色转换生成',
  'voice-convert': '音色转换生成',
  'voice-tts': '语音合成',
  tts: '语音合成',
  'character-voice': '角色声音合成',
  screenshot: '屏幕截图',
};

export const humanAssetOrigin = (origin: unknown): string => {
  if (origin == null || origin === '') return '来源未知';
  if (typeof origin === 'string') return ORIGIN_LABELS[origin] ?? origin;
  if (typeof origin === 'object' && !Array.isArray(origin)) {
    const rec = origin as Record<string, unknown>;
    const raw = rec.source ?? rec.kind ?? rec.type;
    const label = typeof raw === 'string' ? (ORIGIN_LABELS[raw] ?? raw) : '';
    const extra = typeof rec.title === 'string' ? rec.title : typeof rec.app === 'string' ? rec.app : '';
    if (label && extra) return `${label}（${extra}）`;
    if (label) return label;
    if (extra) return `来自 ${extra}`;
  }
  return '来自手机记录';
};

export const humanHearingState = (state: unknown): string => {
  const map: Record<string, string> = {
    listening: '聆听中',
    idle: '空闲',
    stopped: '已停止',
    paused: '已暂停',
    unavailable: '不可用',
    error: '异常',
  };
  return typeof state === 'string' && map[state] ? map[state] : typeof state === 'string' && state ? state : '暂未获取';
};

export const humanHearingSource = (source: unknown): string => {
  const map: Record<string, string> = {
    'android-audio-playback-capture': '手机内部音轨',
    'phone-bridge': '手机语音桥',
    native: '系统原生',
    local: '本地识别',
    transport: '传输通道',
  };
  return typeof source === 'string' && map[source] ? map[source] : typeof source === 'string' && source ? source : '未知';
};

const APP_NAMES: Record<string, string> = {
  'com.tencent.mm': '微信',
  'com.tencent.mobileqq': 'QQ',
  'com.bbk.launcher2': '手机桌面',
  'com.miui.home': '手机桌面',
  'com.huawei.android.launcher': '手机桌面',
  'com.oppo.launcher': '手机桌面',
  'com.android.launcher3': '手机桌面',
  'com.xiaoheihe.android': '小黑盒',
  'com.max.xiaoheihe': '小黑盒',
  'tv.danmaku.bili': '哔哩哔哩',
  'com.example.piliplus': 'PiliPlus',
  'cn.toside.music.mobile': 'LX Music',
  'com.shizi.tool.p3': '动漫共和国',
  'com.twitter.android': 'X',
  'com.github.android': 'GitHub',
  'com.moonshot.kimichat': 'Kimi',
  'com.openai.chatgpt': 'ChatGPT',
  'com.ss.android.ugc.aweme': '抖音',
  'com.xingin.xhs': '小红书',
  'com.zhihu.android': '知乎',
  'com.sina.weibo': '微博',
  'com.netease.cloudmusic': '网易云音乐',
  'com.tencent.qqmusic': 'QQ 音乐',
  'com.android.settings': '系统设置',
  'com.android.systemui': '系统界面',
  'com.mobilerun.portal': '输入法桥',
  'com.android.notes': '手机笔记',
  'com.vivo.notes': '原子笔记',
  'com.miui.notes': '小米笔记',
  'com.eg.android.AlipayGphone': '支付宝',
  'com.taobao.taobao': '淘宝',
  'com.jingdong.app.mall': '京东',
  'com.sankuai.meituan': '美团',
  'com.autonavi.minimap': '高德地图',
  'com.baidu.BaiduMap': '百度地图',
  'com.android.chrome': 'Chrome 浏览器',
  'com.microsoft.emmx': 'Edge 浏览器',
  'com.UCMobile': 'UC 浏览器',
  'com.quark.browser': '夸克',
  'com.dragon.read': '番茄小说',
  'com.qidian.QDReader': '起点读书',
  'com.tencent.weread': '微信读书',
  'com.kugou.android': '酷狗音乐',
  'com.luna.music': '汽水音乐',
  'com.dsh.phonelife.voice': 'Phone Life 桥接',
};

export const humanAppName = (pkg: unknown): string => {
  if (typeof pkg !== 'string' || !pkg.trim()) return '';
  return APP_NAMES[pkg] ?? pkg;
};

const clipText = (value: unknown, max = 60): string => {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned.length > max ? cleaned.slice(0, max) + '…' : cleaned;
};

export const humanActionText = (action: any): string => {
  if (!action || typeof action !== 'object') return '执行操作';
  switch (action.kind) {
    case 'launch':
      return `打开「${humanAppName(action.package) || '应用'}」`;
    case 'tap': {
      const label = clipText(action.target?.text || action.target?.description, 28);
      return label ? `点击「${label}」` : '点击屏幕';
    }
    case 'long_press': {
      const label = clipText(action.target?.text || action.target?.description, 28);
      return label ? `长按「${label}」` : '长按屏幕';
    }
    case 'double_tap':
      return '双击屏幕';
    case 'compose_text': {
      if (Array.isArray(action.messages) && action.messages.length >= 2) {
        const preview = action.messages
          .slice(0, 4)
          .map((m: string) => clipText(m, 20))
          .filter(Boolean)
          .join(' / ');
        return `连发 ${action.messages.length} 条：「${preview}」`;
      }
      const text = clipText(action.text, 48);
      if (action.send === true) return text ? `输入并发送：「${text}」` : '输入并发送';
      return text ? `输入文字：「${text}」` : '输入文字';
    }
    case 'text': {
      const text = clipText(action.text, 48);
      return text ? `输入文字：「${text}」` : '输入文字';
    }
    case 'clear_text':
      return '清空输入框';
    case 'replace_text': {
      const text = clipText(action.text, 48);
      return text ? `替换输入：「${text}」` : '替换输入文字';
    }
    case 'tap_and_type': {
      const text = clipText(action.text, 48);
      return text ? `点框并输入：「${text}」` : '点框输入文字';
    }
    case 'hide_keyboard':
      return '收起软键盘';
    case 'relaunch':
      return `冷重启「${humanAppName(action.package) || '当前应用'}」`;
    case 'scroll_until_text': {
      const q = clipText(action.query, 28);
      return q ? `翻找「${q}」` : '滚动查找文字';
    }
    case 'pinch_zoom':
      return action.scale >= 1 ? '双指放大画面' : '双指缩小画面';
    case 'drag_slider':
      return '拖动滑块';
    case 'multi_gesture':
      return `${Array.isArray(action.strokes) ? action.strokes.length : '多'}指并发操作`;
    case 'two_finger_swipe': {
      const dirs: Record<string, string> = {
        down: '双指向下滑动',
        up: '双指向上滑动',
        left: '双指向左滑动',
        right: '双指向右滑动',
      };
      return dirs[action.direction] || '双指平行滑动';
    }
    case 'rotate_gesture':
      return action.angle >= 0
        ? `双指顺时针旋转 ${Math.round(action.angle)}°`
        : `双指逆时针旋转 ${Math.round(Math.abs(action.angle))}°`;
    case 'multi_tap':
      return `连续点击 ${action.count ?? 3} 次`;
    case 'fling': {
      const dirs: Record<string, string> = {
        down: '快速向下甩动',
        up: '快速向上甩动',
        left: '快速向左甩动',
        right: '快速向右甩动',
      };
      return dirs[action.direction] || '快速甩动页面';
    }
    case 'edge_swipe': {
      const edges: Record<string, string> = {
        left: '从左边缘向内滑',
        right: '从右边缘向内滑',
        top: '从顶部边缘下滑',
        bottom: '从底部边缘上滑',
      };
      return edges[action.edge] || '屏幕边缘手势';
    }
    case 'clipboard_set':
      return '写入剪贴板文字';
    case 'clipboard_get':
      return '读取手机剪贴板';
    case 'text_select': {
      const ops: Record<string, string> = {
        select_all: '全选文字',
        copy: '复制文字',
        cut: '剪切文字',
        paste: '粘贴文字',
        undo: '撤销输入',
        redo: '重做输入',
      };
      return ops[action.op] || '文本快捷编辑';
    }
    case 'system_action': {
      const sys: Record<string, string> = {
        notifications: '下拉系统通知栏',
        quick_settings: '展开快捷开关面板',
        dismiss_notifications: '收起通知栏',
        split_screen: '切换分屏模式',
        lock_screen: '锁定屏幕',
        take_screenshot: '触发系统截屏',
        power_dialog: '打开电源菜单',
        app_switch: '秒切上一个应用',
      };
      return sys[action.name] || '执行系统全局操作';
    }
    case 'set_orientation': {
      const orients: Record<string, string> = {
        portrait: '切换竖屏',
        landscape: '切换横屏',
        portrait_reverse: '切换倒置竖屏',
        landscape_reverse: '切换反向横屏',
        auto: '恢复自动旋转',
      };
      return orients[action.orientation] || '调整屏幕方向';
    }
    case 'action_sequence':
      return `连续动作序列（${Array.isArray(action.steps) ? action.steps.length : 0} 步）`;
    case 'zoom_region':
      return '高清放大局部';
    case 'send_chat': {
      const text = clipText(action.expectedText || action.text, 48);
      return text ? `发送聊天消息：「${text}」` : '发送聊天消息';
    }
    case 'swipe':
    case 'scroll': {
      const dirs: Record<string, string> = {
        down: '向下滚动页面',
        up: '向上滚动页面',
        left: '向左翻页',
        right: '向右翻页',
      };
      return (action.kind === 'scroll' && dirs[action.direction]) || '滑动浏览页面';
    }
    case 'key': {
      const keys: Record<string, string> = {
        back: '返回上一页',
        home: '回到桌面',
        enter: '确认回车',
        recent: '查看最近任务',
      };
      return keys[action.key] ?? `按键（${action.key ?? '未知'}）`;
    }
    case 'inspect':
      return '仔细查看画面文字';
    case 'wait':
      return '稍等片刻';
    case 'speak':
      return '说出一段语音';
    case 'asset_synthesize': {
      const text = clipText(action.text || action.title, 36);
      return text ? `合成角色语音：「${text}」` : '合成角色语音';
    }
    case 'asset_sing': {
      const title = clipText(action.title, 36);
      return title ? `唱一首歌：「${title}」` : '生成一首歌曲';
    }
    case 'voice_message':
      return '按住发送聊天语音条';
    case 'listen':
      return '聆听当前声音';
    case 'open_url': {
      const url = clipText(action.url, 42);
      return url ? `打开链接「${url}」` : '打开网页链接';
    }
    default:
      return typeof action.kind === 'string' ? `执行动作（${action.kind}）` : '执行操作';
  }
};

const TIMELINE_NOISE_KINDS = new Set([
  'execution-trace-stage',
  'screen-observation-timing',
  'command-acknowledged',
  'coordinate-action-selected',
  'target-position-selected',
  'execution-observed',
  'experience-trial',
  'notebook-sync',
  'observation-discarded',
  'action-verification-deferred',
  'transient-observation-change-ignored',
  'model-response-format',
  'send-needs-proof',
  'input-needs-focus',
  'action-position-missing',
]);

const INTERNAL_AUTO_RECOVERY_REASON_PATTERNS: RegExp[] = [
  /^尚未取得可用的新画面，稍后重新查看/,
  /^(?:连续\d+次)?决策格式无效[：:]/,
  /^聊天发送命令缺控件级证据/,
  /^文字未派发[：:]输入框焦点或编辑条件尚未确认/,
  /^未自动定位到发送按钮，本次未派发$/,
  /^本次发送未派发$/,
  /^设备状态变化，重新观察$/,
  /^还没有选定点击位置，重新看一下$/,
  /^重新看看目标的位置$/,
  /^刚收到尚未查看的消息提醒，下一轮决定如何处理$/,
];

/** 过滤预期内自动重试/内部调度提示，避免打扰界面；保留真实想法与需人工关注的状态。 */
export const visibleRuntimeReason = (reason: unknown): string => {
  if (typeof reason !== 'string') return '';
  const trimmed = reason.trim();
  if (!trimmed) return '';
  if (INTERNAL_AUTO_RECOVERY_REASON_PATTERNS.some((pattern) => pattern.test(trimmed))) return '';
  return trimmed;
};

export const isTimelineNoise = (event: { kind?: string }): boolean =>
  typeof event?.kind === 'string' && TIMELINE_NOISE_KINDS.has(event.kind);

export type KeyTimelineCategory = 'social' | 'activity' | 'reflection' | 'status';

const KEY_ACTION_KINDS = new Set([
  'launch',
  'send_chat',
  'open_url',
  'speak',
  'listen',
  'asset_synthesize',
  'asset_sing',
  'voice_message',
]);

const KEY_EVENT_KINDS = new Set([
  'activity-digest',
  'diary-entry',
  'social-send-accepted',
  'media-sampled',
  'goal-created',
  'life-plan-updated',
  'goal-budget-paused',
  'lived-day-consolidated',
  'experience-reviewed',
  'self-evolution-updated',
  'rest',
  'manual-wake',
  'runtime-control',
  'runtime-error',
  'action-error',
]);

/** 判断是否为值得向用户展示的关键生活事件（过滤单步决策、点击、滑动、观察与底层回执） */
export const isKeyTimelineEvent = (event: { kind?: string; data?: any }): boolean => {
  const kind = event?.kind;
  if (typeof kind !== 'string' || !kind) return false;
  if (kind === 'action-start') {
    return KEY_ACTION_KINDS.has(event.data?.action?.kind);
  }
  if (kind === 'media-sampled' && event.data?.trigger === 'preroll') {
    return false;
  }
  return KEY_EVENT_KINDS.has(kind);
};

export const timelineCategory = (event: { kind?: string; data?: any }): KeyTimelineCategory => {
  const kind = event?.kind ?? '';
  if (
    kind === 'social-send-accepted' ||
    (kind === 'action-start' &&
      ['send_chat', 'speak', 'listen'].includes(event.data?.action?.kind))
  )
    return 'social';
  if (
    kind === 'diary-entry' ||
    kind === 'goal-created' ||
    kind === 'life-plan-updated' ||
    kind === 'goal-budget-paused' ||
    kind === 'lived-day-consolidated' ||
    kind === 'experience-reviewed' ||
    kind === 'self-evolution-updated'
  )
    return 'reflection';
  if (
    kind === 'rest' ||
    kind === 'manual-wake' ||
    kind === 'runtime-control' ||
    kind === 'runtime-error' ||
    kind === 'action-error'
  )
    return 'status';
  return 'activity';
};

const mergeSignature = (event: {
  kind?: string;
  package?: string;
  data?: any;
  _notDispatched?: boolean;
}): string => {
  const kind = event.kind ?? '';
  if (kind === 'action-start' && event.data?.action?.kind === 'launch') {
    return `launch:${event.data.action.package ?? event.package ?? ''}`;
  }
  if (kind === 'action-start' && event.data?.action?.kind === 'send_chat' && event._notDispatched) {
    return `send-not-dispatched:${event.package ?? ''}:${clipText(event.data.action.expectedText || event.data.action.text, 40)}`;
  }
  if (kind === 'media-sampled') {
    return `media:${event.data?.package ?? event.package ?? ''}`;
  }
  if (kind === 'runtime-error' || kind === 'action-error') {
    return `err:${kind}:${clipText(event.data?.error || event.data?.reason, 40)}`;
  }
  if (kind === 'runtime-control') {
    return `mode:${event.data?.mode ?? ''}`;
  }
  return '';
};

/** 仅保留关键生活节点，并对相邻重复同类动态自动合并计数 */
export function filterKeyTimelineEvents<
  T extends { id?: number; kind?: string; package?: string; data?: any; at?: string },
>(events: T[]): Array<T & { _repeatCount?: number; _notDispatched?: boolean }> {
  const notDispatchedIds = new Set<number>();
  for (const item of events) {
    const refId = typeof item.data?.event === 'number' ? item.data.event : undefined;
    if (refId === undefined) continue;
    if (
      item.kind === 'command-not-dispatched' ||
      (item.kind === 'action-result' &&
        (item.data?.commandStage === 'NOT_DISPATCHED' ||
          item.data?.stage === 'NOT_DISPATCHED' ||
          item.data?.dispatched === false ||
          item.data?.result?.execution?.phase === 'not-dispatched'))
    ) {
      notDispatchedIds.add(refId);
    }
  }
  const result: Array<T & { _repeatCount?: number; _notDispatched?: boolean }> = [];
  for (const item of events) {
    if (!isKeyTimelineEvent(item)) continue;
    const enriched: T & { _repeatCount?: number; _notDispatched?: boolean } =
      item.kind === 'action-start' && typeof item.id === 'number' && notDispatchedIds.has(item.id)
        ? { ...item, _notDispatched: true }
        : { ...item };
    const sig = mergeSignature(enriched);
    const prev = result[result.length - 1];
    if (sig && prev && mergeSignature(prev) === sig) {
      prev._repeatCount = (prev._repeatCount ?? 1) + 1;
      continue;
    }
    result.push(enriched);
  }
  return result;
}

const EVENT_TITLES: Record<string, string> = {
  'activity-digest': '持续活动',
  decision: '做了一个决定',
  'action-start': '执行动作',
  'action-result': '动作回执',
  'action-error': '行动遇到问题',
  'action-verification-deferred': '动作后画面变化',
  'action-interrupted': '行动已中断',
  'goal-created': '定下新目标',
  'life-plan-updated': '更新了生活计划',
  'goal-budget-paused': '暂时搁下目标',
  'runtime-control': '切换运行状态',
  'manual-wake': '醒来继续生活',
  rest: '休息一会儿',
  'diary-entry': '写下日记',
  'experience-reviewed': '回顾最近经历',
  'lived-day-consolidated': '整理往日回忆',
  'self-evolution-updated': '养成了新的小习惯',
  'media-sampled': '观看动态画面',
  'social-send-accepted': '发出聊天消息',
  'observation-discarded': '画面变化，重看一帧',
  'runtime-error': '运行遇到异常',
  'screen-observation-timing': '观察屏幕（调试）',
  'execution-trace-stage': '内部执行追踪（调试）',
  'command-acknowledged': '设备收到命令（调试）',
  'coordinate-action-selected': '选定点击位置（调试）',
  'target-position-selected': '选定目标位置（调试）',
  'execution-observed': '动作后重新观察（调试）',
  'experience-trial': '记录操作经验（调试）',
};

export const humanEventTitle = (event: {
  kind?: string;
  package?: string;
  data?: any;
  _notDispatched?: boolean;
}): string => {
  const kind = event?.kind ?? '';
  if (kind === 'activity-digest') {
    const app = humanAppName(event.package || event.data?.package);
    const steps = typeof event.data?.steps === 'number' && event.data.steps > 1 ? `（${event.data.steps} 步）` : '';
    return app ? `在 ${app} 持续活动${steps}` : `持续活动${steps}`;
  }
  if (kind === 'action-start' && event.data?.action) {
    if (event._notDispatched && event.data.action.kind === 'send_chat') {
      const text = clipText(event.data.action.expectedText || event.data.action.text, 40);
      return text ? `尝试发送未派发：「${text}」` : '尝试发送消息（未派发）';
    }
    return humanActionText(event.data.action);
  }
  if (kind === 'runtime-control' && event.data?.mode) return `状态切换：${humanMode(event.data.mode)}`;
  return EVENT_TITLES[kind] ?? (kind || '事件记录');
};

export const humanEventSummary = (event: {
  kind?: string;
  data?: any;
  package?: string;
  _notDispatched?: boolean;
}): string => {
  const kind = event?.kind ?? '';
  const data = event?.data && typeof event.data === 'object' ? event.data : {};
  switch (kind) {
    case 'activity-digest': {
      const start =
        typeof data.startedAt === 'string' && !Number.isNaN(Date.parse(data.startedAt))
          ? new Date(data.startedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
          : '';
      const end =
        typeof data.endedAt === 'string' && !Number.isNaN(Date.parse(data.endedAt))
          ? new Date(data.endedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
          : '';
      const range = start && end && start !== end ? `${start}–${end} · ` : '';
      const text = clipText(data.reason || data.evaluation, 160) || '持续浏览与操作中。';
      return `${range}${text}`;
    }
    case 'decision': {
      const parts = [clipText(data.reason, 160), clipText(data.evaluation, 140)].filter(Boolean);
      return parts.length === 2 && parts[0] !== parts[1]
        ? `${parts[0]}（当时看到：${parts[1]}）`
        : parts[0] || '完成了一次思考与决定。';
    }
    case 'action-start': {
      const action = data.action;
      if (event._notDispatched && action?.kind === 'send_chat') {
        return '当时未定位到发送按钮，这条消息没有实际发出。';
      }
      if (action?.kind === 'tap' && action.target?.description) {
        return `准备点击页面上的「${clipText(action.target.description, 40)}」。`;
      }
      return `开始${humanActionText(action)}。`;
    }
    case 'action-result': {
      const actionText = humanActionText(data.action);
      if (data.action?.kind === 'inspect') {
        const found = typeof data.result?.found === 'number' ? `识别到 ${data.result.found} 处文字` : '已完成文字识别';
        return `${actionText}，${found}。`;
      }
      if (data.result?.status === 'input-acknowledged') {
        return `${actionText}，系统已确认收到输入。`;
      }
      return `${actionText}已收到设备回执。`;
    }
    case 'action-error': {
      const actionText = humanActionText(data.action);
      const err = clipText(data.error, 120);
      return `${actionText}未完成${err ? `：${err}` : '。'}`;
    }
    case 'action-verification-deferred': {
      const actionText = humanActionText(data.action);
      return `「${actionText}」已发出，画面随即变了，下一轮再看结果。`;
    }
    case 'action-interrupted':
      return `动作被中断${data.error ? `：${clipText(data.error, 100)}` : '。'}`;
    case 'goal-created':
      return `「${clipText(data.title, 60) || '新目标'}」${data.reason ? ` — ${clipText(data.reason, 120)}` : ''}`;
    case 'life-plan-updated':
      return clipText(data.plan?.title || data.title || data.reason, 140) || '调整了接下来的生活计划。';
    case 'runtime-control':
      return `切换为「${humanMode(data.mode)}」。`;
    case 'rest': {
      const reason = clipText(data.reason, 120) || '稍微休息一下';
      return data.wakeAt ? `${reason}，预计 ${humanDateTime(data.wakeAt)} 醒来。` : reason;
    }
    case 'manual-wake':
      return clipText(data.reason, 120) || '被主人唤醒，准备继续生活。';
    case 'diary-entry':
      return clipText(data.content || data.summary || data.reason, 160) || '记下了一篇随笔。';
    case 'lived-day-consolidated':
      return `整理了 ${data.day || '之前'} 的 ${data.sourceCount ?? '?'} 条生活片段。`;
    case 'media-sampled': {
      const secs = typeof data.observedSeconds === 'number' ? `${Math.round(data.observedSeconds)} 秒` : '一会儿';
      const app = humanAppName(data.package || event.package) || '应用';
      const title = clipText(data.title || data.summary, 60);
      return title ? `在 ${app} 看了 ${secs}：${title}` : `在 ${app} 看了 ${secs}动态内容。`;
    }
    case 'social-send-accepted': {
      const text = clipText(data.text || data.message || data.expectedText, 100);
      const app = humanAppName(data.package || event.package);
      return text
        ? `${app ? `在 ${app} ` : ''}发出消息：「${text}」`
        : `${app ? `在 ${app} ` : ''}发出了一条聊天消息。`;
    }
    case 'observation-discarded':
      return '截图时画面正在变化，稍后重截。';
    case 'runtime-error':
      return clipText(data.reason || data.error, 140) || '运行中遇到临时错误，稍后自动重试。';
    case 'screen-observation-timing': {
      const ms = typeof data.observation?.totalMs === 'number' ? `${Math.round(data.observation.totalMs)} ms` : '';
      return `完成一次屏幕观察${ms ? `（耗时 ${ms}）` : ''}。`;
    }
    case 'execution-trace-stage':
      return `阶段：${data.stage || '未知'}${data.method ? ` · ${data.method}` : ''}${data.status ? ` · ${data.status}` : ''}${typeof data.elapsedMs === 'number' ? `（${Math.round(data.elapsedMs)} ms）` : ''}`;
    case 'curiosity-seed-created':
      return `种下好奇心种子「${clipText(data.topic, 50)}」：${clipText(data.sparkReason, 100)}`;
    case 'curiosity-seed-updated':
      return `推进好奇心课题「${clipText(data.topic, 50)}」（${data.status || '更新'}，累计 ${data.angleCount ?? 0} 个探索视角）。`;
    case 'owner-note-dropped':
      return `主人丢来小纸条：「${clipText(data.content, 100)}」`;
    case 'owner-note-replied':
      return `回应了主人的小纸条：「${clipText(data.reply, 100)}」`;
    case 'scrapbook-entry-saved':
      return `记下一页图文手账「${clipText(data.title, 60)}」。`;
    case 'prediction-surprise-observed':
      return `遇到意料之外的情况：原以为「${clipText(data.expectation, 50)}」，实际「${clipText(data.actualOutcome, 60)}」。`;
    case 'living-skill-created':
    case 'living-skill-evolved':
      return `沉淀/升级了活体技能「${clipText(data.name, 50)}」${data.version ? ` (v${data.version})` : ''}。`;
    case 'bitemporal-fact-recorded':
      return `更新双时间线事实：${clipText(data.subject, 24)} · ${clipText(data.predicate, 24)} → ${clipText(data.object, 50)}`;
    case 'core-memory-updated':
      return `自主整理了核心记忆槽位「${data.slot || 'core'}」。`;
    case 'dream-cycle-completed':
      return `完成一次离线做梦复盘，提炼 ${data.lessonsCount ?? 0} 条教训；晨间念头：「${clipText(data.morningSpark, 60)}」`;
    case 'personal-eval-completed':
      return `完成个人记忆基准自测（${data.modelTag || '当前模型'}）：${data.passedQuestions ?? 0}/${data.totalQuestions ?? 0} 通过（${data.scorePct ?? 0}%）。`;
    case 'desktop-companion-chat':
      return `桌面实时对话：「${clipText(data.reply, 90)}」`;
    case 'desktop-copresence-glance':
      return `双屏共处瞄了眼桌面：「${clipText(data.comment, 90)}」`;
    case 'world-feed-refreshed':
      return `${clipText(data.name, 30)}：${clipText(data.summary, 100)}`;
    default:
      return clipText(data.reason || data.message || data.title || data.error, 140) || '记录了一条生活动态。';
  }
};

export const humanMemoryType = (type: unknown): string =>
  ({
    episodic: '经历记忆',
    semantic: '事实认知',
    interest: '兴趣偏好',
    goal: '目标想法',
    procedural: '操作经验',
  })[String(type ?? '')] ?? (typeof type === 'string' && type ? type : '记忆');

export const humanGoalStatus = (status: unknown): string =>
  ({
    active: '进行中',
    paused: '已暂停',
    completed: '已完成',
    abandoned: '已放弃',
    failed: '未完成',
    waiting: '等待中',
  })[String(status ?? '')] ?? (typeof status === 'string' && status ? status : '未知');

export const humanApprovalRisk = (risk: unknown): string =>
  ({
    low: '低风险',
    medium: '中等风险',
    high: '高风险',
    critical: '敏感操作',
  })[String(risk ?? '')] ?? (typeof risk === 'string' && risk ? risk : '需确认');

export const humanApprovalStatus = (status: unknown): string =>
  ({
    pending: '待你确认',
    approved: '已批准',
    rejected: '已拒绝',
    expired: '已过期',
  })[String(status ?? '')] ?? (typeof status === 'string' && status ? status : '未知');

export interface TimelineEpisode {
  id: string;
  package: string;
  appLabel: string;
  startedAt: string;
  endedAt: string;
  stepCount: number;
  headline: string;
  summary: string;
  items: any[];
}

/** 将同一天、同一应用、相邻 25 分钟内的连续动态自动聚合为“剧集切片”。 */
export const groupTimelineEpisodes = (items: any[]): TimelineEpisode[] => {
  const episodes: TimelineEpisode[] = [];
  for (const item of items) {
    const pkg = item?.package || item?.data?.package || '';
    const atMs = Date.parse(item?.at ?? '');
    const prev = episodes.at(-1);
    const prevStartMs = prev ? Date.parse(prev.startedAt) : NaN;
    const sameEpisode =
      prev &&
      prev.package === pkg &&
      Number.isFinite(atMs) &&
      Number.isFinite(prevStartMs) &&
      Math.abs(prevStartMs - atMs) <= 25 * 60_000;
    const steps = typeof item?._repeatCount === 'number' && item._repeatCount > 1 ? item._repeatCount : 1;
    if (sameEpisode && prev) {
      prev.items.push(item);
      prev.stepCount += steps;
      if (atMs < Date.parse(prev.startedAt)) prev.startedAt = item.at;
      if (atMs > Date.parse(prev.endedAt)) prev.endedAt = item.at;
    } else {
      const appLabel = humanAppName(pkg) || '手机动态';
      episodes.push({
        id: String(item?.id ?? `${pkg}-${episodes.length}`),
        package: pkg,
        appLabel,
        startedAt: item?.at ?? '',
        endedAt: item?.at ?? '',
        stepCount: steps,
        headline: humanEventTitle(item),
        summary: humanEventSummary(item),
        items: [item],
      });
    }
  }
  for (const ep of episodes) {
    if (ep.items.length > 1) {
      const goalItem = ep.items.find((x) => x.kind === 'goal-created' && x.data?.title);
      const bestSummary = ep.items
        .map((x) => humanEventSummary(x))
        .find((s) => s && s.length >= 12 && !s.startsWith('开始')) ?? ep.summary;
      ep.headline = goalItem
        ? `${ep.appLabel} · ${clipText(goalItem.data.title, 34)}`
        : `${ep.appLabel} 生活切片（${ep.stepCount} 步）`;
      ep.summary = bestSummary;
    }
  }
  return episodes;
};

export const computeAppComposition = (items: any[]): Array<{ label: string; count: number; pct: number }> => {
  const counts = new Map<string, number>();
  let total = 0;
  for (const item of items) {
    const pkg = item?.package || item?.data?.package;
    if (!pkg) continue;
    const label = humanAppName(pkg);
    const weight = typeof item?._repeatCount === 'number' && item._repeatCount > 1 ? item._repeatCount : 1;
    counts.set(label, (counts.get(label) ?? 0) + weight);
    total += weight;
  }
  if (!total) return [];
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, count]) => ({ label, count, pct: Math.round((count / total) * 100) }));
};
