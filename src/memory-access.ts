import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Store } from './store.js';
import { memoryMethods } from './memory-management.js';
export type MemoryScope = 'read' | 'write' | 'delete';
export class MemoryAccess {
  constructor(private readonly store: Store) {
    store.db
      .exec(`CREATE TABLE IF NOT EXISTS memory_access_grants(id TEXT PRIMARY KEY,name TEXT NOT NULL,tokenHash TEXT UNIQUE NOT NULL,scopes TEXT NOT NULL,createdAt TEXT NOT NULL,expiresAt TEXT NOT NULL,revokedAt TEXT);
  CREATE TABLE IF NOT EXISTS memory_access_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,grantId TEXT NOT NULL,method TEXT NOT NULL,at TEXT NOT NULL,ok INTEGER NOT NULL);`);
  }
  list() {
    return (
      this.store.db
        .prepare(
          'SELECT id,name,scopes,createdAt,expiresAt,revokedAt FROM memory_access_grants ORDER BY createdAt DESC',
        )
        .all() as any[]
    ).map((row) => ({ ...row, scopes: JSON.parse(row.scopes) }));
  }
  create(name: unknown, scopes: unknown, days: unknown = 7) {
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 120 ||
      !Array.isArray(scopes) ||
      !scopes.includes('read') ||
      scopes.some((scope) => !['read', 'write', 'delete'].includes(scope)) ||
      !Number.isInteger(days) ||
      Number(days) < 1 ||
      Number(days) > 365
    )
      throw Error('记忆访问授权参数无效');
    const token = 'plm_' + randomBytes(32).toString('hex'),
      id = randomUUID(),
      now = new Date(),
      expires = new Date(now.getTime() + Number(days) * 86400000);
    this.store.db
      .prepare('INSERT INTO memory_access_grants VALUES(?,?,?,?,?,?,NULL)')
      .run(
        id,
        name.trim(),
        createHash('sha256').update(token).digest('hex'),
        JSON.stringify([...new Set(scopes)]),
        now.toISOString(),
        expires.toISOString(),
      );
    return { id, token, scopes, expiresAt: expires.toISOString() };
  }
  revoke(id: unknown) {
    if (
      typeof id !== 'string' ||
      !this.store.db.prepare('SELECT 1 FROM memory_access_grants WHERE id=?').get(id)
    )
      throw Error('授权不存在');
    this.store.db
      .prepare('UPDATE memory_access_grants SET revokedAt=? WHERE id=?')
      .run(new Date().toISOString(), id);
    return { revoked: true };
  }
  authorize(token: unknown, method: string) {
    if (typeof token !== 'string' || !/^plm_[a-f0-9]{64}$/.test(token))
      throw Error('需要有效的记忆访问令牌');
    const grant = this.store.db
      .prepare('SELECT * FROM memory_access_grants WHERE tokenHash=?')
      .get(createHash('sha256').update(token).digest('hex')) as
      { id: string; scopes: string; expiresAt: string; revokedAt: string | null } | undefined;
    if (!grant || grant.revokedAt || Date.parse(grant.expiresAt) <= Date.now())
      throw Error('记忆访问授权已失效');
    const scopes = JSON.parse(grant.scopes) as MemoryScope[],
      required = method === 'memory-capabilities' ? 'read' : memoryMethods[method];
    if (!required || !scopes.includes(required)) throw Error('此授权不允许该记忆操作');
    return { id: grant.id, scopes };
  }
  audit(grantId: string, method: string, ok: boolean) {
    this.store.db
      .prepare('INSERT INTO memory_access_audit(grantId,method,at,ok) VALUES(?,?,?,?)')
      .run(grantId, method, new Date().toISOString(), ok ? 1 : 0);
  }
}
