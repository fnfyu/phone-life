import type { Action, Config, SocialQuietHours } from './types.js';

export const CHAT_PACKAGES = new Set(['com.tencent.mobileqq', 'com.tencent.mm']);

export interface SocialPolicyStatus {
  quiet: boolean;
  quietHours: SocialQuietHours;
  quietRemainingMs: number;
  cooldownRemainingMs: number;
  hourlyCount: number;
  hourlyLimit: number;
  canSend: boolean;
  lastSocialActionAt: string | null;
}

const clockMinutes = (value: string): number => {
  if (typeof value !== 'string') return Number.NaN;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return Number.NaN;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return Number.NaN;
  return hours * 60 + minutes;
};

/** Local-time social quiet hours. The end is exclusive and overnight ranges wrap midnight. */
export function isSocialQuietHours(quietHours: SocialQuietHours, at = new Date()): boolean {
  if (!quietHours.enabled) return false;
  const now = at.getHours() * 60 + at.getMinutes();
  const start = clockMinutes(quietHours.start);
  const end = clockMinutes(quietHours.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start === end) return false;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** Milliseconds until the configured quiet period ends, or zero when it is not active. */
export function socialQuietRemainingMs(quietHours: SocialQuietHours, at = new Date()): number {
  if (!isSocialQuietHours(quietHours, at)) return 0;
  const now = at.getHours() * 60 + at.getMinutes() + at.getSeconds() / 60;
  const end = clockMinutes(quietHours.end);
  let minutes = end - now;
  if (minutes <= 0) minutes += 24 * 60;
  return Math.max(1, Math.round(minutes * 60_000));
}

export function isChatPackage(packageName: string | undefined): boolean {
  return !!packageName && CHAT_PACKAGES.has(packageName);
}

/** Only an actual semantic send or share is a social action; composing a draft is not a reply. */
export function isSocialComposeAction(action: Action, packageName: string | undefined): boolean {
  if (action.kind === 'asset_share' || action.kind === 'voice_message') return true;
  if (action.kind === 'compose_text' && action.send === true && isChatPackage(packageName))
    return true;
  return action.kind === 'send_chat' && isChatPackage(packageName);
}

/** Actions which actually attempt an outgoing message/share and start the social cooldown. */
export function isSocialSendAction(action: Action, packageName: string | undefined): boolean {
  return isSocialComposeAction(action, packageName);
}

export function socialPolicyStatus(
  config: Pick<Config, 'socialQuietHours' | 'socialCooldownSeconds' | 'socialHourlyLimit' | 'freeRoam'>,
  lastSocialActionAt?: string | null,
  recentSendCount = 0,
  at = new Date(),
): SocialPolicyStatus {
  if (config.freeRoam) return { quiet:false, quietHours:{...config.socialQuietHours,enabled:false}, quietRemainingMs:0, cooldownRemainingMs:0, hourlyCount:recentSendCount, hourlyLimit:Number.MAX_SAFE_INTEGER, canSend:true, lastSocialActionAt:lastSocialActionAt??null };
  const quiet = isSocialQuietHours(config.socialQuietHours, at);
  const quietRemainingMs = socialQuietRemainingMs(config.socialQuietHours, at);
  const last = lastSocialActionAt ? Date.parse(lastSocialActionAt) : NaN;
  const cooldownSeconds =
    typeof config.socialCooldownSeconds === 'number' && Number.isFinite(config.socialCooldownSeconds)
      ? Math.max(0, config.socialCooldownSeconds)
      : 0;
  const cooldownRemainingMs = Number.isFinite(last)
    ? Math.max(0, last + cooldownSeconds * 1000 - at.getTime())
    : 0;
  const hourlyCount = Number.isFinite(recentSendCount) ? Math.max(0, Math.floor(recentSendCount)) : 0;
  const hourlyLimit =
    typeof config.socialHourlyLimit === 'number' && Number.isFinite(config.socialHourlyLimit)
      ? Math.max(0, Math.floor(config.socialHourlyLimit))
      : 0;
  return {
    quiet,
    quietHours: { ...config.socialQuietHours },
    quietRemainingMs,
    cooldownRemainingMs,
    hourlyCount,
    hourlyLimit,
    canSend: !quiet && cooldownRemainingMs <= 0 && hourlyCount < hourlyLimit,
    lastSocialActionAt: Number.isFinite(last) ? lastSocialActionAt! : null,
  };
}

export function socialBlockReason(
  config: Pick<Config, 'socialQuietHours' | 'socialCooldownSeconds' | 'socialHourlyLimit' | 'freeRoam'>,
  action: Action,
  packageName: string | undefined,
  lastSocialActionAt?: string | null,
  recentSendCount = 0,
  at = new Date(),
): { reason: string; retryAfterMs: number; kind: 'quiet-hours' | 'cooldown' | 'hourly-limit' } | undefined {
  if (!isSocialComposeAction(action, packageName)||config.freeRoam) return undefined;
  const status = socialPolicyStatus(config, lastSocialActionAt, recentSendCount, at);
  if (status.quiet) return { reason: `社交静默时段 ${status.quietHours.start}–${status.quietHours.end}，保留消息线索但暂不发送回复`, retryAfterMs: status.quietRemainingMs, kind: 'quiet-hours' };
  if (status.cooldownRemainingMs > 0) return { reason: '社交发言仍在冷却期，避免连续刷屏或重复发送', retryAfterMs: status.cooldownRemainingMs, kind: 'cooldown' };
  if (status.hourlyCount >= status.hourlyLimit) return { reason: `最近一小时已达到社交发言上限 ${status.hourlyLimit} 次，暂不继续发送`, retryAfterMs: 60_000, kind: 'hourly-limit' };
  return undefined;
}
