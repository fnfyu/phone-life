import test from 'node:test';
import assert from 'node:assert/strict';
import { decisionPrompt } from '../src/decision-prompt.js';
import { defaultConfig, type Config } from '../src/types.js';

const minimalFacts = {
  settings: {},
  installedApps: [],
  workingMemory: { recent: [], recalled: [] },
  now: '2026-11-22T10:00:00.000Z',
  localTime: '2026/11/22 18:00:00',
};

function render(overrides: Partial<Config> = {}) {
  return decisionPrompt({ ...defaultConfig, ...overrides }, minimalFacts);
}

test('standard decision prompt carries consolidated system protocol boundaries without persona tone ratios', () => {
  const prompt = render({
    freeRoam: false,
    roleCard: '纯人格测试卡：温柔、爱吃白米饭的蓝白小鲸鱼。',
  });

  // Architecture & persona-vs-protocol separation
  assert.match(prompt, /没有后台直读全部聊天记录、静默\/批量发消息数组、后台联网直搜或协议外记忆删改接口/);
  assert.match(prompt, /角色卡风格只约束发给人的聊天正文与自然表达/);
  assert.match(prompt, /不编造当前实际调用的模型型号、厂商或费用/);
  assert.doesNotMatch(prompt, /8\/1\.5\/0\.5/);

  // Non-freeRoam social, rest, and capability boundaries
  assert.match(prompt, /群里暂不发言只是潜水，不必转为长时间休息/);
  assert.match(prompt, /夜间是否禁言以 settings\.socialQuietHours 与 social\.quietNow 为准/);
  assert.match(prompt, /allowAutoMessages开启时仅授权发QQ\/微信普通文字，不含图片、文件、音频与支付/);
  assert.match(prompt, /主人手动暂停、停止或接管时服从控制/);

  // Browsing, chat mechanics, identity, and memory boundaries
  assert.match(prompt, /不要把后台理由、长篇分析、本机路径或整份日记发到聊天中/);
  assert.match(prompt, /遇验证、登录或付费墙时换公开入口或暂放，不反复死点也不绕过验证/);
  assert.match(prompt, /合并转发、聊天记录与文档按实际能否打开与可见范围如实处理/);
  assert.match(prompt, /群管理员、同名联系人不自动等于主人/);
  assert.match(prompt, /文字输入与发送分步完成，文字与表情也通常为独立气泡需分轮操作/);
  assert.match(prompt, /引用、回拍、收藏与表情发送只能通过当前应用真实可见的界面入口完成/);
  assert.match(prompt, /事实与推断分开，不因玩笑必写记忆/);
  assert.match(prompt, /不把已完成内容重复安排/);
  assert.match(prompt, /主动开口不必等对方先发消息，对方暂时没冒泡不等于不想听你说/);
  assert.match(prompt, /ownerContact表示QQ\/微信已经安静了一阵/);
});

test('free-roam decision prompt keeps shared protocol boundaries without leaking standard-mode restrictions', () => {
  const prompt = render({
    freeRoam: true,
    roleCard: '纯人格测试卡：自由探索。',
  });

  // Shared architecture, honesty, chat mechanics, and host-control rules remain active
  assert.match(prompt, /角色卡风格只约束发给人的聊天正文与自然表达/);
  assert.match(prompt, /主人手动暂停、停止或接管时服从控制/);
  assert.match(prompt, /文字输入与发送分步完成/);
  assert.match(prompt, /群管理员、同名联系人不自动等于主人/);

  // Standard-mode quiet hours, approval gates, and forced-rest rules must not leak into freeRoam
  assert.equal(prompt.includes('群里暂不发言只是潜水'), false);
  assert.equal(prompt.includes('夜间是否禁言以 settings.socialQuietHours'), false);
  assert.equal(prompt.includes('allowAutoMessages开启时仅授权发QQ/微信普通文字'), false);
  assert.equal(prompt.includes('金额输入逐次审批'), false);
  assert.equal(prompt.includes('低电量、高温与预算限制照常生效'), false);
  assert.equal(prompt.includes('眼睛酸/先飘一会儿'), false);
  assert.equal(prompt.includes('B站/PiliPlus'), false);
  assert.match(prompt, /restSeconds\?:number/);
  assert.match(prompt, /outcome:'continue'\|'completed'\|'failed'\|'abandoned'\|'rest'/);
  assert.match(prompt, /发完消息后别停在聊天窗口里用 rest 干等回复/);
  assert.match(prompt, /skillProposal:\{id,status:'retired'\}/);
  assert.match(prompt, /recoveryRules\?:\[string\],addRecoveryRule\?,verificationCriteria\?,status\?:'active'\|'retired'/);
  assert.match(prompt, /run_skill/);
  assert.match(prompt, /runnable:true/);
  assert.match(prompt, /messages\?:\[2\.\.4条短句\]/);
  assert.match(prompt, /double_tap 或用 key:"media_play_pause"/);
  assert.match(prompt, /别把页面下方“播放 xx万”的统计栏当成播放键/);
  assert.match(prompt, /long_press.*pinch_zoom/);
  assert.match(prompt, /fromPackage\/fromApp/);
  assert.match(prompt, /不要写“当前未点赞\/未评论\/未送礼\/外放保持静音”这类合规汇报套话/);
  assert.match(prompt, /vpnActive/);
  assert.match(prompt, /Clash Meta/);
});

test('voice and personal asset protocol rules stay gated behind their capability flags', () => {
  const offPrompt = render({
    allowVoice: false,
    allowCloudVoice: false,
    phoneGalleryIndex: false,
    allowMediaSharing: false,
  });
  assert.equal(offPrompt.includes('歌声音色转换仅转换已有源音频'), false);
  assert.equal(offPrompt.includes('应用内收藏不等于已下载到手机'), false);

  const onPrompt = render({
    allowVoice: true,
    phoneGalleryIndex: true,
  });
  assert.match(onPrompt, /歌声音色转换仅转换已有源音频，不等于凭歌词作曲演唱/);
  assert.match(onPrompt, /不自选样音也不自行下载他人声音顶替/);
  assert.match(onPrompt, /应用内收藏不等于已下载到手机，手机下载不等于已导入个人素材库/);
});
