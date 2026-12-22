import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';

test('legacy QQ-title and WeChat-notification settings are removed during config migration', () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-life-config-migration-'));
  const store = new Store(directory);
  try {
    store.set('config', {
      ...store.config(),
      messagingTarget: 'Old QQ title',
      notifications: { approvals: true, errors: true, dailySummary: true, quietStart: 23, quietEnd: 8 },
    });
    const migrated = store.config() as any;
    assert.equal('messagingTarget' in migrated, false);
    assert.equal('notifications' in migrated, false);
    store.saveConfig(migrated);
    assert.equal('notifications' in store.config(), false);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
