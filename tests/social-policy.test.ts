import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultConfig, validateConfig } from '../src/types.js';
import { isSocialQuietHours, socialBlockReason, socialPolicyStatus } from '../src/social-policy.js';
import { Store } from '../src/store.js';

const quiet = { enabled: true, start: '00:00', end: '08:00' } as const;
const send = { kind: 'send_chat', conversationId: 'chat-1', expectedText: '你好' } as const;

 test('old configs get an explicit disabled 00:00–08:00 social draft', () => {
  const legacy: any = structuredClone(defaultConfig);
  delete legacy.socialQuietHours;
  delete legacy.socialCooldownSeconds;
  delete legacy.socialHourlyLimit;
  const normalized = validateConfig(legacy);
  assert.deepEqual(normalized.socialQuietHours, { enabled: false, start: '00:00', end: '08:00' });
  assert.equal(normalized.socialCooldownSeconds, 60);
  assert.equal(normalized.socialHourlyLimit, 12);
  assert.throws(() => validateConfig({ ...legacy, socialHourlyLimit: 0 }), /社交小时限频/);
  assert.throws(() => validateConfig({ ...legacy, socialQuietHours: { enabled: true, start: '08:00', end: '08:00' } }), /社交静默/);
 });

test('social quiet hours support normal and overnight local-time windows', () => {
  assert.equal(isSocialQuietHours(quiet, new Date(2026, 0, 1, 0, 0)), true);
  assert.equal(isSocialQuietHours(quiet, new Date(2026, 0, 1, 7, 59)), true);
  assert.equal(isSocialQuietHours(quiet, new Date(2026, 0, 1, 8, 0)), false);
  const overnight = { enabled: true, start: '23:00', end: '07:00' };
  assert.equal(isSocialQuietHours(overnight, new Date(2026, 0, 1, 23, 30)), true);
  assert.equal(isSocialQuietHours(overnight, new Date(2026, 0, 2, 6, 59)), true);
  assert.equal(isSocialQuietHours(overnight, new Date(2026, 0, 2, 7, 0)), false);
 });

test('cooldown and one-hour social limit are shared across chat applications', () => {
  const config = { ...defaultConfig, socialQuietHours: { enabled: false, start: '00:00', end: '08:00' }, socialCooldownSeconds: 60, socialHourlyLimit: 2 };
  const now = new Date(2026, 0, 1, 12, 0, 30);
  const cooldown = socialPolicyStatus(config, new Date(now.getTime() - 30_000).toISOString(), 0, now);
  assert.equal(cooldown.canSend, false);
  assert.equal(socialBlockReason(config, send, 'com.tencent.mm', cooldown.lastSocialActionAt, 0, now)?.kind, 'cooldown');
  const limited = socialPolicyStatus(config, null, 2, now);
  assert.equal(limited.canSend, false);
  assert.equal(socialBlockReason(config, send, 'com.tencent.mobileqq', null, 2, now)?.kind, 'hourly-limit');
  assert.equal(socialPolicyStatus(config, null, 1, now).canSend, true);
 });

test('quiet blocks sending but does not change notification/event storage', () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-life-social-'));
  const store = new Store(directory);
  try {
   const config = { ...defaultConfig, socialQuietHours: quiet, socialHourlyLimit: 12 };
   const now = new Date(2026, 0, 1, 2, 0);
   assert.equal(socialBlockReason(config, send, 'com.tencent.mm', null, 0, now)?.kind, 'quiet-hours');
   const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
   store.event('social-send-accepted', { actionKind: 'send_chat' }, null, 'com.tencent.mm');
   store.event('social-send-accepted', { actionKind: 'send_chat' }, null, 'com.tencent.mobileqq');
   store.event('social-send-attempted', { actionKind: 'send_chat', outcome: 'unknown' }, null, 'com.tencent.mm');
   assert.equal(store.socialSendCount(since), 3);
  } finally {
   store.close();
   rmSync(directory, { recursive: true, force: true });
  }
 });
