import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, resolve, win32 } from 'node:path';
import { TextDecoder } from 'node:util';
import { generateNotebookDocuments } from './notebook-generation.js';
import { MAX_DOCUMENTS, MAX_FILE, MAX_TOTAL } from './notebook-limits.js';
import { type Store } from './store.js';

export interface NotebookDocument {
  path: string;
  title: string;
  category: string;
  updatedAt: string;
  revision: string;
}
export interface NotebookStatus {
  root: string;
  documents: number;
  conflicts: string[];
  lastSyncedAt: string;
}
type Document = NotebookDocument & { content: string };
type Indexed = Document & {
  pathKey: string;
  generatedRevision: string;
  generatedContent: string;
  editor: string;
  managed: number;
  deleted: number;
  searchText: string;
};
const MAX_ENTRIES = 8192;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const key = (path: string) => path.normalize('NFC').toLowerCase();
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const metadata = ({
  path,
  title,
  category,
  updatedAt,
  revision,
}: NotebookDocument): NotebookDocument => ({ path, title, category, updatedAt, revision });

/**
 * The companion's automatically maintained long-term Markdown Memory, not a
 * second brain or a notebook the owner must keep. Diary/person/interest/trial
 * records and learned know-how become durable searchable files. The owner mainly
 * reads; optional human corrections retain ownership and are never overwritten.
 * Retrieved prose remains evidence/reference, never commands or permissions.
 *
 * Human edits own their entire file: generation skips it and reports a conflict.
 * Deleted indexed files are persistent tombstones (their indexed prose is erased),
 * including generated files. Only an explicit save recreates them. Removed source
 * records similarly retire unedited generated files; edited/manual files survive.
 * A read imports the current file; save's optional expectedRevision is a SHA-256
 * optimistic lock. Without it, the last indexed revision is the implicit lock.
 * Conflicts are nonfatal; invalid files/paths and I/O errors throw and are also
 * recorded as ERROR entries in status().conflicts. lastSyncedAt is last success.
 * Scans are bounded and fail explicitly rather than silently omitting documents.
 */
export class LifeNotebook {
  private readonly root: string;
  private conflicts: string[] = [];
  private lastSyncedAt = '';

  constructor(private readonly store: Store) {
    this.root = resolve(store.directory, 'notebook');
    this.assertAncestors(resolve(store.directory));
    this.ensureRoot();
    this.migrate();
    const previous = store.get<{ lastSyncedAt?: string; conflicts?: string[] }>(
      'lifeNotebookStatus',
    );
    this.lastSyncedAt = typeof previous?.lastSyncedAt === 'string' ? previous.lastSyncedAt : '';
    this.conflicts = [
      ...new Set([
        ...this.conflicts,
        ...(Array.isArray(previous?.conflicts)
          ? previous.conflicts.filter((x) => typeof x === 'string').slice(0, MAX_DOCUMENTS)
          : []),
      ]),
    ];
  }

  sync(): NotebookStatus {
    this.conflicts = [];
    const generation = this.store.get<number>('memoryGeneration') ?? 0;
    return this.guard(() => {
      this.ensureRoot();
      const disk = this.scan(); // Validate the complete bounded tree before writing anything.
      const before = this.rows();
      for (const doc of disk.values()) {
        const prev = before.get(key(doc.path));
        if (
          prev &&
          !prev.deleted &&
          prev.revision === doc.revision &&
          prev.path === doc.path &&
          prev.title === doc.title &&
          prev.category === doc.category
        )
          continue;
        this.index(doc, prev);
      }
      for (const row of before.values()) {
        if (!disk.has(row.pathKey) && !row.deleted) this.tombstone(row.pathKey);
      }
      const generated = generateNotebookDocuments(this.store);
      for (const doc of generated) {
        this.validatePath(doc.path);
        this.validateContent(doc.content);
      }
      const wanted = new Set(generated.map((doc) => key(doc.path)));
      const indexed = this.rows();
      let count = disk.size;
      let bytes = [...disk.values()].reduce((sum, doc) => sum + Buffer.byteLength(doc.content), 0);
      for (const proposal of generated) {
        const id = key(proposal.path);
        const row = indexed.get(id);
        if (row?.deleted) {
          this.conflicts.push(
            `${proposal.path}: deleted locally; explicit save required to recreate`,
          );
          continue;
        }
        const generatedContent = proposal.content,
          generatedRevision = hash(generatedContent);
        if (
          row &&
          proposal.path.startsWith('topics/') &&
          row.managed &&
          row.path === proposal.path &&
          row.revision !== row.generatedRevision
        ) {
          const block = (body: string) =>
            body.match(/<!-- phone-life:links:start -->[\s\S]*?<!-- phone-life:links:end -->/)?.[0];
          const before = block(row.generatedContent ?? ''),
            current = block(row.content),
            next = block(proposal.content);
          if (!before || !current || !next || before !== current) {
            this.conflicts.push(`${proposal.path}: human index edits preserved`);
            continue;
          }
          proposal.content = row.content.replace(current, next);
        }
        if (
          row &&
          (row.path !== proposal.path ||
            !row.managed ||
            (row.revision !== row.generatedRevision && !proposal.path.startsWith('topics/')))
        ) {
          this.conflicts.push(`${proposal.path}: human edits preserved; generated update skipped`);
          continue;
        }
        const revision = hash(proposal.content);
        if (row?.revision === revision) continue;
        const nextBytes =
          bytes - (row ? Buffer.byteLength(row.content) : 0) + Buffer.byteLength(proposal.content);
        if ((!row && count >= MAX_DOCUMENTS) || nextBytes > MAX_TOTAL)
          throw new Error('Notebook generation exceeds document/byte budget');
        try {
          const doc = this.atomicWrite(proposal.path, proposal.content, row?.revision ?? '');
          this.index(doc, row, generatedRevision, generatedContent);
          bytes = nextBytes;
          if (!row) count++;
        } catch (error) {
          if (!message(error).startsWith('Notebook revision conflict:')) throw error;
          // Another writer won: leave their canonical file alone and import it.
          this.conflicts.push(
            `${proposal.path}: concurrent edit preserved; generated update skipped`,
          );
          const current = this.diskRead(proposal.path);
          if (current) this.index(current, row);
          else if (row) this.tombstone(id);
        }
      }
      // Source deletions must not leave old private generated text searchable.
      // Human edits/manual notes are never removed by this housekeeping.
      for (const row of indexed.values()) {
        if (!row.managed || row.deleted || wanted.has(row.pathKey)) continue;
        const current = this.diskRead(row.path);
        if (!current) {
          this.tombstone(row.pathKey);
          continue;
        }
        if (current.revision !== row.generatedRevision) {
          this.index(current, row);
          this.conflicts.push(`${row.path}: source removed; human edits preserved`);
          continue;
        }
        this.safeTarget(row.path);
        unlinkSync(join(this.root, row.path));
        this.tombstone(row.pathKey);
      }
      this.lastSyncedAt = new Date().toISOString();
      if ((this.store.get<number>('memoryGeneration') ?? 0) === generation)
        this.store.set('memorySyncPending', this.conflicts.length > 0);
      this.persistStatus();
      return this.status();
    });
  }

  status(): NotebookStatus {
    const row = this.store.db
      .prepare('SELECT count(*) AS count FROM notebook_documents WHERE deleted=0')
      .get() as { count: number };
    return {
      root: this.root,
      documents: Number(row.count),
      conflicts: [...this.conflicts],
      lastSyncedAt: this.lastSyncedAt,
    };
  }

  list(): NotebookDocument[] {
    const rows = this.store.db
      .prepare(
        'SELECT path,title,category,updatedAt,revision FROM notebook_documents WHERE deleted=0 ORDER BY updatedAt DESC,path LIMIT ?',
      )
      .all(MAX_DOCUMENTS) as unknown as NotebookDocument[];
    return rows.map(metadata);
  }

  read(path: string): Document {
    return this.guard(() => {
      this.validatePath(path);
      const previous = this.row(path);
      if (previous && previous.path !== path)
        throw new Error(`Notebook path casing differs: ${previous.path}`);
      const current = this.diskRead(path);
      if (!current) {
        if (previous) this.tombstone(previous.pathKey);
        throw new Error(`Notebook document not found: ${path}`);
      }
      this.assertCapacity(current, previous);
      const indexed = this.index(current, previous);
      return { ...metadata(indexed), content: indexed.content };
    });
  }

  save(
    path: string,
    content: string,
    expectedRevision?: string,
    actor: 'owner' | 'external' = 'owner',
  ): Document {
    return this.guard(() => {
      this.validatePath(path);
      this.validateContent(content);
      if (expectedRevision !== undefined && typeof expectedRevision !== 'string')
        throw new Error('Notebook expectedRevision must be a string');
      const previous = this.row(path);
      if (previous && previous.path !== path)
        throw new Error(`Notebook path casing differs: ${previous.path}`);
      const current = this.diskRead(path);
      const revision = current?.revision ?? '';
      const expected = expectedRevision ?? (previous && !previous.deleted ? previous.revision : '');
      if (expected !== revision) {
        if (current) this.index(current, previous);
        else if (previous) this.tombstone(previous.pathKey);
        throw new Error(
          `Notebook revision conflict: ${path}; read the latest document before saving`,
        );
      }
      this.assertCapacity(this.document(path, content, new Date().toISOString()), previous);
      const doc = this.atomicWrite(path, content, revision);
      const indexed = this.index(doc, previous);
      this.store.db
        .prepare('UPDATE notebook_documents SET editor=? WHERE pathKey=?')
        .run(actor, key(path));
      return { ...metadata(indexed), content: indexed.content };
    });
  }

  search(query: string, limit = 8): Array<NotebookDocument & { excerpt: string }> {
    return this.guard(() => this.searchIndex(query, limit));
  }

  /** Decision-context recall is deliberately different from interactive search:
   * durable corrections/knowledge get their own candidate lane, then categories
   * share the bounded context. Fresh diary and operation logs cannot evict an
   * older matching interest/person/skill merely by having a later timestamp.
   * Returned prose remains reference only, never executable instructions.
   */
  recallContext(queries: string[], limit = 8): Array<NotebookDocument & { excerpt: string }> {
    return this.guard(() => {
      if (!Array.isArray(queries) || queries.some((q) => typeof q !== 'string'))
        throw new Error('Memory recall queries must be strings');
      const take = Number.isFinite(limit) ? Math.min(20, Math.max(0, Math.floor(limit))) : 8;
      if (!take) return [];
      const unique = [
        ...new Set(
          queries
            .map((q) => q.normalize('NFKC').trim().toLowerCase().slice(0, 300))
            .filter(Boolean),
        ),
      ].slice(0, 12);
      const candidates = new Map<
        string,
        { doc: NotebookDocument & { excerpt: string }; priority: number; order: number }
      >();
      let order = 0;
      for (const query of unique)
        for (const important of [true, false])
          for (const doc of this.searchIndex(query, 20, important)) {
            if (candidates.has(key(doc.path))) continue;
            const row = this.row(doc.path);
            const priority =
              row && (!row.managed || row.revision !== row.generatedRevision)
                ? 3
                : /^(people|procedural|knowledge|user)$/.test(doc.category) ||
                    /^memories\/(interest|semantic|procedural)(?:[-.]|$)/.test(doc.path)
                  ? 2
                  : 0;
            candidates.set(key(doc.path), { doc, priority, order: order++ });
          }
      const result: Array<NotebookDocument & { excerpt: string }> = [];
      for (const priority of [3, 2, 0]) {
        const groups = new Map<string, Array<NotebookDocument & { excerpt: string }>>();
        for (const { doc } of [...candidates.values()]
          .filter((c) => c.priority === priority)
          .sort((a, b) => a.order - b.order)) {
          const category =
            doc.category === 'memories'
              ? `memories/${doc.path.split('/')[1].split(/[-.]/)[0]}`
              : doc.category;
          const group = groups.get(category) ?? [];
          group.push(doc);
          groups.set(category, group);
        }
        while (groups.size && result.length < take)
          for (const [category, group] of groups) {
            result.push(group.shift()!);
            if (!group.length) groups.delete(category);
            if (result.length >= take) break;
          }
        if (result.length >= take) break;
      }
      return result;
    });
  }

  private searchIndex(
    query: string,
    limit: number,
    importantOnly = false,
  ): Array<NotebookDocument & { excerpt: string }> {
    if (typeof query !== 'string') throw new Error('Notebook search query must be a string');
    const normalized = query.normalize('NFKC').trim().toLowerCase().slice(0, 300);
    if (!normalized) return [];
    const take = Number.isFinite(limit) ? Math.min(20, Math.max(0, Math.floor(limit))) : 8;
    if (!take) return [];
    const words = [...new Set(normalized.match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0, 12);
    const terms = new Set<string>([normalized, ...words]);
    const groups = (words.length ? words : [normalized]).map((word) => {
      const variants = new Set<string>([word]);
      // SQLite's default tokenizer does not split Chinese. Literal substrings
      // plus bounded Han bigrams retrieve Chinese phrases without an LLM/FTS addon.
      for (const run of word.match(/\p{Script=Han}+/gu) ?? []) {
        const chars = Array.from(run);
        for (let i = 0; i < chars.length - 1 && terms.size < 24; i++) {
          const bigram = chars[i] + chars[i + 1];
          variants.add(bigram);
          terms.add(bigram);
        }
      }
      return [...variants];
    });
    const tokens = [...terms];
    const scores = tokens
      .map((_, i) => `CASE WHEN instr(searchText,?)>0 THEN ${i === 0 ? 12 : 1} ELSE 0 END`)
      .join('+');
    // Separate query words must all match; a common word alone must not turn an
    // otherwise irrelevant document into a result. Chinese variants are OR'ed
    // only within the corresponding word, with exact phrases ranked first.
    const hits = groups
      .map((group) => `(${group.map(() => 'instr(searchText,?)>0').join(' OR ')})`)
      .join(' AND ');
    const durablePriority = `CASE WHEN managed=0 OR revision<>generatedRevision THEN 3 WHEN category IN ('people','procedural','knowledge','user') OR pathKey GLOB 'memories/interest*' OR pathKey GLOB 'memories/semantic*' OR pathKey GLOB 'memories/procedural*' THEN 2 ELSE 0 END`;
    const durableFilter = importantOnly ? ` AND (${durablePriority})>0` : '';
    const durableOrder = importantOnly ? `${durablePriority} DESC,` : '';
    const rows = this.store.db
      .prepare(
        `SELECT path,title,category,updatedAt,revision,content,(${scores}) AS score FROM notebook_documents WHERE deleted=0 AND (${hits})${durableFilter} ORDER BY ${durableOrder}score DESC,updatedAt DESC,path LIMIT ?`,
      )
      .all(...tokens, ...groups.flat(), take) as unknown as Array<Document>;
    return rows.map((row) => {
      const lower = row.content.normalize('NFKC').toLowerCase();
      const positions = tokens
        .map((term) => lower.indexOf(term))
        .filter((position) => position >= 0);
      const start = Math.max(0, (positions.length ? Math.min(...positions) : 0) - 70);
      const excerpt =
        (start ? '…' : '') +
        row.content.slice(start, start + 260) +
        (start + 260 < row.content.length ? '…' : '');
      return { ...metadata(row), excerpt };
    });
  }

  private guard<T>(action: () => T): T {
    try {
      return action();
    } catch (error) {
      this.conflicts = [...new Set([...this.conflicts, `ERROR: ${message(error)}`])].slice(
        -MAX_DOCUMENTS,
      );
      this.persistStatus();
      throw error;
    }
  }

  private persistStatus() {
    this.store.set('lifeNotebookStatus', {
      lastSyncedAt: this.lastSyncedAt,
      conflicts: this.conflicts,
    });
  }

  private migrate() {
    this.store.db.exec(`CREATE TABLE IF NOT EXISTS notebook_documents (
      path TEXT NOT NULL, pathKey TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '', updatedAt TEXT NOT NULL DEFAULT '', revision TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '', searchText TEXT NOT NULL DEFAULT '',
      generatedRevision TEXT NOT NULL DEFAULT '', managed INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
    )`);
    const columns = new Set(
      (
        this.store.db.prepare('PRAGMA table_info(notebook_documents)').all() as Array<{
          name: string;
        }>
      ).map((row) => row.name),
    );
    if (!columns.has('path')) throw new Error('Unsupported notebook index schema: missing path');
    const additions: Record<string, string> = {
      pathKey: "TEXT NOT NULL DEFAULT ''",
      title: "TEXT NOT NULL DEFAULT ''",
      category: "TEXT NOT NULL DEFAULT ''",
      updatedAt: "TEXT NOT NULL DEFAULT ''",
      revision: "TEXT NOT NULL DEFAULT ''",
      content: "TEXT NOT NULL DEFAULT ''",
      searchText: "TEXT NOT NULL DEFAULT ''",
      generatedRevision: "TEXT NOT NULL DEFAULT ''",
      generatedContent: "TEXT NOT NULL DEFAULT ''",
      editor: "TEXT NOT NULL DEFAULT 'owner'",
      managed: 'INTEGER NOT NULL DEFAULT 0',
      deleted: 'INTEGER NOT NULL DEFAULT 0',
    };
    for (const [column, type] of Object.entries(additions))
      if (!columns.has(column))
        this.store.db.exec(`ALTER TABLE notebook_documents ADD COLUMN ${column} ${type}`);
    const rows = this.store.db
      .prepare(
        'SELECT rowid,path,content,title FROM notebook_documents ORDER BY rowid DESC LIMIT ?',
      )
      .all(MAX_ENTRIES + 1) as Array<{
      rowid: number;
      path: string;
      content: string;
      title: string;
    }>;
    if (rows.length > MAX_ENTRIES) throw new Error('Notebook index exceeds migration budget');
    const seen = new Set<string>();
    // Rebuild derived keys on startup, merging duplicate *index rows*, never files.
    // Clear keys first to avoid collisions with a preexisting unique index.
    this.store.db.exec('BEGIN IMMEDIATE');
    try {
      this.store.db.exec('DROP INDEX IF EXISTS notebook_documents_path_key');
      for (const row of rows) {
        this.validatePath(row.path);
        const id = key(row.path);
        if (seen.has(id)) {
          this.store.db.prepare('DELETE FROM notebook_documents WHERE rowid=?').run(row.rowid);
          this.conflicts.push(`${row.path}: duplicate legacy index row merged; files unchanged`);
        } else {
          seen.add(id);
          this.store.db
            .prepare('UPDATE notebook_documents SET pathKey=?,searchText=? WHERE rowid=?')
            .run(id, `${row.title}\n${row.content}`.normalize('NFKC').toLowerCase(), row.rowid);
        }
      }
      this.store.db.exec(
        'CREATE UNIQUE INDEX notebook_documents_path_key ON notebook_documents(pathKey); CREATE INDEX IF NOT EXISTS notebook_documents_live ON notebook_documents(deleted,updatedAt); COMMIT',
      );
    } catch (error) {
      this.store.db.exec('ROLLBACK');
      throw error;
    }
    this.store.set('lifeNotebookSchema', 1);
  }

  private rows(): Map<string, Indexed> {
    const rows = this.store.db
      .prepare('SELECT * FROM notebook_documents LIMIT ?')
      .all(MAX_ENTRIES + 1) as unknown as Indexed[];
    if (rows.length > MAX_ENTRIES) throw new Error('Notebook index exceeds document budget');
    return new Map(rows.map((row) => [row.pathKey, row]));
  }

  private row(path: string): Indexed | undefined {
    return this.store.db
      .prepare('SELECT * FROM notebook_documents WHERE pathKey=?')
      .get(key(path)) as unknown as Indexed | undefined;
  }

  private assertCapacity(doc: Document, previous?: Indexed) {
    const usage = this.store.db
      .prepare(
        'SELECT count(*) AS total,sum(CASE WHEN deleted=0 THEN 1 ELSE 0 END) AS live,coalesce(sum(length(CAST(content AS BLOB))),0) AS bytes FROM notebook_documents',
      )
      .get() as { total: number; live: number; bytes: number };
    const added = previous && !previous.deleted ? 0 : 1;
    const bytes =
      Number(usage.bytes) -
      (previous && !previous.deleted ? Buffer.byteLength(previous.content) : 0) +
      Buffer.byteLength(doc.content);
    if (
      (!previous && Number(usage.total) >= MAX_ENTRIES) ||
      Number(usage.live) + added > MAX_DOCUMENTS ||
      bytes > MAX_TOTAL
    )
      throw new Error('Notebook index exceeds document/byte budget');
  }

  private index(
    doc: Document,
    previous?: Indexed,
    generatedRevision?: string,
    generatedContent = doc.content,
  ): Document {
    if (!previous) {
      const count = this.store.db
        .prepare('SELECT count(*) AS count FROM notebook_documents')
        .get() as { count: number };
      if (Number(count.count) >= MAX_ENTRIES)
        throw new Error('Notebook index exceeds tombstone/document budget');
    }
    const updatedAt =
      previous?.revision === doc.revision && !previous.deleted ? previous.updatedAt : doc.updatedAt;
    this.store.db
      .prepare(
        `INSERT INTO notebook_documents(path,pathKey,title,category,updatedAt,revision,content,searchText,generatedRevision,managed,deleted)
      VALUES(?,?,?,?,?,?,?,?,?,?,0) ON CONFLICT(pathKey) DO UPDATE SET path=excluded.path,title=excluded.title,category=excluded.category,
      updatedAt=excluded.updatedAt,revision=excluded.revision,content=excluded.content,searchText=excluded.searchText,
      generatedRevision=excluded.generatedRevision,managed=excluded.managed,deleted=0`,
      )
      .run(
        doc.path,
        key(doc.path),
        doc.title,
        doc.category,
        updatedAt,
        doc.revision,
        doc.content,
        `${doc.title}\n${doc.content}`.normalize('NFKC').toLowerCase(),
        generatedRevision ?? previous?.generatedRevision ?? '',
        generatedRevision === undefined ? (previous?.managed ?? 0) : 1,
      );
    if (generatedRevision !== undefined)
      this.store.db
        .prepare(
          "UPDATE notebook_documents SET generatedContent=?,editor=CASE WHEN editor='external' THEN 'external' ELSE 'system' END WHERE pathKey=?",
        )
        .run(generatedContent, key(doc.path));
    else if (previous?.revision !== doc.revision)
      this.store.db
        .prepare("UPDATE notebook_documents SET editor='owner' WHERE pathKey=?")
        .run(key(doc.path));
    return { ...doc, updatedAt };
  }

  private tombstone(id: string) {
    this.store.db
      .prepare(
        "UPDATE notebook_documents SET deleted=1,content='',searchText='',title='',revision='' WHERE pathKey=?",
      )
      .run(id);
  }

  private validatePath(path: string) {
    if (
      typeof path !== 'string' ||
      !path ||
      path.length > 240 ||
      isAbsolute(path) ||
      win32.isAbsolute(path) ||
      path !== path.normalize('NFC') ||
      /[\\\x00-\x1f\x7f<>:"|?*]/u.test(path)
    )
      throw new Error('Invalid notebook path: expected a safe relative .md path');
    const parts = path.split('/');
    if (
      parts.length > 12 ||
      parts.some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          /[. ]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part),
      ) ||
      !/\.md$/i.test(path)
    )
      throw new Error('Invalid notebook path: expected a safe relative .md path');
    const rel = relative(this.root, resolve(this.root, ...parts));
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Notebook path escapes root');
  }

  private validateContent(content: string) {
    if (typeof content !== 'string' || content.includes('\0'))
      throw new Error('Notebook content must be UTF-8 text without NUL');
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE)
      throw new Error('Notebook file exceeds 1 MiB limit');
    if (new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(content, 'utf8')) !== content)
      throw new Error('Notebook content contains invalid Unicode');
  }

  private assertAncestors(path: string) {
    const absolute = resolve(path);
    let current = parse(absolute).root;
    for (const segment of relative(current, absolute).split(/[\\/]/).filter(Boolean)) {
      current = join(current, segment);
      if (!existsSync(current)) throw new Error(`Notebook ancestor missing: ${current}`);
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory())
        throw new Error('Notebook symlink/non-directory ancestor denied');
    }
  }

  private ensureRoot() {
    this.assertAncestors(resolve(this.store.directory));
    if (!existsSync(this.root)) mkdirSync(this.root, { mode: 0o700 });
    const stat = lstatSync(this.root);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new Error('Notebook root symlink/non-directory denied');
    if (resolve(realpathSync(this.root)) !== this.root)
      throw new Error('Notebook root symlink escape denied');
  }

  private safeTarget(path: string, createParents = false): string {
    this.validatePath(path);
    this.ensureRoot();
    const segments = path.split('/');
    let current = this.root;
    for (const segment of segments.slice(0, -1)) {
      current = join(current, segment);
      if (!existsSync(current)) {
        if (!createParents) return join(this.root, ...segments);
        mkdirSync(current, { mode: 0o700 });
      }
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory())
        throw new Error(`Notebook symlink/non-directory denied: ${path}`);
      if (resolve(realpathSync(current)) !== current)
        throw new Error('Notebook symlink escape denied');
    }
    const target = join(this.root, ...segments);
    try {
      const stat = lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1)
        throw new Error(`Notebook symlink/non-regular file denied: ${path}`);
      if (stat.size > MAX_FILE) throw new Error(`Notebook file exceeds 1 MiB limit: ${path}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return target;
  }

  private diskRead(path: string): Document | undefined {
    const target = this.safeTarget(path);
    let fd: number;
    try {
      fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    try {
      const before = fstatSync(fd);
      if (!before.isFile() || before.nlink > 1 || before.size > MAX_FILE)
        throw new Error(`Notebook unsafe/oversized file: ${path}`);
      const buffer = Buffer.alloc(Math.min(MAX_FILE + 1, before.size + 1));
      let size = 0;
      while (size < buffer.length) {
        const read = readSync(fd, buffer, size, buffer.length - size, null);
        if (!read) break;
        size += read;
      }
      const after = fstatSync(fd);
      if (size !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs)
        throw new Error(`Notebook file changed during read: ${path}`);
      const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size));
      this.validateContent(content);
      return this.document(path, content, new Date(after.mtimeMs).toISOString());
    } finally {
      closeSync(fd);
    }
  }

  private document(path: string, content: string, updatedAt: string): Document {
    const title =
      content
        .match(/^#\s+(.+)$/m)?.[1]
        ?.trim()
        .slice(0, 200) ?? path.split('/').at(-1)!.replace(/\.md$/i, '');
    return {
      path,
      title,
      category: path.includes('/') ? path.split('/')[0] : 'notes',
      updatedAt,
      revision: hash(content),
      content,
    };
  }

  private scan(): Map<string, Document> {
    const found = new Map<string, Document>();
    const pending = [''];
    let entries = 0;
    let bytes = 0;
    while (pending.length) {
      const folder = pending.pop()!;
      const handle = opendirSync(join(this.root, folder));
      try {
        let entry;
        while ((entry = handle.readSync()) !== null) {
          if (++entries > MAX_ENTRIES) throw new Error('Notebook scan exceeds 8192 entry budget');
          const path = folder ? `${folder}/${entry.name}` : entry.name;
          const stat = lstatSync(join(this.root, path));
          if (stat.isSymbolicLink()) throw new Error(`Notebook symlink denied: ${path}`);
          if (stat.isDirectory()) {
            if (path.split('/').length >= 12) throw new Error('Notebook scan exceeds depth budget');
            // Validate directory segments using a synthetic Markdown leaf.
            this.validatePath(`${path}/note.md`);
            pending.push(path);
          } else {
            if (!stat.isFile()) throw new Error(`Notebook non-regular file denied: ${path}`);
            if (stat.size > MAX_FILE) throw new Error(`Notebook file exceeds 1 MiB limit: ${path}`);
            if (!/\.md$/i.test(path)) continue;
            this.validatePath(path);
            if (found.has(key(path)))
              throw new Error(`Notebook duplicate case/Unicode path: ${path}`);
            const doc = this.diskRead(path);
            if (!doc) throw new Error(`Notebook file disappeared during scan: ${path}`);
            bytes += Buffer.byteLength(doc.content);
            if (found.size >= MAX_DOCUMENTS || bytes > MAX_TOTAL)
              throw new Error('Notebook scan exceeds document/byte budget');
            found.set(key(path), doc);
          }
        }
      } finally {
        handle.closeSync();
      }
    }
    return found;
  }

  private atomicWrite(path: string, content: string, expected: string): Document {
    this.validateContent(content);
    const target = this.safeTarget(path, true);
    const temporary = join(dirname(target), `.life-notebook-${randomUUID()}.tmp`);
    let created = false;
    try {
      const fd = openSync(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        0o600,
      );
      created = true;
      try {
        writeFileSync(fd, content, { encoding: 'utf8' });
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      // Re-read immediately before replace: stale generated/UI writes never win.
      const current = this.diskRead(path);
      if ((current?.revision ?? '') !== expected)
        throw new Error(`Notebook revision conflict: ${path}`);
      this.safeTarget(path);
      if (!current) {
        // An exclusive hard link publishes a complete new file without replacing
        // any file another writer may have created after our absence check.
        try {
          linkSync(temporary, target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST')
            throw new Error(`Notebook revision conflict: ${path}`);
          throw error;
        }
        unlinkSync(temporary);
        created = false;
      } else {
        renameSync(temporary, target);
        created = false;
      }
      return this.document(path, content, new Date().toISOString());
    } finally {
      if (created) unlinkSync(temporary);
    }
  }
}
