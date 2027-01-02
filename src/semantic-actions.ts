import { isVerifiedExistingDraft } from './execution-progress.js';
import type { DevicePort } from './runtime-ports.js';
import type { Store } from './store.js';
import type { Action, Observation } from './types.js';

export async function performSemanticAction(
  {
    store,
    device,
    observation,
    onReason,
  }: {
    store: Store;
    device: DevicePort;
    observation: Observation | null;
    onReason: (reason: string) => void;
  },
  action: Extract<Action, { kind: 'text' | 'compose_text' | 'send_chat' }>,
  signal: AbortSignal,
) {
  if (
    (action.kind === 'text' || action.kind === 'compose_text') &&
    device.semanticInput &&
    (store.config().freeRoam ||
      ['com.tencent.mm', 'com.tencent.mobileqq'].includes(observation?.package ?? ''))
  ) {
    const current = observation;
    if (!current)
      throw Object.assign(new Error('输入需要新的界面证据'), {
        code: 'INPUT_VISUAL_PROOF_REQUIRED',
        dispatched: false,
      });
    let resolvedNodeId = action.nodeId;
    // 在 QQ/微信聊天页未传 nodeId/focus 且当前无聚焦输入框时，若存在唯一底栏聊天编辑框，自动补齐 nodeId 避免盲写失败
    if (
      action.kind === 'compose_text' &&
      !resolvedNodeId &&
      !action.focus &&
      ['com.tencent.mm', 'com.tencent.mobileqq'].includes(current.package)
    ) {
      const hasFocusedEditor = current.ui.some(
        (n) => (!n.package || n.package === current.package) && n.editable && n.focused && !n.password,
      );
      if (!hasFocusedEditor) {
        const candidates = current.ui.filter(
          (n) =>
            (!n.package || n.package === current.package) &&
            n.editable &&
            !n.password &&
            n.visible !== false &&
            n.bounds[1] > current.height * 0.45 &&
            !/search|搜索/i.test(`${n.resourceId} ${n.description} ${n.text}`),
        );
        if (candidates.length === 1) resolvedNodeId = candidates[0].id;
      }
    }
    const freeRoam = store.config().freeRoam === true;
    const request =
      action.kind === 'text'
        ? { text: action.text, ...(action.nodeId ? { nodeId: action.nodeId } : {}) }
        : {
            text: action.text,
            ...(freeRoam
              ? action.focus
                ? { focus: action.focus }
                : resolvedNodeId
                  ? { nodeId: resolvedNodeId }
                  : {}
              : resolvedNodeId
                ? { nodeId: resolvedNodeId }
                : action.focus
                  ? { focus: action.focus }
                  : {}),
          };
    const result: any = await device.semanticInput(
      {
        ...request,
        ...(store.config().freeRoam
          ? { freeRoam: true }
          : { expectedPackage: current.package, expectedFingerprint: current.fingerprint }),
      },
      signal,
    );
    const resultExecution =
      result?.execution && typeof result.execution === 'object' ? result.execution : {};
    const controlledNoDispatch = [
      'already-present',
      'draft-conflict',
      'needs-draft-proof',
      'ime-probe-unavailable',
      'portal-ime-unavailable',
      'input-not-dispatched',
      'ambiguous-target',
      'not-an-editor',
      'focus-outside-screen',
    ];
    if (
      !isVerifiedExistingDraft(result) &&
      result?.dispatched === false &&
      resultExecution.textAttempted !== true &&
      controlledNoDispatch.includes(result?.status)
    )
      return result;
    if (
      !isVerifiedExistingDraft(result) &&
      [
        'needs-focus',
        'needs_focus',
        'needs-visual-proof',
        'needs_visual_proof',
        'needs-ime-focus',
        'not_focused',
      ].includes(result?.status)
    )
      throw Object.assign(new Error('输入尚未派发，需要重新观察并聚焦正确输入框'), {
        code:
          result?.status?.includes('visual') || result?.status === 'needs-ime-focus'
            ? 'INPUT_VISUAL_PROOF_REQUIRED'
            : 'INPUT_NOT_FOCUSED',
        dispatched: false,
      });
    return result;
  }
  if (
    action.kind === 'text' &&
    ['com.tencent.mm', 'com.tencent.mobileqq'].includes(observation?.package ?? '')
  )
    throw Object.assign(new Error('QQ/微信需要语义输入桥接；未尝试旧式文字派发'), {
      code: 'INPUT_SEMANTIC_ADAPTER_UNAVAILABLE',
      dispatched: false,
    });
  if (action.kind === 'compose_text') {
    if (['com.tencent.mm', 'com.tencent.mobileqq'].includes(observation?.package ?? ''))
      throw Object.assign(new Error('QQ/微信需要语义输入桥接；未尝试旧式文字派发'), {
        code: 'INPUT_SEMANTIC_ADAPTER_UNAVAILABLE',
        dispatched: false,
      });
    if (action.nodeId)
      return device.execute({ kind: 'text', nodeId: action.nodeId, text: action.text }, signal);
    throw Object.assign(new Error('当前应用不支持语义聚焦写入；请先定位普通编辑框'), {
      code: 'INPUT_FOCUS_REQUIRED',
      dispatched: false,
    });
  }
  if (action.kind === 'send_chat') {
    const freeSend = store.config().freeRoam;
    if (freeSend) {
      const current = observation;
      if (!current || !device.semanticSend)
        throw Object.assign(new Error('当前发送适配不可用，尚未派发'), {
          code: 'SEND_ADAPTER_UNAVAILABLE',
          dispatched: false,
        });
      const result: any = await device.semanticSend(
        {
          expectedPackage: current.package,
          ...(action.expectedText !== undefined ? { expectedText: action.expectedText } : {}),
          ...(action.focus
            ? { focus: action.focus }
            : action.nodeId
              ? { nodeId: action.nodeId }
              : {}),
          freeRoam: true,
        },
        signal,
      );
      if (result?.dispatched === false) {
        const status = typeof result?.status === 'string' ? result.status : 'not-dispatched';
        onReason(
          status === 'needs-send-target'
            ? '未自动定位到发送按钮，本次未派发'
            : '本次发送未派发',
        );
        store.set('lastInputHint', {
          at: new Date().toISOString(),
          until: new Date(Date.now() + 600000).toISOString(),
          kind: 'send',
          status,
        });
      }
      return { ...result, sendUiVisible: false, deliveryVerified: false };
    }
    const current = observation,
      chatPackages = ['com.tencent.mm', 'com.tencent.mobileqq'];
    if (!current || !chatPackages.includes(current.package) || !device.semanticSend)
      throw Object.assign(new Error('当前界面没有可核验的聊天发送适配'), {
        code: 'SEND_VISUAL_PROOF_REQUIRED',
        dispatched: false,
      });
    const channel = current.package === 'com.tencent.mm' ? 'wechat' : 'qq';
    const currentId = store.get<string>(channel + 'CurrentConversationId');
    const conversation = store
      .conversations()
      .find((x) => x.id === action.conversationId && x.channel === channel);
    if (currentId !== action.conversationId || !conversation)
      throw Object.assign(new Error('会话身份或当前聊天范围已变化；未派发发送'), {
        code: 'CHAT_SCOPE_CHANGED',
        dispatched: false,
      });
    const verifiedAccount =
      conversation?.kind === 'contact' &&
      conversation?.identityConfidence === 'verified' &&
      conversation?.identityEvidence?.some(
        (e) => e.source === 'ui-account' && e.fingerprint === current.fingerprint,
      );
    if (!freeSend && !verifiedAccount)
      throw Object.assign(new Error('当前截图没有独立可见的联系人账号证据；临时标题身份不可发送'), {
        code: 'CHAT_RECIPIENT_UNVERIFIED',
        dispatched: false,
      });
    const observed = Date.parse(current.observedAt);
    if (
      !freeSend &&
      (!Number.isFinite(observed) || Date.now() - observed > 30000 || observed > Date.now() + 5000)
    )
      throw Object.assign(new Error('聊天屏幕证据过期；未派发发送'), {
        code: 'SEND_VISUAL_PROOF_REQUIRED',
        dispatched: false,
      });
    const result: any = await device.semanticSend(
      {
        expectedPackage: current.package,
        expectedConversationTitle: conversation?.title ?? '',
        expectedText: action.expectedText,
        expectedFingerprint: current.fingerprint,
      },
      signal,
    );
    if (
      result?.dispatched === false ||
      [
        'needs-recipient-proof',
        'needs-draft-proof',
        'needs-visual-proof',
        'not-dispatched',
      ].includes(result?.status)
    )
      throw Object.assign(new Error('收件人、草稿或发送控件未能核实；不重试'), {
        code: 'SEND_VISUAL_PROOF_REQUIRED',
        dispatched: false,
      });
    const sendUiVisible =
      result?.status === 'send-visible' &&
      result?.execution?.sendAcknowledged === true &&
      result?.execution?.verified === true;
    return { ...result, sendUiVisible, deliveryVerified: false };
  }
  return device.execute(action, signal);
}
