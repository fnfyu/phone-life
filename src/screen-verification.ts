import type { Action, Observation } from './types.js';
import type { TargetResolution } from './screen-types.js';
const normalize = (v: string) => v.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
const highEffect =
  /发送|分享|删除|卸载|安装|支付|付款|转账|购买|授权|允许|验证码|密码|\bsend\b|share|delete|uninstall|install|pay(?:ment)?|purchase|authorize|permission/i;
export interface UiVerification {
  verified: true;
  kind: 'destination-state' | 'visible-text' | 'node-state';
  scope: 'navigation-only' | 'ui-only';
  detail: string;
  observationId: string;
  source: 'system' | 'accessibility' | 'uiautomator' | 'portal' | 'ocr';
  deliveryVerified: false;
  goalAchieved: false;
}
/** Expected postcondition evidence, not a general-purpose success classifier.
 * High-side-effect clicks cannot become verified from a generic text/state echo. */
export function verifyScreenTarget(
  target: TargetResolution | undefined,
  action: Action,
  before: Observation,
  after: Observation,
  result: unknown,
): UiVerification | undefined {
  const s = after.screen,
    r = result as any;
  if (
    action.kind === 'launch' &&
    s?.current &&
    !s.protection.secureWindow &&
    !after.sensitive &&
    after.serial === before.serial &&
    r?.acknowledged &&
    before.package !== action.package &&
    after.package === action.package
  ) {
    return {
      verified: true,
      kind: 'destination-state',
      scope: 'navigation-only',
      detail: '目标应用前台已核验：' + action.package,
      observationId: s.observationId,
      source: 'system',
      deliveryVerified: false,
      goalAchieved: false,
    };
  }
  const intent = target?.intent ?? (action.kind === 'tap' ? action.target : undefined),
    expected = intent?.expected;
  if (
    !intent ||
    !expected ||
    action.kind !== 'tap' ||
    !s?.current ||
    s.protection.secureWindow ||
    after.sensitive ||
    after.serial !== (target?.deviceId ?? before.serial) ||
    !r?.acknowledged
  )
    return;
  const base = {
    verified: true as const,
    observationId: s.observationId,
    deliveryVerified: false as const,
    goalAchieved: false as const,
  };
  if (
    expected.kind === 'package' &&
    before.package !== expected.value &&
    after.package === expected.value
  )
    return {
      ...base,
      kind: 'destination-state',
      scope: 'navigation-only',
      detail: '目标应用前台已核验：' + expected.value,
      source: 'system',
    };
  if (
    expected.kind === 'activity' &&
    !!before.screen?.activity &&
    before.screen.activity !== expected.value &&
    s.activity === expected.value
  )
    return {
      ...base,
      kind: 'destination-state',
      scope: 'navigation-only',
      detail: '目标活动窗口已核验：' + expected.value,
      source: 'system',
    };
  if (highEffect.test(intent.description + ' ' + (target?.candidate?.labels ?? []).join(' ')))
    return;
  if (
    expected.kind === 'node-state' &&
    expected.resourceId &&
    expected.property &&
    typeof expected.state === 'boolean'
  ) {
    const a = before.ui.filter((n) => n.resourceId === expected.resourceId),
      b = after.ui.filter(
        (n) => n.resourceId === expected.resourceId && !n.password && n.visible !== false,
      );
    if (
      a.length === 1 &&
      b.length === 1 &&
      a[0][expected.property] !== expected.state &&
      b[0][expected.property] === expected.state
    )
      return {
        ...base,
        kind: 'node-state',
        scope: 'ui-only',
        detail: `目标控件 ${expected.resourceId} 的 ${expected.property} 已回读为 ${expected.state}`,
        source: s.tree.source === 'none' ? 'uiautomator' : s.tree.source,
      };
  }
  if (expected.kind === 'visible-text') {
    if (/正在播放|播放中|\bplaying\b/i.test(expected.value)) return;
    const nativeBefore =
      before.screen?.current === true && before.screen.tree.status === 'complete';
    const priorOcr = before.ocr;
    const ocrBefore =
      priorOcr?.status === 'ok' &&
      priorOcr.observationId === before.screen?.observationId &&
      priorOcr.screenshotId === before.screen?.image?.id;
    if (!nativeBefore && !ocrBefore) return;
    const value = normalize(expected.value);
    const visible = (o: Observation) =>
      o.ui
        .filter(
          (n) =>
            !n.password &&
            !n.editable &&
            n.visible !== false &&
            !/subtitle|caption|danmaku|lyric|timer|progress/i.test(n.resourceId),
        )
        .map((n) => normalize(n.text || n.description));
    if (value && !visible(before).includes(value) && visible(after).includes(value))
      return {
        ...base,
        kind: 'visible-text',
        scope: 'ui-only',
        detail: '当前界面新出现预期文字：' + expected.value,
        source: s.tree.source === 'none' ? 'uiautomator' : s.tree.source,
      };
    const ocr = after.ocr,
      old = before.ocr;
    if (
      value &&
      ocr?.status === 'ok' &&
      ocr.observationId === s.observationId &&
      ocr.screenshotId === s.image?.id &&
      !visible(before).includes(value) &&
      !old?.textTargets.some((t) => normalize(t.text) === value) &&
      ocr.textTargets.some((t) => t.confidence >= 80 && normalize(t.text) === value)
    )
      return {
        ...base,
        kind: 'visible-text',
        scope: 'ui-only',
        detail: '当前截图 OCR 新读到预期文字：' + expected.value,
        source: 'ocr',
      };
  }
}
