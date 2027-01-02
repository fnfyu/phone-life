import { randomUUID } from 'node:crypto';
import {
  FIXED_KEYS,
  VOICE_BRIDGE_PACKAGE,
  isAppAllowed,
  type Action,
  type Approval,
  type Config,
  type Observation,
  type UiNode,
} from './types.js';
import type { Store } from './store.js';
import { parseSemanticTarget } from './screen-target.js';
import type { TargetResolution } from './screen-types.js';

const money =
  /支付|付款|转账|购买|下单|充值|订阅|红包|收款|金额|pay(?:ment)?|purchase|buy|checkout|transfer|recharge|amount/i;
const credential =
  /密码|验证码|恢复密钥|安全码|卡号|银行卡|credit.?card|debit.?card|card.?number|security.?code|verification.?code|\botp\b|password|credential|secret|\bpin\b|\bcvv\b|\bcvc\b/i;
const install = /安装|更新|install|update/i;
const destructive =
  /删除|卸载|清空|清除|移除|垃圾桶|注销|恢复出厂|delete|trash|remove|uninstall|factory.?reset|erase/i;
const send =
  /发送|纸飞机|paper.?plane|\bsend\b|sendButton|send_(?:button|msg|message)|btn_send|send_btn/i;
const privateEntry = (value: string) =>
  credential.test(value) ||
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(value) ||
  /(?:^|\D)\+?\d(?:[\d ().-]{6,}\d)/.test(value);
export const isSystemPackage = (pkg: string) =>
  /^(?:com\.(?:android|google\.android)|com\.(?:miui|xiaomi|coloros|oplus|oppo|vivo|huawei|hihonor|samsung\.android))\.(?:settings|permissioncontroller|systemui)$/i.test(
    pkg,
  );
export const isInstallerPackage = (pkg: string) =>
  /^(?:com\.(?:android|google\.android)|com\.(?:miui|xiaomi|coloros|oplus|oppo|vivo|huawei|hihonor|samsung\.android))\.(?:packageinstaller|permissioncontroller)$/i.test(
    pkg,
  );
const systemPackage = isSystemPackage;
const installerPackage = isInstallerPackage;
const sensitivePattern =
  /bank|wallet|payment|alipay|password|authenticator|keepass|bitwarden|1password/i;
const isForbiddenForceStopPackage = (pkg: string) =>
  !pkg ||
  /^(?:com\.android\.systemui|android|com\.dsh\.phonelife\.voice|com\.mobilerun\.portal)$/.test(
    pkg,
  ) ||
  /launcher|home/i.test(pkg);

const KEEP_ALIVE_ON_SWITCH_PACKAGES = new Set([
  'com.tencent.mm',
  'com.tencent.mobileqq',
  'com.tencent.tim',
  'org.telegram.messenger',
  'com.discord',
  'com.github.metacubex.clash.meta',
  'com.github.kr328.clash',
  'com.v2ray.ang',
  'moe.nb4a',
  'io.nekohasekai.sfa',
  'com.wireguard.android',
  'com.tailscale.ipn',
]);

const isKeepAliveOnSwitchPackage = (pkg: string) =>
  KEEP_ALIVE_ON_SWITCH_PACKAGES.has(pkg) ||
  /(?:^|\.)(?:clash|v2ray|singbox|sing_box|nekobox|shadowsocks|wireguard|tailscale|vpn)(?:\.|$)/i.test(
    pkg,
  );

function resolveLaunchClosePackage(
  action: Extract<Action, { kind: 'launch' }>,
  o: Observation,
): Extract<Action, { kind: 'launch' }> {
  if (action.closePrevious !== true) {
    return { kind: 'launch', package: action.package };
  }
  const prevPkg = (o.package || '').trim();
  if (
    prevPkg &&
    prevPkg !== action.package &&
    !isForbiddenForceStopPackage(prevPkg) &&
    !isKeepAliveOnSwitchPackage(prevPkg)
  ) {
    return { kind: 'launch', package: action.package, closePrevious: true, closePackage: prevPkg };
  }
  return { kind: 'launch', package: action.package };
}
const label = (n: UiNode) => n.text + ' ' + n.description + ' ' + n.resourceId;
const area = (n: UiNode) =>
  Math.max(0, n.bounds[2] - n.bounds[0]) * Math.max(0, n.bounds[3] - n.bounds[1]);
const validBounds = (b?: number[]): b is [number, number, number, number] =>
  Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[2] > b[0] && b[3] > b[1];
const nodeCenter = (n: UiNode, round: (v: number) => number) =>
  validBounds(n.bounds)
    ? { x: round((n.bounds[0] + n.bounds[2]) / 2), y: round((n.bounds[1] + n.bounds[3]) / 2) }
    : undefined;
export interface Verdict {
  allowed: boolean;
  reason: string;
  approval?: Approval;
  action?: Action;
  requiresConfirmation?: boolean;
}
export class Safety {
  constructor(private store: Store) {}
  private explicitPackage(pkg: string, c: Config) {
    return (
      (c.allowSystemSettings && systemPackage(pkg)) ||
      (c.allowAppInstalls && installerPackage(pkg)) ||
      (c.allowPurchases && pkg === 'com.eg.android.AlipayGphone')
    );
  }
  isSensitive(pkg: string, c: Config) {
    if (this.explicitPackage(pkg, c)) return false;
    return (
      c.sensitiveApps.includes(pkg) ||
      sensitivePattern.test(pkg) ||
      systemPackage(pkg) ||
      installerPackage(pkg)
    );
  }
  isCredentialField(n: UiNode) {
    return n.password || credential.test(label(n));
  }
  isCredentialControl(n: UiNode) {
    return this.isCredentialField(n);
  }
  hasCredentialInput(o: Observation) {
    return o.ui.some((n) => n.password || (n.editable && credential.test(label(n))));
  }
  canObserve(pkg: string, c: Config) {
    if (c.freeRoam) return true;
    if (c.denyApps.includes(pkg)) return false;
    const inScope = isAppAllowed(pkg, c);
    const paymentException = pkg === 'com.eg.android.AlipayGphone';
    return (
      (inScope ||
        (!paymentException && this.explicitPackage(pkg, c)) ||
        (pkg === VOICE_BRIDGE_PACKAGE && c.allowVoice)) &&
      !this.isSensitive(pkg, c)
    );
  }
  observedSensitivePackages(c: Config) {
    if (c.freeRoam) return [];
    return [
      ...new Set([
        ...c.denyApps,
        ...c.sensitiveApps.filter((pkg) => !this.explicitPackage(pkg, c)),
      ]),
    ];
  }
  allowedSensitivePackages(c: Config) {
    return [
      ...new Set([
        ...c.sensitiveApps,
        'com.android.settings',
        'com.android.systemui',
        'com.eg.android.AlipayGphone',
        'com.android.packageinstaller',
        'com.google.android.packageinstaller',
        'com.android.permissioncontroller',
        'com.google.android.permissioncontroller',
      ]),
    ].filter(
      (pkg) =>
        this.explicitPackage(pkg, c) &&
        !c.denyApps.includes(pkg) &&
        (pkg !== 'com.eg.android.AlipayGphone' || isAppAllowed(pkg, c)),
    );
  }
  exception(pkg: string, goalId: string | null) {
    return (
      this.store.get<{ package: string; goalId: string; expiresAt: string }[]>('sensitiveGrants') ??
      []
    ).some((g) => g.package === pkg && g.goalId === goalId && Date.parse(g.expiresAt) > Date.now());
  }
  grant(pkg: string, goalId: string) {
    const grants = this.store.get<any[]>('sensitiveGrants') ?? [];
    grants.push({ package: pkg, goalId, expiresAt: new Date(Date.now() + 3600000).toISOString() });
    this.store.set('sensitiveGrants', grants.slice(-50));
  }
  private targetsAt(
    a: Extract<Action, { kind: 'tap' | 'long_press' | 'voice_message' }>,
    o: Observation,
  ): UiNode[] {
    if (a.nodeId) {
      const found = o.ui.find((n) => n.id === a.nodeId);
      return found ? [found] : [];
    }
    return o.ui
      .filter(
        (n) =>
          (n.clickable ||
            n.editable ||
            n.password ||
            n.text.trim() ||
            n.description.trim() ||
            credential.test(n.resourceId) ||
            money.test(n.resourceId) ||
            destructive.test(n.resourceId) ||
            install.test(n.resourceId)) &&
          a.x! >= n.bounds[0] &&
          a.x! <= n.bounds[2] &&
          a.y! >= n.bounds[1] &&
          a.y! <= n.bounds[3],
      )
      .sort((a, b) => area(a) - area(b));
  }
  private target(
    a: Extract<Action, { kind: 'tap' | 'long_press' | 'voice_message' }>,
    o: Observation,
  ) {
    return this.targetsAt(a, o)[0];
  }
  check(
    a: Action,
    o: Observation,
    c: Config,
    goalId: string | null,
    allowApproval = true,
    resolution?: TargetResolution,
  ): Verdict {
    if (!o.connected || o.serial !== c.serial)
      return { allowed: false, reason: '手机连接或序列号不符' };
    if (!c.freeRoam && a.kind === 'tap' && a.target && resolution) {
      const s = o.screen,
        t = resolution.candidate;
      if (
        !c.dataConsent ||
        !s?.current ||
        resolution.status !== 'resolved' ||
        !t ||
        resolution.observationId !== s.observationId ||
        resolution.deviceId !== c.serial ||
        resolution.appId !== o.package ||
        resolution.windowFingerprint !== s.windowFingerprint ||
        t.windowId !== s.windowId ||
        Date.parse(resolution.expiresAt) <= Date.now() ||
        s.protection.secureWindow ||
        JSON.stringify(resolution.intent) !== JSON.stringify(a.target)
      )
        return { allowed: false, reason: '语义目标证据已过期、歧义或不属于当前窗口；未派发' };
      if (t.pointPx.x !== a.x || t.pointPx.y !== a.y)
        return { allowed: false, reason: '实际点击点与已定位目标不符；未派发' };
    }
    // Owner-authorized free-roam: the human takes full responsibility for this
    // dedicated device, so application policy gates (scope, capability switches,
    // sensitive surfaces, credentials, approvals) step aside. Device identity,
    // coordinate conversion and Android's own consent layers still apply.
    if (c.freeRoam) {
      const point = (x?: number, y?: number) =>
        typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y);
      const needsScreen =
        a.kind === 'tap' ||
        a.kind === 'double_tap' ||
        a.kind === 'multi_tap' ||
        a.kind === 'long_press' ||
        a.kind === 'voice_message' ||
        a.kind === 'swipe' ||
        a.kind === 'scroll' ||
        a.kind === 'fling' ||
        a.kind === 'edge_swipe' ||
        a.kind === 'gesture' ||
        a.kind === 'multi_gesture' ||
        a.kind === 'two_finger_swipe' ||
        a.kind === 'rotate_gesture' ||
        a.kind === 'pinch_zoom' ||
        a.kind === 'drag_slider' ||
        a.kind === 'tap_and_type' ||
        a.kind === 'scroll_until_text' ||
        ((a.kind === 'compose_text' ||
          a.kind === 'send_chat' ||
          a.kind === 'clear_text' ||
          a.kind === 'replace_text') &&
          Boolean(a.focus));
      if (
        needsScreen &&
        (!Number.isInteger(o.width) || !Number.isInteger(o.height) || o.width <= 0 || o.height <= 0)
      )
        return { allowed: false, reason: '屏幕尺寸无效' };
      // Free policy still needs mechanical node -> pixel translation whenever coordinates are missing.
      if (
        (a.kind === 'tap' || a.kind === 'long_press' || a.kind === 'voice_message') &&
        !point(a.x, a.y)
      ) {
        const resolvedPoint = resolution?.candidate?.pointPx;
        if (resolvedPoint && point(resolvedPoint.x, resolvedPoint.y))
          a = { ...a, x: resolvedPoint.x, y: resolvedPoint.y };
        else if (a.nodeId) {
          const hit = this.target(a, o);
          const center = hit ? nodeCenter(hit, Math.floor) : undefined;
          if (!center) return { allowed: false, reason: '当前控件没有可用位置，请按截图选择坐标' };
          a = { ...a, x: center.x, y: center.y };
        }
      }
      if (a.kind === 'double_tap' && !point(a.x, a.y) && a.nodeId) {
        const targetNodeId = a.nodeId;
        const hit = o.ui.find((n) => n.id === targetNodeId);
        const center = hit ? nodeCenter(hit, Math.floor) : undefined;
        if (!center) return { allowed: false, reason: '双击目标控件没有可用位置，请按截图提供坐标' };
        a = { ...a, x: center.x, y: center.y };
      }
      if (a.kind === 'multi_tap' && !point(a.x, a.y) && a.nodeId) {
        const targetNodeId = a.nodeId;
        const hit = o.ui.find((n) => n.id === targetNodeId);
        const center = hit ? nodeCenter(hit, Math.floor) : undefined;
        if (!center) return { allowed: false, reason: '连点目标控件没有可用位置，请按截图提供坐标' };
        a = { ...a, x: center.x, y: center.y };
      }
      if ((a.kind === 'pinch_zoom' || a.kind === 'rotate_gesture') && !point(a.x, a.y)) {
        a = { ...a, x: Math.floor(o.width / 2), y: Math.floor(o.height / 2) };
      }
      if (a.kind === 'action_sequence') {
        const checkedSteps: Action[] = [];
        for (const step of a.steps) {
          if (
            step.kind === 'action_sequence' ||
            step.kind === 'run_skill' ||
            step.kind === 'send_chat' ||
            step.kind === 'voice_message' ||
            step.kind === 'asset_share'
          )
            return { allowed: false, reason: '动作序列不允许嵌套序列、技能宏或包含聊天发送/分享动作' };
          const stepCheck = this.check(step, o, c, goalId, false);
          if (!stepCheck.allowed || !stepCheck.action)
            return { allowed: false, reason: `动作序列子步骤未通过检查：${stepCheck.reason}` };
          checkedSteps.push(stepCheck.action);
        }
        return {
          allowed: true,
          reason: '自由生活模式：执行连续动作序列',
          action: { ...a, steps: checkedSteps },
        };
      }
      if (a.kind === 'tap_and_type' && !point(a.x, a.y) && a.nodeId) {
        const targetNodeId = a.nodeId;
        const hit = o.ui.find((n) => n.id === targetNodeId);
        const center = hit ? nodeCenter(hit, Math.floor) : undefined;
        if (!center) return { allowed: false, reason: '目标输入框控件不可用，请按截图提供坐标' };
        a = { ...a, x: center.x, y: center.y };
      }
      if ((a.kind === 'clear_text' || a.kind === 'replace_text') && !a.focus && a.nodeId) {
        const targetNodeId = a.nodeId;
        const hit = o.ui.find((n) => n.id === targetNodeId);
        const center = hit ? nodeCenter(hit, Math.floor) : undefined;
        if (center) a = { ...a, focus: center };
      }
      if (a.kind === 'relaunch') {
        const targetPkg = (a.package || o.package || '').trim();
        if (isForbiddenForceStopPackage(targetPkg))
          return { allowed: false, reason: '不能冷重启系统界面、桌面或伴侣桥接服务' };
        a = { ...a, package: targetPkg };
      }
      if (a.kind === 'close_app') {
        const targetPkg = (a.package || o.package || '').trim();
        if (isForbiddenForceStopPackage(targetPkg))
          return { allowed: false, reason: '不能关闭系统界面、桌面或伴侣桥接服务' };
        a = { ...a, package: targetPkg };
      }
      if (a.kind === 'launch') {
        a = resolveLaunchClosePackage(a, o);
      }
      const bad =
        ((a.kind === 'tap' ||
          a.kind === 'double_tap' ||
          a.kind === 'multi_tap' ||
          a.kind === 'long_press' ||
          a.kind === 'voice_message') &&
          !point(a.x, a.y)) ||
        (a.kind === 'tap_and_type' && !point(a.x, a.y)) ||
        ((a.kind === 'pinch_zoom' || a.kind === 'rotate_gesture') && !point(a.x, a.y)) ||
        (a.kind === 'two_finger_swipe' && (a.x !== undefined || a.y !== undefined) && !point(a.x, a.y)) ||
        (a.kind === 'drag_slider' && !(point(a.fromX, a.fromY) && point(a.toX, a.toY))) ||
        (a.kind === 'swipe' && !(point(a.x1, a.y1) && point(a.x2, a.y2))) ||
        (a.kind === 'gesture' && a.points.some((p) => !point(p.x, p.y))) ||
        (a.kind === 'multi_gesture' &&
          a.strokes.some((st) => st.points.some((p) => !point(p.x, p.y)))) ||
        ((a.kind === 'compose_text' ||
          a.kind === 'send_chat' ||
          a.kind === 'clear_text' ||
          a.kind === 'replace_text') &&
          a.focus &&
          !point(a.focus.x, a.focus.y));
      if (bad) return { allowed: false, reason: '坐标缺失或不是有效数字' };
      const conversions: Array<{
        requested: { x: number; y: number };
        point: { x: number; y: number };
      }> = [];
      const constrain = (x: number, y: number) => {
        const p = {
          x: Math.max(0, Math.min(o.width - 1, Math.floor(x))),
          y: Math.max(0, Math.min(o.height - 1, Math.floor(y))),
        };
        if (p.x !== x || p.y !== y) conversions.push({ requested: { x, y }, point: p });
        return p;
      };
      if (
        a.kind === 'tap' ||
        a.kind === 'double_tap' ||
        a.kind === 'multi_tap' ||
        a.kind === 'long_press' ||
        a.kind === 'voice_message'
      )
        a = { ...a, ...constrain(a.x!, a.y!) };
      else if (a.kind === 'pinch_zoom' || a.kind === 'rotate_gesture' || a.kind === 'tap_and_type')
        a = { ...a, ...constrain(a.x!, a.y!) };
      else if (a.kind === 'two_finger_swipe' && a.x !== undefined && a.y !== undefined)
        a = { ...a, ...constrain(a.x, a.y) };
      else if (a.kind === 'drag_slider') {
        const from = constrain(a.fromX, a.fromY),
          to = constrain(a.toX, a.toY);
        a = { ...a, fromX: from.x, fromY: from.y, toX: to.x, toY: to.y };
      } else if (a.kind === 'swipe') {
        const from = constrain(a.x1, a.y1),
          to = constrain(a.x2, a.y2);
        a = { ...a, x1: from.x, y1: from.y, x2: to.x, y2: to.y };
      } else if (a.kind === 'gesture')
        a = { ...a, points: a.points.map((p) => constrain(p.x, p.y)) };
      else if (a.kind === 'multi_gesture')
        a = {
          ...a,
          strokes: a.strokes.map((st) => ({
            ...st,
            points: st.points.map((p) => constrain(p.x, p.y)),
          })),
        };
      else if (
        (a.kind === 'compose_text' ||
          a.kind === 'send_chat' ||
          a.kind === 'clear_text' ||
          a.kind === 'replace_text') &&
        a.focus
      )
        a = { ...a, focus: constrain(a.focus.x, a.focus.y) };
      if (conversions.length)
        this.store.event(
          'action-coordinate-constrained',
          {
            actionKind: a.kind,
            conversions,
            deviceSize: { width: o.width, height: o.height },
            policy: 'free-mode-nearest-device-point; dispatch-not-verification',
          },
          goalId,
          o.package,
        );
      return { allowed: true, reason: '自由生活模式：主人已全权授权这台设备', action: a };
    }
    if (a.kind === 'restore_accessibility')
      return c.dataConsent && c.dedicatedDeviceConfirmed
        ? { allowed: true, reason: '恢复已授权设备的两项无障碍服务', action: a }
        : { allowed: false, reason: '需要专用设备与数据使用授权' };
    if (a.kind === 'key' && ['home', 'back'].includes(a.key))
      return { allowed: true, reason: '返回或主页', action: a };
    if (a.kind === 'speak')
      return c.allowVoice || (c.allowCharacterVoice && c.dataConsent)
        ? { allowed: true, reason: '已开启语音朗读', action: a }
        : { allowed: false, reason: '请在设置中开启手机语音或云端角色声音' };
    if (a.kind === 'listen')
      return c.allowVoice
        ? { allowed: true, reason: '已开启手机听写', action: a }
        : { allowed: false, reason: '请在设置中开启语音并安装组件' };
    const pkg = a.kind === 'launch' ? a.package : o.package;
    if (c.denyApps.includes(pkg)) return { allowed: false, reason: '此应用在禁止列表中' };
    if (o.sensitive || this.hasCredentialInput(o))
      return { allowed: false, reason: '当前凭证界面请主人处理' };
    if (this.isSensitive(pkg, c))
      return { allowed: false, reason: '该界面能力尚未在原生设置中开启' };
    const outOfScope = !this.canObserve(pkg, c);
    const verdict = this.checkAction(a, o, c, pkg, goalId, allowApproval, resolution);
    if (!verdict.allowed) return verdict;
    if (outOfScope)
      return this.request(
        verdict.action ?? a,
        o,
        goalId,
        '应用不在当前范围',
        '应用准入',
        allowApproval,
        resolution,
      );
    return verdict;
  }
  private checkAction(
    a: Action,
    o: Observation,
    c: Config,
    pkg: string,
    goalId: string | null,
    allowApproval: boolean,
    resolution?: TargetResolution,
  ): Verdict {
    if (a.kind === 'listen_media')
      return c.allowInternalAudio && c.dataConsent
        ? { allowed: true, reason: '已授权单次内部音轨观察', action: a }
        : { allowed: false, reason: '请先开启内部音轨并在手机上授权采集' };
    if (a.kind === 'asset_share') {
      const target = a.target === 'qq' ? 'com.tencent.mobileqq' : 'com.tencent.mm';
      return c.allowMediaSharing &&
        c.allowAutoMessages &&
        c.dataConsent &&
        this.canObserve(target, c)
        ? { allowed: true, reason: '已授权个人素材分享，仍需核对实际收件人和发送结果', action: a }
        : { allowed: false, reason: '请先开启媒体分享与自主消息能力' };
    }
    if (a.kind === 'asset_scan' || a.kind === 'asset_create' || a.kind === 'asset_import')
      return c.everydayActions && c.dataConsent
        ? { allowed: true, reason: '自主收藏或创作自己的素材', action: a }
        : { allowed: false, reason: '日常活动或数据使用未开启' };
    if (a.kind === 'asset_synthesize')
      return (c.allowCharacterVoice || c.allowVoice) && c.dataConsent
        ? {
            allowed: true,
            reason: c.allowCharacterVoice
              ? '合成角色音色语音并缓存，不等于已发送语音条'
              : '离线合成自己的语音文件，非语音气泡',
            action: a,
          }
        : { allowed: false, reason: '角色声音或语音能力未开启' };
    if (a.kind === 'asset_sing')
      return c.allowCharacterVoice && c.dataConsent
        ? { allowed: true, reason: '生成带人声的歌曲并缓存，不等于已发送语音条', action: a }
        : { allowed: false, reason: '云端角色声音或数据使用未开启' };
    if (a.kind === 'recall')
      return { allowed: true, reason: '本地只读翻查历史记忆原文，不触碰手机界面', action: a };
    if (a.kind === 'inspect')
      return c.everydayActions && !o.sensitive && !this.hasCredentialInput(o)
        ? { allowed: true, reason: '凑近看清当前画面的文字位置', action: a }
        : { allowed: false, reason: '当前界面受保护或日常操作未开启，先不凑近识别' };
    if (a.kind === 'watch')
      return c.allowMediaObservation && c.dataConsent
        ? { allowed: true, reason: '已授权有限时序画面观察（无音轨）', action: a }
        : { allowed: false, reason: '请先授权时序媒体观察与截图数据使用' };
    if (a.kind === 'open_url') {
      if (/^market:\/\//i.test(a.url) && !c.allowAppInstalls)
        return { allowed: false, reason: '请在原生设置中开启安装应用' };
      return c.everydayActions
        ? { allowed: true, reason: '打开应用或链接', action: a }
        : this.request(a, o, goalId, '日常自主操作已关闭', '打开链接', allowApproval, resolution);
    }
    if (a.kind === 'launch') {
      const resolved = resolveLaunchClosePackage(a, o);
      return c.everydayActions
        ? { allowed: true, reason: '打开应用或链接', action: resolved }
        : this.request(resolved, o, goalId, '日常自主操作已关闭', '打开应用', allowApproval, resolution);
    }
    const point = (x: number | undefined, y: number | undefined) =>
      Number.isInteger(x) &&
      Number.isInteger(y) &&
      x! >= 0 &&
      y! >= 0 &&
      x! < o.width &&
      y! < o.height;
    if (
      ((a.kind === 'tap' || a.kind === 'long_press' || a.kind === 'voice_message') &&
        !a.nodeId &&
        !point(a.x, a.y)) ||
      (a.kind === 'swipe' && (!point(a.x1, a.y1) || !point(a.x2, a.y2))) ||
      (a.kind === 'gesture' && a.points.some((p) => !point(p.x, p.y))) ||
      (a.kind === 'multi_gesture' && a.strokes.some((st) => st.points.some((p) => !point(p.x, p.y))))
    )
      return { allowed: false, reason: '坐标超出手机屏幕' };
    const messaging = pkg === 'com.tencent.mobileqq' || pkg === 'com.tencent.mm';
    if (a.kind === 'voice_message') {
      let resolvedAction = a;
      if (a.nodeId && !point(a.x, a.y)) {
        const hit = this.target(a, o);
        const center = hit ? nodeCenter(hit, Math.round) : undefined;
        if (!center || !point(center.x, center.y))
          return { allowed: false, reason: '按住说话按钮控件不可用或超出屏幕，请按截图提供坐标' };
        resolvedAction = { ...a, x: center.x, y: center.y };
      }
      if (!messaging || !c.dataConsent)
        return { allowed: false, reason: '只能在已授权的 QQ/微信聊天界面发送语音条' };
      if (!c.allowCharacterVoice && !c.allowMediaSharing && !c.allowVoice)
        return { allowed: false, reason: '请先在设置中开启角色声音或语音能力' };
      return c.allowAutoMessages
        ? {
            allowed: true,
            reason: '按住聊天界面语音按钮并播放个人音频以发送语音条',
            action: resolvedAction,
          }
        : this.request(
            resolvedAction,
            o,
            goalId,
            '自动消息未开启；发语音条需逐次确认',
            '发送语音条',
            allowApproval,
            resolution,
          );
    }
    if (a.kind === 'read_attachment')
      return c.allowAttachmentReading && c.everydayActions && c.dataConsent
        ? { allowed: true, reason: '读取自己收集的原件并记录实际覆盖范围', action: a }
        : { allowed: false, reason: '原件阅读或数据使用未开启' };
    if (a.kind === 'zoom_region')
      return c.dataConsent
        ? { allowed: true, reason: '本机无损裁剪当前画面以看清细节（不触发设备操作）', action: a }
        : { allowed: false, reason: '需要数据使用授权' };
    if (a.kind === 'pinch_zoom') {
      if (!c.everydayActions || !c.allowVisualActions || !o.screenshot)
        return { allowed: false, reason: '双指缩放需要视觉操作授权与当前截图' };
      const cx = point(a.x, a.y) ? a.x! : Math.floor(o.width / 2);
      const cy = point(a.x, a.y) ? a.y! : Math.floor(o.height / 2);
      return { allowed: true, reason: '双指缩放当前画面', action: { ...a, x: cx, y: cy } };
    }
    if (a.kind === 'drag_slider') {
      if (!c.everydayActions || !c.allowVisualActions || !o.screenshot)
        return { allowed: false, reason: '拖拽进度条需要视觉操作授权与当前截图' };
      if (!point(a.fromX, a.fromY) || !point(a.toX, a.toY))
        return { allowed: false, reason: '拖拽起止坐标无效' };
      return { allowed: true, reason: '按住并拖动滑块/进度条', action: a };
    }
    if (a.kind === 'multi_gesture') {
      if (!c.everydayActions || !c.allowVisualActions || !o.screenshot)
        return { allowed: false, reason: '多指并发手势需要视觉操作授权与当前截图' };
      return { allowed: true, reason: '执行多指并发手势', action: a };
    }
    if (a.kind === 'two_finger_swipe') {
      if (!c.everydayActions || !c.allowVisualActions || !o.screenshot)
        return { allowed: false, reason: '双指滑动需要视觉操作授权与当前截图' };
      if ((a.x !== undefined || a.y !== undefined) && !point(a.x, a.y))
        return { allowed: false, reason: '双指滑动中心坐标超出屏幕' };
      return { allowed: true, reason: '执行双指同向滑动', action: a };
    }
    if (a.kind === 'rotate_gesture') {
      if (!c.everydayActions || !c.allowVisualActions || !o.screenshot)
        return { allowed: false, reason: '双指旋转需要视觉操作授权与当前截图' };
      const cx = point(a.x, a.y) ? a.x! : Math.floor(o.width / 2);
      const cy = point(a.x, a.y) ? a.y! : Math.floor(o.height / 2);
      return { allowed: true, reason: '执行双指旋转手势', action: { ...a, x: cx, y: cy } };
    }
    if (a.kind === 'multi_tap') {
      if (!c.everydayActions) return { allowed: false, reason: '日常自主操作已关闭' };
      let resolved = a;
      if (a.nodeId && !point(a.x, a.y)) {
        const hit = o.ui.find((n) => n.id === a.nodeId);
        const center = hit ? nodeCenter(hit, Math.round) : undefined;
        if (!center || !point(center.x, center.y))
          return { allowed: false, reason: '连点目标控件位置无效' };
        resolved = { ...a, x: center.x, y: center.y };
      }
      if (!point(resolved.x, resolved.y))
        return { allowed: false, reason: 'multi_tap 需要有效坐标或 nodeId' };
      return { allowed: true, reason: '连续多次点击当前位置', action: resolved };
    }
    if (a.kind === 'fling') {
      return c.everydayActions
        ? { allowed: true, reason: '快速惯性甩动页面', action: a }
        : { allowed: false, reason: '日常自主操作已关闭' };
    }
    if (a.kind === 'edge_swipe') {
      return c.everydayActions
        ? { allowed: true, reason: '屏幕边缘手势滑动', action: a }
        : { allowed: false, reason: '日常自主操作已关闭' };
    }
    if (a.kind === 'clipboard_set') {
      if (privateEntry(a.text))
        return { allowed: false, reason: '剪贴板内容疑似包含凭据、邮箱或电话号码，未派发' };
      return c.everydayActions && c.dataConsent
        ? { allowed: true, reason: '写入文字到设备剪贴板', action: a }
        : { allowed: false, reason: '日常输入或数据使用未开启' };
    }
    if (a.kind === 'clipboard_get') {
      return c.everydayActions && c.dataConsent
        ? { allowed: true, reason: '读取当前设备剪贴板内容', action: a }
        : { allowed: false, reason: '日常自主操作或数据使用未开启' };
    }
    if (a.kind === 'text_select') {
      return c.everydayActions
        ? { allowed: true, reason: `执行文本编辑快捷操作（${a.op}）`, action: a }
        : { allowed: false, reason: '日常自主操作已关闭' };
    }
    if (a.kind === 'system_action') {
      if (a.name === 'lock_screen' || a.name === 'power_dialog') {
        return c.allowSystemSettings
          ? { allowed: true, reason: `执行系统操作（${a.name}）`, action: a }
          : { allowed: false, reason: '锁屏或电源菜单需要开启系统设置授权' };
      }
      return c.everydayActions
        ? { allowed: true, reason: `执行系统全局操作（${a.name}）`, action: a }
        : { allowed: false, reason: '日常自主操作已关闭' };
    }
    if (a.kind === 'set_orientation') {
      return c.everydayActions
        ? { allowed: true, reason: `切换屏幕方向为 ${a.orientation}`, action: a }
        : { allowed: false, reason: '日常自主操作已关闭' };
    }
    if (a.kind === 'action_sequence') {
      if (!c.everydayActions) return { allowed: false, reason: '日常自主操作已关闭' };
      const checkedSteps: Action[] = [];
      for (const step of a.steps) {
        if (
          step.kind === 'action_sequence' ||
          step.kind === 'run_skill' ||
          step.kind === 'send_chat' ||
          step.kind === 'voice_message' ||
          step.kind === 'asset_share'
        )
          return { allowed: false, reason: '动作序列不允许嵌套序列、技能宏或包含聊天发送/分享动作' };
        const stepCheck = this.check(step, o, c, goalId, false);
        if (!stepCheck.allowed || !stepCheck.action)
          return { allowed: false, reason: `动作序列子步骤未通过安全检查：${stepCheck.reason}` };
        checkedSteps.push(stepCheck.action);
      }
      return {
        allowed: true,
        reason: `连续执行 ${checkedSteps.length} 步动作序列`,
        action: { ...a, steps: checkedSteps },
      };
    }
    if (a.kind === 'scroll_until_text') {
      if (!c.everydayActions) return { allowed: false, reason: '日常自主操作已关闭' };
      return { allowed: true, reason: '滚动查找目标文字', action: a };
    }
    if (a.kind === 'run_skill') {
      return c.everydayActions
        ? { allowed: true, reason: '执行已积累的技能宏', action: a }
        : { allowed: false, reason: '日常自主操作已关闭' };
    }
    if (a.kind === 'wait') {
      return { allowed: true, reason: '短暂等待当前页面加载或动画结束', action: a };
    }
    if (a.kind === 'hide_keyboard') {
      return c.everydayActions
        ? { allowed: true, reason: '收起当前软键盘', action: a }
        : { allowed: false, reason: '日常自主操作已关闭' };
    }
    if (a.kind === 'scroll') {
      return c.everydayActions
        ? { allowed: true, reason: '安全区域语义滚屏', action: a }
        : { allowed: false, reason: '日常自主操作已关闭' };
    }
    if (a.kind === 'double_tap') {
      if (!c.everydayActions) return { allowed: false, reason: '日常自主操作已关闭' };
      let resolved = a;
      if (a.nodeId && !point(a.x, a.y)) {
        const hit = o.ui.find((n) => n.id === a.nodeId);
        const center = hit ? nodeCenter(hit, Math.round) : undefined;
        if (!center || !point(center.x, center.y))
          return { allowed: false, reason: '双击目标控件位置无效' };
        resolved = { ...a, x: center.x, y: center.y };
      }
      if (!point(resolved.x, resolved.y))
        return { allowed: false, reason: 'double_tap 需要有效坐标或 nodeId' };
      return { allowed: true, reason: '双击当前画面位置', action: resolved };
    }
    if (a.kind === 'clear_text' || a.kind === 'replace_text') {
      if (a.kind === 'replace_text' && privateEntry(a.text))
        return { allowed: false, reason: '输入疑似包含凭据、邮箱或电话号码，未派发' };
      if (!c.everydayActions || !c.dataConsent)
        return { allowed: false, reason: '日常输入或数据使用未开启' };
      let resolved = a;
      if (a.nodeId && !a.focus) {
        const hit = o.ui.find((n) => n.id === a.nodeId);
        if (!hit?.editable) return { allowed: false, reason: '目标不是普通编辑框' };
        if (this.isCredentialField(hit)) return { allowed: false, reason: '密码或验证码请主人输入' };
        const center = nodeCenter(hit, Math.round);
        if (center && point(center.x, center.y)) resolved = { ...a, focus: center };
      }
      return {
        allowed: true,
        reason: a.kind === 'clear_text' ? '清空当前输入框内容' : '清空并替换为新文字',
        action: resolved,
      };
    }
    if (a.kind === 'relaunch') {
      const targetPkg = (a.package || o.package || '').trim();
      if (isForbiddenForceStopPackage(targetPkg))
        return { allowed: false, reason: '不能冷重启系统界面、桌面或伴侣桥接服务' };
      if (c.denyApps.includes(targetPkg)) return { allowed: false, reason: '此应用在禁止列表中' };
      return c.everydayActions
        ? { allowed: true, reason: '冷重启当前卡死应用并重新打开', action: { ...a, package: targetPkg } }
        : { allowed: false, reason: '日常自主操作已关闭' };
    }
    if (a.kind === 'close_app') {
      const targetPkg = (a.package || o.package || '').trim();
      if (isForbiddenForceStopPackage(targetPkg))
        return { allowed: false, reason: '不能关闭系统界面、桌面或伴侣桥接服务' };
      if (c.denyApps.includes(targetPkg)) return { allowed: false, reason: '此应用在禁止列表中' };
      return c.everydayActions
        ? { allowed: true, reason: '关闭应用释放后台', action: { ...a, package: targetPkg } }
        : { allowed: false, reason: '日常自主操作已关闭' };
    }
    if (a.kind === 'tap_and_type') {
      if (privateEntry(a.text))
        return { allowed: false, reason: '输入疑似包含凭据、邮箱或电话号码，未派发' };
      if (!c.everydayActions || !c.dataConsent)
        return { allowed: false, reason: '日常输入或数据使用未开启' };
      let resolvedAction = a;
      if (a.nodeId && !point(a.x, a.y)) {
        const hit = o.ui.find((n) => n.id === a.nodeId);
        if (!hit?.editable) return { allowed: false, reason: '目标不是普通编辑框' };
        if (this.isCredentialField(hit)) return { allowed: false, reason: '密码或验证码请主人输入' };
        const center = nodeCenter(hit, Math.round);
        if (!center || !point(center.x, center.y))
          return { allowed: false, reason: '目标输入框位置无效' };
        resolvedAction = { ...a, x: center.x, y: center.y };
      }
      if (!point(resolvedAction.x, resolvedAction.y))
        return { allowed: false, reason: 'tap_and_type 需要有效的输入框坐标或 nodeId' };
      return { allowed: true, reason: '点击输入框并输入文字', action: resolvedAction };
    }
    if (a.kind === 'voice_convert')
      return c.allowVoice && c.dataConsent
        ? { allowed: true, reason: '本机处理自己的声音素材，不等于已发送语音气泡', action: a }
        : { allowed: false, reason: '语音能力或数据使用未开启' };
    if (a.kind === 'send_chat') {
      if (!a.conversationId || !a.expectedText)
        return { allowed: false, reason: '普通模式发送需要会话和草稿信息' };
      if (credential.test(a.expectedText ?? ''))
        return { allowed: false, reason: '消息疑似包含密码或验证码，未派发' };
      if (o.ui.some((n) => n.editable && money.test(label(n))))
        return this.request(
          a,
          o,
          goalId,
          '金额输入界面禁止自动发送；需逐次审批',
          '支付/金额操作',
          allowApproval,
          resolution,
        );
      if (!messaging || !c.everydayActions || !c.dataConsent)
        return { allowed: false, reason: '当前不是已授权自主消息的聊天界面' };
      return c.allowAutoMessages
        ? { allowed: true, reason: '使用收件人核验后的语义发送动作', action: a }
        : this.request(
            a,
            o,
            goalId,
            '自动消息未开启；需逐条批准',
            '发送消息',
            allowApproval,
            resolution,
          );
    }
    if (a.kind === 'compose_text') {
      if (privateEntry(a.text))
        return { allowed: false, reason: '输入疑似包含凭据、邮箱或电话号码，未派发' };
      if (!c.everydayActions || !c.dataConsent)
        return { allowed: false, reason: '日常输入或数据使用未开启' };
      if (a.focus && (!c.allowVisualActions || !o.screenshot || !point(a.focus.x, a.focus.y)))
        return { allowed: false, reason: '聚焦位置需要当前截图、有效屏幕坐标与视觉操作授权' };
      const hits = a.nodeId
        ? (() => {
            const found = o.ui.find((n) => n.id === a.nodeId);
            return found ? [found] : [];
          })()
        : a.focus
          ? this.targetsAt({ kind: 'tap', x: a.focus.x, y: a.focus.y }, o)
          : [];
      const n = hits[0];
      if (a.nodeId && !n?.editable)
        return { allowed: false, reason: '目标不是当前普通编辑框，请重新定位' };
      if (hits.some((h) => this.isCredentialControl(h)))
        return { allowed: false, reason: '密码或验证码请主人输入' };
      if (hits.some((h) => money.test(label(h))))
        return this.request(
          a,
          o,
          goalId,
          '金额输入需要逐次确认',
          '支付/金额',
          allowApproval,
          resolution,
        );
      if (a.focus && n && !n.editable)
        return { allowed: false, reason: '聚焦目标不是编辑区，不点击无关开关' };
      return { allowed: true, reason: '由输入模块获取并核验普通焦点，填字但不发送', action: a };
    }
    if (a.kind === 'text') {
      if (privateEntry(a.text))
        return { allowed: false, reason: '输入疑似包含凭据、邮箱或电话号码，未派发' };
      const n = o.ui.find((n) => n.id === a.nodeId);
      if (!n?.editable) return { allowed: false, reason: '先点击要输入的编辑框' };
      if (this.isCredentialField(n)) return { allowed: false, reason: '密码或验证码请主人输入' };
      if (money.test(n.description + ' ' + n.resourceId + ' ' + n.text))
        return this.request(
          a,
          o,
          goalId,
          '金额输入需要逐次确认',
          '支付/金额',
          allowApproval,
          resolution,
        );
      return c.everydayActions
        ? { allowed: true, reason: '日常文字输入', action: a }
        : this.request(a, o, goalId, '日常自主操作已关闭', '文字输入', allowApproval, resolution);
    }
    if (a.kind === 'tap' || a.kind === 'long_press') {
      // 主人已在手机端自行处理安全：聊天应用不再禁止裸坐标或点击“发送”，
      // 读不到可交互控件时退化为“当前截图 + 坐标”的基础点击。
      const hits = this.targetsAt(a, o);
      const n = hits[0];
      if (resolution || (a.kind === 'tap' && a.target)) {
        const actual = [
          a.kind === 'tap' ? (a.target?.description ?? '') : '',
          ...(resolution?.candidate?.labels ?? []),
        ].join(' ');
        if (credential.test(actual))
          return { allowed: false, reason: '目标包含凭证线索，请主人处理' };
        if (money.test(actual))
          return this.request(
            a,
            o,
            goalId,
            '实际语义目标为支付、购买或转账，需逐次确认',
            '支付/金钱操作',
            allowApproval,
            resolution,
          );
        if (destructive.test(actual) && !c.allowDestructiveActions)
          return this.request(
            a,
            o,
            goalId,
            '实际目标可能删除或卸载',
            '高风险操作',
            allowApproval,
            resolution,
          );
        if (install.test(actual) && !c.allowAppInstalls)
          return { allowed: false, reason: '实际目标为安装，当前未授权' };
        if (send.test(actual) && (!messaging || !c.allowAutoMessages))
          return this.request(
            a,
            o,
            goalId,
            '实际语义目标为发送，需批准',
            '发送消息',
            allowApproval,
            resolution,
          );
        if (/允许|授权|permission|authorize/i.test(actual))
          return this.request(
            a,
            o,
            goalId,
            '系统授权操作需要明确批准',
            '系统授权',
            allowApproval,
            resolution,
          );
      }
      if (n) {
        if (hits.some((h) => this.isCredentialControl(h)))
          return { allowed: false, reason: '密码或验证码控件请主人处理' };
        const text = hits.map(label).join(' ');
        let resolved: Action = { ...a };
        if (a.nodeId && !point(a.x, a.y)) {
          const resolvedPoint = resolution?.candidate?.pointPx;
          if (resolvedPoint && point(resolvedPoint.x, resolvedPoint.y)) {
            resolved = { ...a, x: resolvedPoint.x, y: resolvedPoint.y };
          } else {
            const center = nodeCenter(n, Math.round);
            if (!center || !point(center.x, center.y))
              return { allowed: false, reason: '当前控件位置无效或超出手机屏幕' };
            resolved = { ...a, x: center.x, y: center.y };
          }
        }
        if (money.test(text))
          return this.request(
            resolved,
            o,
            goalId,
            '支付、购买和转账逐次确认',
            '支付/金钱操作',
            allowApproval,
            resolution,
          );
        if (destructive.test(text) && !c.allowDestructiveActions)
          return this.request(
            resolved,
            o,
            goalId,
            '删除/卸载能力未开启',
            '高风险操作',
            allowApproval,
            resolution,
          );
        if (install.test(text) && !c.allowAppInstalls)
          return { allowed: false, reason: '请在原生设置中开启安装应用' };
        // “发送”类按钮的点击仍受已有的自动消息能力开关控制（主人已开启，不构成额外限制）。
        if (send.test(text) && (!messaging || !c.allowAutoMessages))
          return this.request(
            resolved,
            o,
            goalId,
            '自动发送尚未开启',
            '发送消息',
            allowApproval,
            resolution,
          );
        if (c.everydayActions)
          return { allowed: true, reason: '已授权的日常手机操作', action: resolved };
        return this.request(
          resolved,
          o,
          goalId,
          '日常自主操作已关闭',
          '手机操作',
          allowApproval,
          resolution,
        );
      }
      if (a.nodeId) return { allowed: false, reason: '当前画面找不到该控件' };
      if (c.everydayActions && c.allowVisualActions && o.screenshot) {
        if (o.ui.some((n) => n.editable && money.test(label(n))))
          return this.request(
            a,
            o,
            goalId,
            '当前为金额操作界面',
            '支付/金钱操作',
            allowApproval,
            resolution,
          );
        return { allowed: true, reason: '根据实际截图操作坐标', action: a };
      }
      return this.request(
        a,
        o,
        goalId,
        '没有对应控件；可开启截图坐标操作',
        '坐标操作',
        allowApproval,
        resolution,
      );
    }
    if (a.kind === 'gesture' || a.kind === 'swipe')
      return c.everydayActions
        ? { allowed: true, reason: '日常滑动或连续路径', action: a }
        : this.request(a, o, goalId, '日常自主操作已关闭', '手势操作', allowApproval, resolution);
    if (a.kind === 'key') {
      // 主人已在手机端自行处理安全：日常自主开启时全部固定按键直接放行（电源键仍逐次确认，防误锁屏）。
      if (a.key === 'power')
        return this.request(
          a,
          o,
          goalId,
          '电源键可能锁屏或关机',
          '电源操作',
          allowApproval,
          resolution,
        );
      return c.everydayActions
        ? { allowed: true, reason: '普通手机按键', action: a }
        : this.request(a, o, goalId, '日常自主操作已关闭', '按键', allowApproval, resolution);
    }
    return { allowed: false, reason: '不支持该动作' };
  }
  private binding(r?: TargetResolution): Approval['targetBinding'] {
    return r?.candidate
      ? {
          windowFingerprint: r.windowFingerprint,
          intent: JSON.stringify(r.intent),
          labels: JSON.stringify(r.candidate.labels),
          bounds: [...r.candidate.boundsPx],
        }
      : undefined;
  }
  private request(
    action: Action,
    o: Observation,
    goalId: string | null,
    reason: string,
    risk: string,
    enabled: boolean,
    resolution?: TargetResolution,
  ): Verdict {
    if (!enabled) return { allowed: false, reason, requiresConfirmation: true };
    const prior = this.store
      .approvals()
      .find(
        (a) =>
          a.status === 'pending' &&
          a.fingerprint === o.fingerprint &&
          JSON.stringify(a.targetBinding) === JSON.stringify(this.binding(resolution)) &&
          JSON.stringify(a.action) === JSON.stringify(action) &&
          Date.parse(a.expiresAt) > Date.now(),
      );
    if (prior) return { allowed: false, reason, approval: prior };
    const a: Approval = {
      id: randomUUID(),
      targetBinding: this.binding(resolution),
      action,
      package: o.package,
      fingerprint: o.fingerprint,
      goalId,
      reason,
      risk,
      status: 'pending',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 180000).toISOString(),
    };
    this.store.approval(a);
    this.store.event('approval-requested', { id: a.id, reason, risk }, goalId, o.package);
    return { allowed: false, reason, approval: a };
  }
  approve(id: string, approved: boolean) {
    const a = this.store.approvals().find((a) => a.id === id);
    if (!a || a.status !== 'pending') throw new Error('申请不存在或已处理');
    a.status =
      Date.parse(a.expiresAt) <= Date.now() ? 'expired' : approved ? 'approved' : 'rejected';
    this.store.approval(a);
    this.store.event('approval-decision', { id, status: a.status });
    return a;
  }
  consume(
    a: Approval,
    o: Observation,
    c: Config,
    goalId: string | null,
    resolution?: TargetResolution,
  ): Action {
    if (a.status !== 'approved') throw new Error('批准记录不再有效');
    if (Date.parse(a.expiresAt) <= Date.now()) {
      a.status = 'expired';
      this.store.approval(a);
      this.store.event('approval-expired', { id: a.id, reason: '授权过期' });
      throw new Error('授权过期');
    }
    if (
      a.fingerprint !== o.fingerprint ||
      a.package !== o.package ||
      a.goalId !== goalId ||
      o.serial !== c.serial ||
      !o.connected
    ) {
      a.status = 'expired';
      this.store.approval(a);
      this.store.event('approval-expired', { id: a.id, reason: '批准的界面或活动已变化' });
      throw new Error('授权过期：批准的界面或活动已变化');
    }
    const pkg = a.action.kind === 'launch' ? a.action.package : o.package;
    if (o.sensitive || c.denyApps.includes(pkg) || this.isSensitive(pkg, c) || this.hasCredentialInput(o))
      throw new Error('当前应用设置或凭证界面需要人工接管，不允许执行此动作');
    if (
      a.targetBinding &&
      JSON.stringify(a.targetBinding) !== JSON.stringify(this.binding(resolution))
    )
      throw new Error('批准的语义目标/窗口/范围已经变化');
    let action = a.action;
    if (action.kind === 'tap' && action.target) {
      if (!resolution?.candidate || resolution.status !== 'resolved')
        throw new Error('批准的目标需要重新定位');
      action = {
        ...action,
        target: resolution.intent,
        nodeId: resolution.candidate.nodeId,
        x: resolution.candidate.pointPx.x,
        y: resolution.candidate.pointPx.y,
      };
      const semanticCheck = this.check(action, o, c, goalId, false, resolution);
      if (!semanticCheck.allowed && !semanticCheck.requiresConfirmation)
        throw new Error(semanticCheck.reason);
    }
    const rechecked = this.checkAction(action, o, c, pkg, goalId, false, resolution);
    if (!rechecked.allowed) {
      if (!rechecked.requiresConfirmation) throw new Error(rechecked.reason);
      if (a.risk === '应用准入') throw new Error('批准的应用准入不含当前高风险操作：' + rechecked.reason);
    }
    if (
      ((action.kind === 'text' || action.kind === 'compose_text') && privateEntry(action.text)) ||
      (action.kind === 'send_chat' && credential.test(action.expectedText ?? ''))
    )
      throw new Error('凭据疑似暴露，未执行已批准输入');
    if (action.kind === 'tap' || action.kind === 'long_press') {
      const hits = this.targetsAt(action, o);
      const n = hits[0];
      if (action.nodeId && !n) throw new Error('批准的控件已经消失');
      if (n) {
        if (hits.some((h) => this.isCredentialControl(h))) throw new Error('凭证控件不能代输');
        if (hits.some((h) => install.test(label(h))) && !c.allowAppInstalls)
          throw new Error('安装开关已关闭');
        if (action.nodeId && (!Number.isInteger(action.x) || !Number.isInteger(action.y))) {
          const resolvedPoint = resolution?.candidate?.pointPx;
          const pt =
            resolvedPoint &&
            Number.isInteger(resolvedPoint.x) &&
            Number.isInteger(resolvedPoint.y)
              ? resolvedPoint
              : nodeCenter(n, Math.round);
          if (!pt || pt.x < 0 || pt.y < 0 || pt.x >= o.width || pt.y >= o.height)
            throw new Error('批准的控件位置无效或超出手机屏幕');
          action = { ...action, x: pt.x, y: pt.y };
        }
      }
    }
    a.status = 'consumed';
    this.store.approval(a);
    return action;
  }
}
export function parseAction(value: unknown, freeRoam = false): Action {
  const a = value as any;
  if (!a || typeof a !== 'object') throw new Error('动作格式无效');
  const point = (x: unknown) =>
    typeof x === 'number' &&
    (freeRoam ? Number.isFinite(x) : Number.isInteger(x) && x >= 0 && x <= 20000);
  if (
    a.kind === 'launch' &&
    typeof a.package === 'string' &&
    /^[a-zA-Z][\w]*(?:\.[\w]+)+$/.test(a.package) &&
    (a.closePrevious === undefined || typeof a.closePrevious === 'boolean')
  )
    return {
      kind: a.kind,
      package: a.package,
      ...(a.closePrevious === true ? { closePrevious: true } : {}),
    };
  if (
    a.kind === 'open_url' &&
    typeof a.url === 'string' &&
    a.url.length <= 4000 &&
    /^(https?:\/\/|market:\/\/)/i.test(a.url) &&
    !/[\s\u0000-\u001f]/.test(a.url)
  )
    return { kind: a.kind, url: a.url };
  if (a.kind === 'speak' && typeof a.text === 'string' && a.text.trim() && a.text.length <= 1800)
    return { kind: a.kind, text: a.text };
  if (
    a.kind === 'listen' &&
    Number.isInteger(a.duration) &&
    a.duration >= 1000 &&
    a.duration <= 20000
  )
    return { kind: a.kind, duration: a.duration };
  if (
    a.kind === 'listen_media' &&
    Number.isInteger(a.duration) &&
    a.duration >= 1000 &&
    a.duration <= 20000
  )
    return { kind: a.kind, duration: a.duration };
  const assetId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v);
  const prose = (v: unknown): v is string =>
    typeof v === 'string' &&
    v.trim().length > 0 &&
    v.length <= 4000 &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);
  if (
    a.kind === 'compose_text' &&
    (a.nodeId === undefined || (typeof a.nodeId === 'string' && /^ui-\d{1,6}$/.test(a.nodeId))) &&
    (a.focus === undefined || (a.focus && point(a.focus.x) && point(a.focus.y))) &&
    (a.coordinateSpace === undefined ||
      ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace)) &&
    (freeRoam || !(a.nodeId !== undefined && a.focus !== undefined))
  ) {
    // 自由模式 _compose_free 只有传 focus 才会先点击聚焦；若同时给了 nodeId 和 focus，保留 focus、去掉 nodeId
    const resolvedNodeId = a.focus !== undefined ? undefined : a.nodeId;
    // 自由模式允许一次传 2~4 条短句 messages 连续发出；标准模式仍严格单条分步
    const rawBurst =
      freeRoam && Array.isArray(a.messages)
        ? a.messages
            .filter((item: unknown): item is string => typeof item === 'string')
            .map((item: string) => item.trim())
            .filter((item: string) => item.length > 0)
        : null;
    if (
      rawBurst &&
      rawBurst.length >= 1 &&
      rawBurst.length <= 4 &&
      rawBurst.every((item: string) => prose(item) && item.length <= 400)
    ) {
      return {
        kind: a.kind,
        text: rawBurst[0],
        ...(rawBurst.length >= 2 ? { messages: rawBurst } : {}),
        ...(resolvedNodeId !== undefined ? { nodeId: resolvedNodeId } : {}),
        ...(a.focus !== undefined ? { focus: { x: a.focus.x, y: a.focus.y } } : {}),
        ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
        send: true,
      };
    }
    if (prose(a.text)) {
      return {
        kind: a.kind,
        text: a.text,
        ...(resolvedNodeId !== undefined ? { nodeId: resolvedNodeId } : {}),
        ...(a.focus !== undefined ? { focus: { x: a.focus.x, y: a.focus.y } } : {}),
        ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
        ...(freeRoam && a.send === true ? { send: true } : {}),
      };
    }
  }
  if (a.kind === 'send_chat' && freeRoam) {
    if (
      a.expectedText !== undefined &&
      (typeof a.expectedText !== 'string' || a.expectedText.length > 4000)
    )
      throw new Error('发送文字备注格式无效');
    if (a.nodeId !== undefined && (typeof a.nodeId !== 'string' || !/^ui-\d{1,6}$/.test(a.nodeId)))
      throw new Error('发送控件编号格式无效');
    if (a.focus !== undefined && (!a.focus || !point(a.focus.x) || !point(a.focus.y)))
      throw new Error('发送位置格式无效');
    if (
      a.coordinateSpace !== undefined &&
      !['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace)
    )
      throw new Error('发送坐标空间无效');
    const resolvedNodeId = a.focus !== undefined ? undefined : a.nodeId;
    return {
      kind: 'send_chat',
      ...(typeof a.conversationId === 'string' && a.conversationId.length <= 256
        ? { conversationId: a.conversationId }
        : {}),
      ...(a.expectedText !== undefined ? { expectedText: a.expectedText } : {}),
      ...(resolvedNodeId !== undefined ? { nodeId: resolvedNodeId } : {}),
      ...(a.focus !== undefined ? { focus: { x: a.focus.x, y: a.focus.y } } : {}),
      ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
    };
  }
  if (
    a.kind === 'send_chat' &&
    typeof a.conversationId === 'string' &&
    /^[\w:.-]{1,256}$/.test(a.conversationId) &&
    prose(a.expectedText)
  )
    return { kind: a.kind, conversationId: a.conversationId, expectedText: a.expectedText };
  if (
    a.kind === 'read_attachment' &&
    assetId(a.id) &&
    (a.limit === undefined || (Number.isInteger(a.limit) && a.limit >= 1 && a.limit <= 3)) &&
    (a.cursor === undefined ||
      (typeof a.cursor === 'string' &&
        a.cursor.length <= 2000 &&
        !/[\u0000-\u001f]/.test(a.cursor)))
  )
    return {
      kind: a.kind,
      id: a.id,
      ...(a.limit !== undefined ? { limit: a.limit } : {}),
      ...(a.cursor !== undefined ? { cursor: a.cursor } : {}),
    };
  if (
    a.kind === 'voice_convert' &&
    assetId(a.sourceId) &&
    (a.referenceId === undefined || assetId(a.referenceId)) &&
    ['speech', 'singing'].includes(a.mode)
  )
    return {
      kind: a.kind,
      sourceId: a.sourceId,
      mode: a.mode,
      ...(a.referenceId !== undefined ? { referenceId: a.referenceId } : {}),
    };
  if (a.kind === 'asset_scan' || a.kind === 'inspect' || a.kind === 'restore_accessibility')
    return { kind: a.kind };
  if (
    a.kind === 'recall' &&
    typeof a.query === 'string' &&
    a.query.trim().length >= 1 &&
    a.query.length <= 200
  )
    return { kind: 'recall', query: a.query.trim() };
  if (a.kind === 'zoom_region') {
    const rawRegion =
      Array.isArray(a.region)
        ? a.region
        : a.region && typeof a.region === 'object'
          ? [a.region.x1, a.region.y1, a.region.x2, a.region.y2]
          : undefined;
    const isNum4 =
      Array.isArray(rawRegion) &&
      rawRegion.length === 4 &&
      rawRegion.every((v: unknown) => typeof v === 'number' && Number.isFinite(v));
    const isUnitRatio =
      isNum4 &&
      rawRegion.every((v: number) => v >= 0 && v <= 1) &&
      rawRegion[2] > rawRegion[0] + 0.01 &&
      rawRegion[3] > rawRegion[1] + 0.01;
    const normalizedArr = isUnitRatio
      ? rawRegion.map((v: number) => Math.round(v * 1000))
      : rawRegion;
    const validArr =
      Array.isArray(normalizedArr) &&
      normalizedArr.length === 4 &&
      normalizedArr.every((v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000) &&
      normalizedArr[2] > normalizedArr[0] + 10 &&
      normalizedArr[3] > normalizedArr[1] + 10;
    if (a.region === 'auto' || a.region === undefined || validArr) {
      return {
        kind: 'zoom_region',
        region: validArr
          ? [
              Math.round(normalizedArr[0]),
              Math.round(normalizedArr[1]),
              Math.round(normalizedArr[2]),
              Math.round(normalizedArr[3]),
            ]
          : 'auto',
        ...(typeof a.reason === 'string' && a.reason.trim()
          ? { reason: a.reason.trim().slice(0, 120) }
          : {}),
      };
    }
  }
  if (
    a.kind === 'pinch_zoom' &&
    typeof a.scale === 'number' &&
    Number.isFinite(a.scale) &&
    a.scale >= 0.25 &&
    a.scale <= 4.0 &&
    Math.abs(a.scale - 1.0) >= 0.05 &&
    (a.x === undefined || point(a.x)) &&
    (a.y === undefined || point(a.y)) &&
    (a.x === undefined) === (a.y === undefined) &&
    (a.duration === undefined ||
      (Number.isInteger(a.duration) && a.duration >= 100 && a.duration <= 3000)) &&
    (a.coordinateSpace === undefined ||
      ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
  ) {
    return {
      kind: 'pinch_zoom',
      scale: a.scale,
      ...(a.x !== undefined ? { x: a.x, y: a.y } : {}),
      ...(a.duration !== undefined ? { duration: a.duration } : {}),
      ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
    };
  }
  if (
    a.kind === 'drag_slider' &&
    point(a.fromX) &&
    point(a.fromY) &&
    point(a.toX) &&
    point(a.toY) &&
    (a.holdMs === undefined ||
      (Number.isInteger(a.holdMs) && a.holdMs >= 0 && a.holdMs <= 1500)) &&
    (a.duration === undefined ||
      (Number.isInteger(a.duration) && a.duration >= 100 && a.duration <= 3000)) &&
    (a.coordinateSpace === undefined ||
      ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
  ) {
    return {
      kind: 'drag_slider',
      fromX: a.fromX,
      fromY: a.fromY,
      toX: a.toX,
      toY: a.toY,
      ...(a.holdMs !== undefined ? { holdMs: a.holdMs } : {}),
      ...(a.duration !== undefined ? { duration: a.duration } : {}),
      ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
    };
  }
  if (a.kind === 'tap_and_type' && prose(a.text)) {
    const focusArr =
      Array.isArray(a.focus) && a.focus.length === 2 ? a.focus : undefined;
    const focusX = a.x ?? (focusArr ? focusArr[0] : a.focus && !Array.isArray(a.focus) ? a.focus.x : undefined);
    const focusY = a.y ?? (focusArr ? focusArr[1] : a.focus && !Array.isArray(a.focus) ? a.focus.y : undefined);
    if (
      (a.nodeId === undefined || (typeof a.nodeId === 'string' && /^ui-\d{1,6}$/.test(a.nodeId))) &&
      (focusX === undefined || point(focusX)) &&
      (focusY === undefined || point(focusY)) &&
      (focusX === undefined) === (focusY === undefined) &&
      (a.nodeId !== undefined || focusX !== undefined) &&
      (a.submit === undefined || typeof a.submit === 'boolean') &&
      (a.clearFirst === undefined || typeof a.clearFirst === 'boolean') &&
      (a.coordinateSpace === undefined ||
        ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
    ) {
      return {
        kind: 'tap_and_type',
        text: a.text,
        ...(a.nodeId !== undefined ? { nodeId: a.nodeId } : {}),
        ...(focusX !== undefined ? { x: focusX, y: focusY } : {}),
        ...(a.submit !== undefined ? { submit: a.submit } : {}),
        ...(a.clearFirst !== undefined ? { clearFirst: a.clearFirst } : {}),
        ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
      };
    }
  }
  if (a.kind === 'double_tap') {
    const hasNode = typeof a.nodeId === 'string' && /^ui-\d{1,6}$/.test(a.nodeId);
    const hasCoords = point(a.x) && point(a.y);
    const rawInterval =
      a.intervalMs !== undefined && typeof a.intervalMs === 'number' && Number.isFinite(a.intervalMs)
        ? Math.max(60, Math.min(250, Math.round(a.intervalMs)))
        : undefined;
    if (
      (a.nodeId === undefined || hasNode) &&
      (a.x === undefined || point(a.x)) &&
      (a.y === undefined || point(a.y)) &&
      (a.x === undefined) === (a.y === undefined) &&
      (hasNode || hasCoords) &&
      (a.coordinateSpace === undefined ||
        ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
    ) {
      return {
        kind: 'double_tap',
        ...(hasNode ? { nodeId: a.nodeId } : { x: a.x, y: a.y }),
        ...(rawInterval !== undefined ? { intervalMs: rawInterval } : {}),
        ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
      };
    }
  }
  if (
    a.kind === 'wait' &&
    (a.reason === undefined || (typeof a.reason === 'string' && a.reason.length <= 120))
  ) {
    const rawDuration =
      typeof a.duration === 'number' && Number.isFinite(a.duration)
        ? a.duration <= 15
          ? Math.round(a.duration * 1000)
          : Math.round(a.duration)
        : typeof a.seconds === 'number' && Number.isFinite(a.seconds)
          ? Math.round(a.seconds * 1000)
          : 3000;
    return {
      kind: 'wait',
      duration: Math.max(1000, Math.min(10000, rawDuration)),
      ...(a.reason ? { reason: a.reason.trim() } : {}),
    };
  }
  if (
    a.kind === 'scroll' &&
    ['down', 'up', 'left', 'right'].includes(a.direction) &&
    (a.distance === undefined || ['small', 'medium', 'large'].includes(a.distance)) &&
    (a.area === undefined || ['full', 'upper', 'lower'].includes(a.area))
  ) {
    return {
      kind: 'scroll',
      direction: a.direction,
      ...(a.distance !== undefined ? { distance: a.distance } : {}),
      ...(a.area !== undefined ? { area: a.area } : {}),
    };
  }
  if (a.kind === 'clear_text') {
    const focus =
      a.focus && !Array.isArray(a.focus) && point(a.focus.x) && point(a.focus.y)
        ? { x: a.focus.x, y: a.focus.y }
        : point(a.x) && point(a.y)
          ? { x: a.x, y: a.y }
          : undefined;
    if (
      (a.nodeId === undefined || (typeof a.nodeId === 'string' && /^ui-\d{1,6}$/.test(a.nodeId))) &&
      (a.focus === undefined || focus !== undefined) &&
      (a.coordinateSpace === undefined ||
        ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
    ) {
      return {
        kind: 'clear_text',
        ...(a.nodeId !== undefined ? { nodeId: a.nodeId } : {}),
        ...(focus !== undefined ? { focus } : {}),
        ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
      };
    }
  }
  if (a.kind === 'replace_text' && prose(a.text)) {
    const focus =
      a.focus && !Array.isArray(a.focus) && point(a.focus.x) && point(a.focus.y)
        ? { x: a.focus.x, y: a.focus.y }
        : point(a.x) && point(a.y)
          ? { x: a.x, y: a.y }
          : undefined;
    if (
      (a.nodeId === undefined || (typeof a.nodeId === 'string' && /^ui-\d{1,6}$/.test(a.nodeId))) &&
      (a.focus === undefined || focus !== undefined) &&
      (a.submit === undefined || typeof a.submit === 'boolean') &&
      (a.coordinateSpace === undefined ||
        ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
    ) {
      return {
        kind: 'replace_text',
        text: a.text,
        ...(a.nodeId !== undefined ? { nodeId: a.nodeId } : {}),
        ...(focus !== undefined ? { focus } : {}),
        ...(a.submit !== undefined ? { submit: a.submit } : {}),
        ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
      };
    }
  }
  if (a.kind === 'hide_keyboard') {
    return { kind: 'hide_keyboard' };
  }
  if (
    a.kind === 'multi_gesture' &&
    Array.isArray(a.strokes) &&
    a.strokes.length >= 1 &&
    a.strokes.length <= 5 &&
    (a.coordinateSpace === undefined ||
      ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
  ) {
    const strokes: Array<{ points: { x: number; y: number }[]; startMs?: number; duration: number }> = [];
    let valid = true;
    for (const raw of a.strokes) {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.points) || raw.points.length < 1 || raw.points.length > 12) {
        valid = false;
        break;
      }
      if (!raw.points.every((p: any) => p && point(p.x) && point(p.y))) {
        valid = false;
        break;
      }
      const startMs = raw.startMs === undefined ? 0 : raw.startMs;
      const duration = raw.duration;
      if (
        !Number.isInteger(startMs) ||
        startMs < 0 ||
        startMs > 3000 ||
        !Number.isInteger(duration) ||
        duration < 50 ||
        duration > 3000 ||
        startMs + duration > 4500
      ) {
        valid = false;
        break;
      }
      strokes.push({
        points: raw.points.map((p: any) => ({ x: p.x, y: p.y })),
        ...(raw.startMs !== undefined ? { startMs } : {}),
        duration,
      });
    }
    if (valid) {
      return {
        kind: 'multi_gesture',
        strokes,
        ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
      };
    }
  }
  if (
    a.kind === 'two_finger_swipe' &&
    ['up', 'down', 'left', 'right'].includes(a.direction) &&
    (a.distance === undefined || ['small', 'medium', 'large'].includes(a.distance)) &&
    (a.duration === undefined ||
      (Number.isInteger(a.duration) && a.duration >= 100 && a.duration <= 3000)) &&
    (a.x === undefined || point(a.x)) &&
    (a.y === undefined || point(a.y)) &&
    (a.x === undefined) === (a.y === undefined) &&
    (a.spread === undefined || (Number.isInteger(a.spread) && a.spread >= 40 && a.spread <= 800)) &&
    (a.coordinateSpace === undefined ||
      ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
  ) {
    return {
      kind: 'two_finger_swipe',
      direction: a.direction,
      ...(a.distance !== undefined ? { distance: a.distance } : {}),
      ...(a.duration !== undefined ? { duration: a.duration } : {}),
      ...(a.x !== undefined ? { x: a.x, y: a.y } : {}),
      ...(a.spread !== undefined ? { spread: a.spread } : {}),
      ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
    };
  }
  if (
    a.kind === 'rotate_gesture' &&
    typeof a.angle === 'number' &&
    Number.isFinite(a.angle) &&
    a.angle >= -180 &&
    a.angle <= 180 &&
    Math.abs(a.angle) >= 10 &&
    (a.x === undefined || point(a.x)) &&
    (a.y === undefined || point(a.y)) &&
    (a.x === undefined) === (a.y === undefined) &&
    (a.radius === undefined || (Number.isInteger(a.radius) && a.radius >= 60 && a.radius <= 900)) &&
    (a.duration === undefined ||
      (Number.isInteger(a.duration) && a.duration >= 150 && a.duration <= 3000)) &&
    (a.coordinateSpace === undefined ||
      ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
  ) {
    return {
      kind: 'rotate_gesture',
      angle: Math.round(a.angle),
      ...(a.x !== undefined ? { x: a.x, y: a.y } : {}),
      ...(a.radius !== undefined ? { radius: a.radius } : {}),
      ...(a.duration !== undefined ? { duration: a.duration } : {}),
      ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
    };
  }
  if (a.kind === 'multi_tap') {
    const hasNode = typeof a.nodeId === 'string' && /^ui-\d{1,6}$/.test(a.nodeId);
    const hasCoords = point(a.x) && point(a.y);
    const count =
      a.count === undefined
        ? 3
        : Number.isInteger(a.count) && a.count >= 2 && a.count <= 10
          ? a.count
          : null;
    const rawInterval =
      a.intervalMs !== undefined && typeof a.intervalMs === 'number' && Number.isFinite(a.intervalMs)
        ? Math.max(50, Math.min(500, Math.round(a.intervalMs)))
        : undefined;
    if (
      count !== null &&
      (a.nodeId === undefined || hasNode) &&
      (a.x === undefined || point(a.x)) &&
      (a.y === undefined || point(a.y)) &&
      (a.x === undefined) === (a.y === undefined) &&
      (hasNode || hasCoords) &&
      (a.coordinateSpace === undefined ||
        ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
    ) {
      return {
        kind: 'multi_tap',
        ...(hasNode ? { nodeId: a.nodeId } : { x: a.x, y: a.y }),
        count,
        ...(rawInterval !== undefined ? { intervalMs: rawInterval } : {}),
        ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
      };
    }
  }
  if (
    a.kind === 'fling' &&
    ['up', 'down', 'left', 'right'].includes(a.direction) &&
    (a.speed === undefined || ['fast', 'max'].includes(a.speed)) &&
    (a.area === undefined || ['full', 'upper', 'lower'].includes(a.area))
  ) {
    return {
      kind: 'fling',
      direction: a.direction,
      ...(a.speed !== undefined ? { speed: a.speed } : {}),
      ...(a.area !== undefined ? { area: a.area } : {}),
    };
  }
  if (
    a.kind === 'edge_swipe' &&
    ['left', 'right', 'top', 'bottom'].includes(a.edge) &&
    (a.distance === undefined || ['short', 'medium', 'long'].includes(a.distance)) &&
    (a.duration === undefined ||
      (Number.isInteger(a.duration) && a.duration >= 80 && a.duration <= 1500))
  ) {
    return {
      kind: 'edge_swipe',
      edge: a.edge,
      ...(a.distance !== undefined ? { distance: a.distance } : {}),
      ...(a.duration !== undefined ? { duration: a.duration } : {}),
    };
  }
  if (
    a.kind === 'clipboard_set' &&
    typeof a.text === 'string' &&
    Buffer.byteLength(a.text, 'utf8') <= 16384
  ) {
    return { kind: 'clipboard_set', text: a.text };
  }
  if (a.kind === 'clipboard_get') {
    return { kind: 'clipboard_get' };
  }
  if (
    a.kind === 'text_select' &&
    ['select_all', 'copy', 'cut', 'paste', 'undo', 'redo'].includes(a.op)
  ) {
    return { kind: 'text_select', op: a.op };
  }
  if (
    a.kind === 'system_action' &&
    [
      'notifications',
      'quick_settings',
      'dismiss_notifications',
      'split_screen',
      'lock_screen',
      'take_screenshot',
      'power_dialog',
      'app_switch',
    ].includes(a.name)
  ) {
    return { kind: 'system_action', name: a.name };
  }
  if (
    a.kind === 'set_orientation' &&
    ['portrait', 'landscape', 'portrait_reverse', 'landscape_reverse', 'auto'].includes(
      a.orientation,
    )
  ) {
    return { kind: 'set_orientation', orientation: a.orientation };
  }
  if (
    a.kind === 'action_sequence' &&
    Array.isArray(a.steps) &&
    a.steps.length >= 2 &&
    a.steps.length <= 5 &&
    (a.delayMs === undefined ||
      (Number.isInteger(a.delayMs) && a.delayMs >= 0 && a.delayMs <= 2000))
  ) {
    const parsedSteps: Action[] = [];
    for (const rawStep of a.steps) {
      const parsed = parseAction(rawStep, freeRoam);
      if (
        parsed.kind === 'action_sequence' ||
        parsed.kind === 'run_skill' ||
        parsed.kind === 'send_chat' ||
        parsed.kind === 'voice_message' ||
        parsed.kind === 'asset_share'
      )
        throw new Error('动作序列不允许嵌套序列、技能宏或包含聊天发送/分享动作');
      parsedSteps.push(parsed);
    }
    return {
      kind: 'action_sequence',
      steps: parsedSteps,
      ...(a.delayMs !== undefined ? { delayMs: a.delayMs } : {}),
    };
  }
  if (
    a.kind === 'run_skill' &&
    typeof a.id === 'string' &&
    /^skill:[a-zA-Z0-9_-]{4,40}$/.test(a.id.trim())
  ) {
    let params: Record<string, string> | undefined;
    if (a.params !== undefined) {
      if (!a.params || typeof a.params !== 'object' || Array.isArray(a.params))
        throw new Error('run_skill 参数必须是键值对象');
      const entries = Object.entries(a.params);
      if (entries.length > 6) throw new Error('run_skill 参数最多 6 项');
      params = {};
      for (const [k, v] of entries) {
        if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,23}$/.test(k))
          throw new Error('run_skill 参数名无效');
        if (typeof v !== 'string' || v.length > 160 || /[\x00-\x1f\x7f]/.test(v))
          throw new Error('run_skill 参数值须为160字以内的普通文本');
        params[k] = v;
      }
    }
    return {
      kind: 'run_skill',
      id: a.id.trim(),
      ...(params && Object.keys(params).length ? { params } : {}),
    };
  }
  if (
    a.kind === 'relaunch' &&
    (a.package === undefined ||
      (typeof a.package === 'string' && /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(a.package)))
  ) {
    return {
      kind: 'relaunch',
      ...(a.package !== undefined ? { package: a.package } : {}),
    };
  }
  if (
    a.kind === 'close_app' &&
    (a.package === undefined ||
      (typeof a.package === 'string' && /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(a.package)))
  ) {
    return {
      kind: 'close_app',
      ...(a.package !== undefined ? { package: a.package } : {}),
    };
  }
  if (
    a.kind === 'scroll_until_text' &&
    typeof a.query === 'string' &&
    a.query.trim().length >= 1 &&
    a.query.length <= 80 &&
    (a.direction === undefined || a.direction === 'down' || a.direction === 'up') &&
    (a.maxSwipes === undefined ||
      (Number.isInteger(a.maxSwipes) && a.maxSwipes >= 1 && a.maxSwipes <= 5))
  ) {
    return {
      kind: 'scroll_until_text',
      query: a.query.trim(),
      ...(a.direction !== undefined ? { direction: a.direction } : {}),
      ...(a.maxSwipes !== undefined ? { maxSwipes: a.maxSwipes } : {}),
    };
  }
  if (
    a.kind === 'asset_share' &&
    typeof a.id === 'string' &&
    /^[0-9a-f-]{36}$/.test(a.id) &&
    ['qq', 'wechat'].includes(a.target)
  )
    return { kind: a.kind, id: a.id, target: a.target };
  const assetTitle = typeof a.title === 'string' && a.title.trim() && a.title.length <= 240;
  const tags =
    a.tags === undefined
      ? undefined
      : Array.isArray(a.tags) &&
          a.tags.length <= 16 &&
          a.tags.every((x: unknown) => typeof x === 'string' && x.length <= 80)
        ? a.tags
        : null;
  if (
    a.kind === 'asset_create' &&
    assetTitle &&
    typeof a.text === 'string' &&
    a.text.trim() &&
    a.text.length <= 32000 &&
    tags !== null
  )
    return { kind: a.kind, title: a.title, text: a.text, tags };
  if (
    a.kind === 'asset_synthesize' &&
    assetTitle &&
    typeof a.text === 'string' &&
    a.text.trim() &&
    a.text.length <= 1000 &&
    (a.emotion === undefined ||
      ['happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm'].includes(a.emotion))
  )
    return {
      kind: a.kind,
      title: a.title,
      text: a.text,
      ...(a.emotion !== undefined ? { emotion: a.emotion } : {}),
    };
  if (
    a.kind === 'asset_sing' &&
    assetTitle &&
    (a.lyrics === undefined ||
      (typeof a.lyrics === 'string' &&
        a.lyrics.length <= 3500 &&
        !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(a.lyrics))) &&
    (a.style === undefined ||
      (typeof a.style === 'string' &&
        a.style.length <= 240 &&
        !/[\u0000-\u001f]/.test(a.style))) &&
    (a.songQuery === undefined ||
      (typeof a.songQuery === 'string' &&
        a.songQuery.trim().length > 0 &&
        a.songQuery.length <= 300 &&
        !/[\u0000-\u001f]/.test(a.songQuery))) &&
    (a.sourceAssetId === undefined || assetId(a.sourceAssetId)) &&
    (a.pitchShift === undefined ||
      (Number.isInteger(a.pitchShift) && a.pitchShift >= -12 && a.pitchShift <= 12)) &&
    (a.keepAccompaniment === undefined || typeof a.keepAccompaniment === 'boolean') &&
    Boolean(
      (typeof a.lyrics === 'string' && a.lyrics.trim()) ||
        (typeof a.songQuery === 'string' && a.songQuery.trim()) ||
        a.sourceAssetId !== undefined ||
        a.title.trim(),
    )
  )
    return {
      kind: a.kind,
      title: a.title,
      ...(typeof a.lyrics === 'string' && a.lyrics.trim() ? { lyrics: a.lyrics } : {}),
      ...(a.style !== undefined && a.style.trim() ? { style: a.style.trim() } : {}),
      ...(a.songQuery !== undefined && a.songQuery.trim() ? { songQuery: a.songQuery.trim() } : {}),
      ...(a.sourceAssetId !== undefined ? { sourceAssetId: a.sourceAssetId } : {}),
      ...(a.pitchShift !== undefined ? { pitchShift: a.pitchShift } : {}),
      ...(a.keepAccompaniment !== undefined ? { keepAccompaniment: a.keepAccompaniment } : {}),
    };
  if (
    a.kind === 'voice_message' &&
    assetId(a.id) &&
    (typeof a.nodeId === 'string' || (point(a.x) && point(a.y))) &&
    (a.coordinateSpace === undefined ||
      ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace)) &&
    (a.offsetMs === undefined ||
      (Number.isInteger(a.offsetMs) && a.offsetMs >= 0 && a.offsetMs <= 600000)) &&
    (a.maxDurationMs === undefined ||
      (Number.isInteger(a.maxDurationMs) && a.maxDurationMs >= 1000 && a.maxDurationMs <= 57000))
  )
    return {
      kind: a.kind,
      id: a.id,
      ...(typeof a.nodeId === 'string' ? { nodeId: a.nodeId } : { x: a.x, y: a.y }),
      ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
      ...(a.offsetMs !== undefined ? { offsetMs: a.offsetMs } : {}),
      ...(a.maxDurationMs !== undefined ? { maxDurationMs: a.maxDurationMs } : {}),
    };
  if (
    a.kind === 'asset_import' &&
    assetTitle &&
    typeof a.phonePath === 'string' &&
    a.phonePath.length <= 500 &&
    /^\/(?:sdcard|storage\/emulated\/0)\/(?:Pictures|Download)\//.test(a.phonePath) &&
    !a.phonePath.split('/').includes('..') &&
    tags !== null &&
    (a.as === undefined || ['image', 'sticker', 'file', 'audio'].includes(a.as)) &&
    (a.shareable === undefined || typeof a.shareable === 'boolean')
  )
    return {
      kind: a.kind,
      title: a.title,
      phonePath: a.phonePath,
      as: a.as,
      shareable: a.shareable === true,
      tags,
    };
  if (a.kind === 'watch') {
    const durationVal = a.duration ?? a.durationMs;
    const rawDuration =
      durationVal === undefined && a.seconds === undefined
        ? 10000
        : typeof durationVal === 'number' && Number.isFinite(durationVal)
          ? durationVal > 0 && durationVal <= 20
            ? Math.round(durationVal * 1000)
            : Math.round(durationVal)
          : durationVal === undefined &&
              typeof a.seconds === 'number' &&
              Number.isFinite(a.seconds)
            ? Math.round(a.seconds * 1000)
            : NaN;
    if (Number.isFinite(rawDuration) && rawDuration > 0) {
      return { kind: 'watch', duration: Math.max(5000, Math.min(20000, rawDuration)) };
    }
  }
  if (
    a.kind === 'tap' &&
    a.coordinateSpace !== undefined &&
    !['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace)
  )
    throw new Error('点击坐标空间无效');
  if (a.kind === 'tap' && a.ocrId !== undefined) {
    if (
      typeof a.ocrId !== 'string' ||
      !/^ocr-\d{1,3}$/.test(a.ocrId) ||
      a.nodeId !== undefined ||
      a.x !== undefined ||
      a.y !== undefined
    )
      throw new Error('OCR 点击位置格式无效');
    return {
      kind: 'tap',
      ocrId: a.ocrId,
      ...(a.target !== undefined ? { target: parseSemanticTarget(a.target) } : {}),
    };
  }
  if (a.kind === 'tap' && a.target !== undefined) {
    if (a.nodeId !== undefined) {
      if (
        typeof a.nodeId !== 'string' ||
        !a.nodeId.trim() ||
        a.nodeId.length > 256 ||
        a.x !== undefined ||
        a.y !== undefined ||
        a.fallback !== undefined ||
        a.coordinateSpace !== undefined
      )
        throw new Error('点击位置只能选择一种来源');
      return { kind: 'tap', nodeId: a.nodeId, target: parseSemanticTarget(a.target) };
    }
    if ((a.x !== undefined || a.y !== undefined) && (!point(a.x) || !point(a.y)))
      throw new Error('点击位置格式无效');
    if (
      a.fallback !== undefined &&
      (!a.fallback || Array.isArray(a.fallback) || !point(a.fallback.x) || !point(a.fallback.y))
    )
      throw new Error('备用点击位置格式无效');
    return {
      kind: 'tap',
      target: parseSemanticTarget(a.target),
      ...(a.x !== undefined ? { x: a.x, y: a.y } : {}),
      ...(a.fallback !== undefined ? { fallback: { x: a.fallback.x, y: a.fallback.y } } : {}),
      ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
    };
  }
  if (a.kind === 'tap' && (typeof a.nodeId === 'string' || (point(a.x) && point(a.y))))
    return {
      kind: a.kind,
      ...(typeof a.nodeId === 'string' ? { nodeId: a.nodeId } : { x: a.x, y: a.y }),
      ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
    };
  if (
    a.kind === 'text' &&
    typeof a.text === 'string' &&
    a.text.length <= 4000 &&
    typeof a.nodeId === 'string'
  )
    return { kind: a.kind, text: a.text, nodeId: a.nodeId };
  if (a.kind === 'key' && FIXED_KEYS.includes(a.key)) return { kind: a.kind, key: a.key };
  if (
    a.kind === 'long_press' &&
    (typeof a.nodeId === 'string' || (point(a.x) && point(a.y))) &&
    (a.coordinateSpace === undefined ||
      ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
  ) {
    const rawDuration =
      freeRoam && a.duration === undefined
        ? 800
        : freeRoam && typeof a.duration === 'number' && Number.isFinite(a.duration)
          ? Math.round(a.duration)
          : a.duration;
    if (Number.isInteger(rawDuration) && rawDuration >= 500 && rawDuration <= 3000) {
      return {
        kind: a.kind,
        ...(typeof a.nodeId === 'string' ? { nodeId: a.nodeId } : { x: a.x, y: a.y }),
        ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
        duration: rawDuration,
      };
    }
  }
  if (
    a.kind === 'swipe' &&
    [a.x1, a.y1, a.x2, a.y2].every(point) &&
    (a.coordinateSpace === undefined ||
      ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace))
  ) {
    const rawDuration =
      freeRoam && a.duration === undefined
        ? 350
        : freeRoam && typeof a.duration === 'number' && Number.isFinite(a.duration)
          ? Math.round(a.duration)
          : a.duration;
    if (Number.isInteger(rawDuration) && rawDuration >= 100 && rawDuration <= 3000) {
      return {
        kind: a.kind,
        x1: a.x1,
        y1: a.y1,
        x2: a.x2,
        y2: a.y2,
        duration: rawDuration,
        ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
      };
    }
  }
  if (
    a.kind === 'gesture' &&
    Array.isArray(a.points) &&
    a.points.length >= 2 &&
    a.points.length <= 12 &&
    a.points.every((p: any) => p && point(p.x) && point(p.y)) &&
    (a.coordinateSpace === undefined ||
      ['device-px', 'image-px', 'normalized-1000'].includes(a.coordinateSpace)) &&
    Number.isInteger(a.duration) &&
    a.duration >= 100 &&
    a.duration <= 3000
  )
    return {
      kind: a.kind,
      points: a.points.map((p: any) => ({ x: p.x, y: p.y })),
      duration: a.duration,
      ...(a.coordinateSpace !== undefined ? { coordinateSpace: a.coordinateSpace } : {}),
    };
  throw new Error('动作参数格式不正确');
}
