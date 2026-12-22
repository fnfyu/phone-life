import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  lstatSync,
  realpathSync,
  existsSync,
  unlinkSync,
} from 'node:fs';
import { join, resolve, relative, extname } from 'node:path';
import { Store, redact } from './store.js';
export interface PersonalAsset {
  id: string;
  title: string;
  kind: 'image' | 'sticker' | 'file' | 'audio';
  mime: string;
  bytes: number;
  tags: string[];
  origin: string;
  createdAt: string;
  shareable: boolean;
  phonePath?: string;
  filename: string;
  sha256: string;
  note?: string;
  sourceApp?: 'qq' | 'wechat' | 'gallery' | 'host';
  sourceConversation?: string;
  captureKind?: 'original' | 'animated-sticker' | 'static-image' | 'screenshot';
  sourceEventIds?: number[];
}
const formats: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.txt': 'text/plain',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
};
export interface AssetAnnotation {
  note?: string;
  tags?: string[];
  sourceApp?: PersonalAsset['sourceApp'];
  sourceConversation?: string;
  captureKind?: PersonalAsset['captureKind'];
  sourceEventIds?: number[];
}
/** Only this explicit personal collection can cross the sharing seam. Memory/config paths never can. */
export class AssetLibrary {
  readonly root: string;
  private readonly canonicalRoot: string;
  private assertRoot() {
    if (
      lstatSync(this.root).isSymbolicLink() ||
      !lstatSync(this.root).isDirectory() ||
      realpathSync(this.root) !== this.canonicalRoot
    )
      throw new Error('素材目录发生变化或被替换为链接');
  }
  constructor(private readonly store: Store) {
    this.root = join(store.directory, 'assets');
    mkdirSync(this.root, { recursive: true });
    if (lstatSync(this.root).isSymbolicLink()) throw new Error('素材目录不能是链接');
    this.canonicalRoot = realpathSync(this.root);
  }
  list(): PersonalAsset[] {
    return this.store.get<PersonalAsset[]>('personalAssets') ?? [];
  }
  add(input: {
    title: string;
    filename: string;
    data: Buffer;
    kind?: PersonalAsset['kind'];
    tags?: string[];
    origin: string;
    shareable?: boolean;
    phonePath?: string;
    note?: string;
    sourceApp?: PersonalAsset['sourceApp'];
    sourceConversation?: string;
    captureKind?: PersonalAsset['captureKind'];
    sourceEventIds?: number[];
  }) {
    this.assertRoot();
    if (
      typeof input.title !== 'string' ||
      !input.title.trim() ||
      input.title.length > 240 ||
      !Buffer.isBuffer(input.data) ||
      input.data.length === 0 ||
      input.data.length > 16 * 1024 * 1024
    )
      throw new Error('素材标题/大小无效');
    const ext = extname(input.filename).toLowerCase(),
      mime = formats[ext];
    if (!mime) throw new Error('不支持此素材格式');
    if (input.kind === 'sticker' && !mime.startsWith('image/'))
      throw new Error('表情素材必须是图片');
    if (
      mime === 'text/plain' &&
      /(?:Bearer\s+[\w.\-]+|\b(?:sk-|api[_-]?key[=: ]+)[\w-]{8,}|\b\d{11,19}\b)/i.test(
        input.data.toString('utf8'),
      )
    )
      throw new Error('文本含私密凭据或标识，不能放入可分享素材库');
    if (
      mime === 'image/png' &&
      !input.data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    )
      throw new Error('PNG素材内容无效');
    const hash = createHash('sha256').update(input.data).digest('hex');
    const old = this.list().find((x) => x.sha256 === hash);
    if (old)
      return this.annotate(old.id, {
        note: input.note,
        tags: input.tags,
        sourceApp: input.sourceApp,
        sourceConversation: input.sourceConversation,
        captureKind: input.captureKind,
        sourceEventIds: input.sourceEventIds,
      });
    const isCache = (input.tags ?? []).includes('voice-cache');
    const ordinaryCount = this.list().filter((x) => !x.tags.includes('voice-cache')).length;
    if (!isCache && ordinaryCount >= 400) throw new Error('素材库已达400项');
    const id = randomUUID(),
      filename = id + ext;
    writeFileSync(join(this.root, filename), input.data, { flag: 'wx' });
    const asset: PersonalAsset = {
      id,
      title: redact(input.title).trim(),
      kind:
        input.kind ??
        (mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') ? 'audio' : 'file'),
      mime,
      bytes: input.data.length,
      tags: (input.tags ?? [])
        .filter((x) => typeof x === 'string')
        .slice(0, 16)
        .map((x) => redact(x).slice(0, 80)),
      origin: redact(input.origin).slice(0, 300),
      createdAt: new Date().toISOString(),
      shareable: input.shareable === true,
      phonePath: input.phonePath,
      filename,
      sha256: hash,
      ...(input.note ? { note: redact(input.note).slice(0, 500) } : {}),
      ...(input.sourceApp ? { sourceApp: input.sourceApp } : {}),
      ...(input.sourceConversation
        ? { sourceConversation: redact(input.sourceConversation).slice(0, 160) }
        : {}),
      ...(input.captureKind ? { captureKind: input.captureKind } : {}),
      ...(input.sourceEventIds
        ? {
            sourceEventIds: [
              ...new Set(input.sourceEventIds.filter(Number.isSafeInteger).slice(0, 24)),
            ],
          }
        : {}),
    };
    this.store.set('personalAssets', [asset, ...this.list()]);
    this.store.event('personal-asset-created', {
      id,
      title: asset.title,
      kind: asset.kind,
      origin: asset.origin,
      shareable: asset.shareable,
    });
    return asset;
  }
  createText(title: string, text: string, tags: string[] = []) {
    if (typeof text !== 'string' || !text.trim() || text.length > 32000)
      throw new Error('作品文字须为1–32000字');
    return this.add({
      title,
      filename: 'creation.txt',
      data: Buffer.from(text),
      tags,
      origin: 'companion-creation',
      shareable: true,
    });
  }
  annotate(id: string, input: AssetAnnotation): PersonalAsset {
    const assets = this.list(),
      asset = assets.find((item) => item.id === id);
    if (!asset) throw new Error('素材不存在');
    const tags = [
      ...new Set([
        ...(asset.tags ?? []),
        ...(input.tags ?? [])
          .filter((tag) => typeof tag === 'string' && tag.trim())
          .map((tag) => redact(tag).slice(0, 80)),
      ]),
    ].slice(0, 24);
    const note = input.note === undefined ? asset.note : redact(input.note).trim().slice(0, 500);
    const next: PersonalAsset = {
      ...asset,
      tags,
      ...(note ? { note } : {}),
      ...(input.sourceApp !== undefined ? { sourceApp: input.sourceApp } : {}),
      ...(input.sourceConversation !== undefined
        ? { sourceConversation: redact(input.sourceConversation).trim().slice(0, 160) }
        : {}),
      ...(input.captureKind !== undefined ? { captureKind: input.captureKind } : {}),
      ...(input.sourceEventIds !== undefined
        ? {
            sourceEventIds: [
              ...new Set(input.sourceEventIds.filter(Number.isSafeInteger).slice(0, 24)),
            ],
          }
        : {}),
    };
    this.store.set('personalAssets', [next, ...assets.filter((item) => item.id !== id)]);
    this.store.event('personal-asset-annotated', {
      id,
      kind: next.kind,
      sourceApp: next.sourceApp,
      captureKind: next.captureKind,
    });
    return next;
  }
  path(id: string, forShare = false) {
    this.assertRoot();
    const asset = this.list().find((x) => x.id === id);
    if (!asset) throw new Error('素材不存在');
    if (forShare && !asset.shareable) throw new Error('这份素材未标记为可分享');
    if (!/^[0-9a-f-]{36}\.[a-z0-9]+$/.test(asset.filename)) throw new Error('素材路径无效');
    const path = resolve(this.root, asset.filename);
    if (
      relative(this.root, path).startsWith('..') ||
      !existsSync(path) ||
      lstatSync(path).isSymbolicLink() ||
      lstatSync(path).nlink !== 1 ||
      !lstatSync(path).isFile() ||
      realpathSync(path) !== path
    )
      throw new Error('素材文件不再可信');
    const bytes = readFileSync(path);
    if (
      bytes.length !== asset.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== asset.sha256
    )
      throw new Error('素材文件已变化，请重新收集');
    return { asset, path };
  }
  remove(id: string): boolean {
    this.assertRoot();
    const list = this.list();
    const asset = list.find((x) => x.id === id);
    if (!asset) return false;
    if (/^[0-9a-f-]{36}\.[a-z0-9]+$/.test(asset.filename)) {
      const target = resolve(this.root, asset.filename);
      if (
        !relative(this.root, target).startsWith('..') &&
        existsSync(target) &&
        !lstatSync(target).isSymbolicLink() &&
        lstatSync(target).isFile() &&
        realpathSync(target) === target
      ) {
        try {
          unlinkSync(target);
        } catch {
          // 文件已被外部清理时继续移除索引记录
        }
      }
    }
    this.store.set(
      'personalAssets',
      list.filter((x) => x.id !== id),
    );
    return true;
  }
  context(query = '') {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return this.list()
      .filter((x) => !x.tags.includes('voice-cache'))
      .filter(
        (x) =>
          !words.length ||
          words.some((w) => (x.title + ' ' + x.tags.join(' ')).toLowerCase().includes(w)),
      )
      .slice(0, 30)
      .map(({ filename, sha256, ...x }) => x);
  }
  phoneCandidatesContext() {
    const items =
      this.store.get<Array<{ phonePath: string; filename: string; mime: string; origin?: string }>>(
        'assetCandidates',
      ) ?? [];
    const origin =
      items.length && items.every((item) => item.origin === items[0].origin)
        ? items[0].origin
        : undefined;
    return {
      origin,
      items: items.map(({ filename, origin: itemOrigin, ...item }) => ({
        ...item,
        ...(filename !== item.phonePath.split('/').at(-1) ? { filename } : {}),
        ...(itemOrigin !== origin ? { origin: itemOrigin } : {}),
      })),
    };
  }
}
