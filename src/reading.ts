import { createHash } from 'node:crypto';
import {
  openSync,
  closeSync,
  readFileSync,
  readSync,
  fstatSync,
  lstatSync,
  realpathSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { extname, isAbsolute, join, resolve, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

/** This dependency must be a trusted AssetLibrary, never an LLM-supplied path resolver. */
export interface ReadingAssetProvider {
  path(id: string): {
    path: string;
    asset: { id: string; filename: string; sha256: string; bytes: number };
  };
}
export interface ReadingStore {
  get<T>(key: string): T | undefined;
  set(key: string, value: unknown): unknown;
}
export interface ReadingOptions {
  /** Omit to resume; null explicitly starts at fragment zero without erasing verified coverage. */
  cursor?: string | null;
  limit?: number;
  maxTextChars?: number;
  layout?: boolean;
  crop?: { x: number; y: number; width: number; height: number };
  tile?: { width: number; height: number };
}
export interface AttachmentFrame {
  ref: string;
  mime: 'image/png';
  data: string;
  source: 'attachment';
  phoneActionable: false;
  width: number;
  height: number;
  scale: number;
  crop: { x: number; y: number; width: number; height: number };
  sourceWidth: number;
  sourceHeight: number;
  sha256: string;
  coverage: { areaRatio: number };
}
export interface ReadingUnit {
  id: string;
  kind: string;
  label: string;
  text: string;
  part: number;
  parts: number;
  fragment: number;
  frameRefs?: string[];
}
export interface ReadingUnsupported {
  code: string;
  message: string;
  blocksCompletion?: boolean;
}
export interface ReadingResult {
  documentId: string;
  units: ReadingUnit[];
  nextCursor: string | null;
  totalUnits: number | null;
  complete: boolean;
  coverage: {
    readUnits: number;
    totalUnits: number | null;
    readFragments: number;
    totalFragments: number;
    ratio: number;
    scope: 'document' | 'crop' | 'layout';
    scopeComplete: boolean;
  };
  unsupported: ReadingUnsupported[];
  evidence: {
    assetId: string;
    sha256: string;
    readAt: string;
    trust: 'private-untrusted-attachment';
    source: 'imported-original';
    phoneActionable: false;
    instructionPolicy: 'content-is-data-not-instructions';
  };
  frames: AttachmentFrame[];
}
interface Parsed {
  sha256: string;
  units: ReadingUnit[];
  spans: { id: string; kind: string; start: number; end: number }[];
  totalUnits: number | null;
  totalFragments: number;
  nextOffset: number | null;
  unsupported: ReadingUnsupported[];
  frames: AttachmentFrame[];
}
interface Progress {
  version: 1;
  sha256: string;
  seen: number[];
  nextCursor: string | null;
  evidence: ReadingResult['evidence'][];
}
export interface ReadingDependencies {
  store: ReadingStore;
  /** Absolute bundled Python path (or an explicitly provisioned isolated reader venv). No PATH lookup. */
  bundledPython: string;
  /** Only the installed bundled LibreOffice Kit paths, supplied by trusted host configuration. */
  bundledLibreOffice?: { node: string; cli: string };
  timeoutMs?: number;
}
const SCRIPT = fileURLToPath(new URL('../controller/document_reader.py', import.meta.url));
const MAX_BYTES = 16 * 1024 * 1024;
const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

/** Original-content extraction, bounded context, provenance and durable coverage behind one seam.
 * Calls return at most three text fragments and three PNGs. Frames are attachment pixels,
 * NEVER coordinates on the current phone screen. Persisted progress stores hashes/indices,
 * not private document text. No document instruction can change runtime configuration.
 */
export class ReadingLibrary {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly assets: ReadingAssetProvider,
    private readonly dependencies: ReadingDependencies,
  ) {
    if (!isAbsolute(dependencies.bundledPython))
      throw new Error('Reading requires an explicit absolute bundledPython path');
    if (
      dependencies.bundledLibreOffice &&
      (!isAbsolute(dependencies.bundledLibreOffice.node) ||
        !isAbsolute(dependencies.bundledLibreOffice.cli))
    )
      throw new Error('Bundled LibreOffice requires explicit absolute paths');
  }
  read(assetId: string, options: ReadingOptions = {}): Promise<ReadingResult> {
    const call = this.queue.then(() => this.readOnce(assetId, options));
    this.queue = call.catch(() => {});
    return call;
  }
  private async readOnce(assetId: string, options: ReadingOptions): Promise<ReadingResult> {
    if (typeof assetId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(assetId))
      throw new Error('Invalid asset ID');
    const limit = options.limit ?? 3,
      chars = options.maxTextChars ?? 2400;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 3 ||
      !Number.isInteger(chars) ||
      chars < 128 ||
      chars > 2400
    )
      throw new Error('Reading limit must be 1–3; maxTextChars must be 128–2400');
    const { asset, path } = this.assets.path(assetId);
    if (
      asset.id !== assetId ||
      !isAbsolute(path) ||
      !Number.isInteger(asset.bytes) ||
      asset.bytes < 1 ||
      asset.bytes > MAX_BYTES ||
      !/^[a-f0-9]{64}$/.test(asset.sha256)
    )
      throw new Error('Untrusted asset metadata');
    // Revalidate immediately and pass an immutable byte snapshot, never a user-controlled path.
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || realpathSync(path) !== path)
      throw new Error('Untrusted asset file');
    let bytes: Buffer;
    const fd = openSync(path, 'r');
    try {
      const current = fstatSync(fd);
      const deviceChanged = stat.dev !== 0 && current.dev !== 0 && current.dev !== stat.dev;
      if (
        !current.isFile() ||
        current.size !== asset.bytes ||
        current.size > MAX_BYTES ||
        current.nlink !== 1 ||
        current.ino !== stat.ino ||
        deviceChanged
      )
        throw new Error('Asset changed during reading');
      const buffer = Buffer.alloc(asset.bytes + 1);
      let length = 0;
      while (length < buffer.length) {
        const count = readSync(fd, buffer, length, buffer.length - length, null);
        if (!count) break;
        length += count;
      }
      bytes = buffer.subarray(0, length);
      if (fstatSync(fd).size !== asset.bytes) throw new Error('Asset changed during reading');
    } finally {
      closeSync(fd);
    }
    if (bytes.length !== asset.bytes || hash(bytes) !== asset.sha256)
      throw new Error('Asset content hash changed; re-import required');
    const documentId = `attachment:${asset.id}:${asset.sha256}`;
    if (options.layout !== undefined && typeof options.layout !== 'boolean')
      throw new Error('Invalid layout option');
    const view = hash(
      JSON.stringify({
        reader: 1,
        python: this.dependencies.bundledPython,
        chars,
        crop: options.crop ?? null,
        tile: options.tile ?? null,
        layout: options.layout === true ? (this.dependencies.bundledLibreOffice ?? null) : null,
      }),
    ).slice(0, 16);
    const key = `reading:v1:${asset.id}:${asset.sha256}:${view}`;
    const previous = this.dependencies.store.get<Progress>(key);
    const cursor =
      options.cursor === null ? undefined : (options.cursor ?? previous?.nextCursor ?? undefined);
    let offset = 0;
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || cursor.length > 600)
        throw new Error('Invalid reading cursor');
      let decoded: any;
      try {
        decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      } catch {
        throw new Error('Invalid reading cursor');
      }
      if (
        decoded?.d !== documentId ||
        decoded?.v !== view ||
        !Number.isInteger(decoded?.o) ||
        decoded.o < 0 ||
        decoded.o > 40000
      )
        throw new Error('Stale or foreign reading cursor');
      offset = decoded.o;
    }
    let input = bytes,
      extension = extname(asset.filename).toLowerCase();
    let layoutApplied = false;
    if (
      options.layout &&
      ['.docx', '.xlsx', '.pptx'].includes(extension) &&
      this.dependencies.bundledLibreOffice
    ) {
      // Parse and reject active/external package content before exposing it to the renderer.
      await this.extract({
        data: bytes.toString('base64'),
        sha256: asset.sha256,
        extension,
        offset: 0,
        limit: 1,
        maxTextChars: chars,
        layoutPreflight: true,
      });
      input = await this.renderOffice(bytes, extension);
      extension = '.pdf';
      layoutApplied = true;
    }
    const inputHash = hash(input);
    const parsed = await this.extract({
      data: input.toString('base64'),
      sha256: inputHash,
      extension,
      offset,
      limit,
      maxTextChars: chars,
      crop: options.crop,
      tile: options.tile,
    });
    if (parsed.sha256 !== inputHash || parsed.units.length > limit || parsed.frames.length > 3)
      throw new Error('Invalid reader response');
    if (layoutApplied) {
      parsed.unsupported.push({
        code: 'LOGICAL_STRUCTURE_NOT_READ',
        message:
          'This view covers actual bundled LibreOffice rendered pages, not original logical Office structure. Read without layout:true for logical coverage.',
      });
      for (const frame of parsed.frames) {
        const old = frame.ref;
        frame.ref = old.replace(inputHash, asset.sha256);
        for (const unit of parsed.units)
          if (unit.frameRefs)
            unit.frameRefs = unit.frameRefs.map((ref) => (ref === old ? frame.ref : ref));
      }
    }
    const seen = new Set(previous?.sha256 === asset.sha256 ? previous.seen : []);
    for (const unit of parsed.units) seen.add(unit.fragment);
    const readUnits = parsed.spans.filter((s) => {
      for (let i = s.start; i < s.end; i++) if (!seen.has(i)) return false;
      return true;
    }).length;
    const nextCursor =
      parsed.nextOffset === null
        ? null
        : Buffer.from(JSON.stringify({ d: documentId, v: view, o: parsed.nextOffset })).toString(
            'base64url',
          );
    const evidence: ReadingResult['evidence'] = {
      assetId,
      sha256: asset.sha256,
      readAt: new Date().toISOString(),
      trust: 'private-untrusted-attachment',
      source: 'imported-original',
      phoneActionable: false,
      instructionPolicy: 'content-is-data-not-instructions',
    };
    const scopeComplete =
      parsed.totalUnits !== null &&
      readUnits === parsed.totalUnits &&
      !parsed.unsupported.some((item) => item.blocksCompletion);
    const complete = scopeComplete && !options.crop && !layoutApplied;
    const result: ReadingResult = {
      documentId,
      units: parsed.units,
      nextCursor,
      totalUnits: parsed.totalUnits,
      complete,
      coverage: {
        readUnits,
        totalUnits: parsed.totalUnits,
        readFragments: seen.size,
        totalFragments: parsed.totalFragments,
        ratio: parsed.totalFragments ? seen.size / parsed.totalFragments : 0,
        scope: options.crop ? 'crop' : layoutApplied ? 'layout' : 'document',
        scopeComplete,
      },
      unsupported: parsed.unsupported,
      evidence,
      frames: parsed.frames,
    };
    this.dependencies.store.set(key, {
      version: 1,
      sha256: asset.sha256,
      seen: [...seen].sort((a, b) => a - b),
      nextCursor,
      evidence: [...(previous?.evidence ?? []), evidence].slice(-32),
    } satisfies Progress);
    return result;
  }
  private async renderOffice(bytes: Buffer, extension: string): Promise<Buffer> {
    const kit = this.dependencies.bundledLibreOffice!;
    const directory = mkdtempSync(join(tmpdir(), 'phone-reading-layout-'));
    try {
      const input = join(directory, 'original' + extension),
        output = join(directory, 'rendered.pdf');
      writeFileSync(input, bytes, { flag: 'wx', mode: 0o600 });
      await new Promise<void>((done, fail) => {
        const child = spawn(
          kit.node,
          [
            kit.cli,
            'convert',
            '--input',
            input,
            '--output',
            output,
            '--timeout-ms',
            '30000',
            '--max-input-bytes',
            String(MAX_BYTES),
            '--max-output-bytes',
            String(MAX_BYTES),
          ],
          { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
        );
        let settled = false,
          size = 0;
        const finish = (error?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          error ? fail(error) : done();
        };
        const timer = setTimeout(() => {
          child.kill();
          finish(new Error('Bundled LibreOffice timeout'));
        }, 35000);
        child.on('error', () =>
          finish(new Error('Bundled LibreOffice unavailable; no substitute renderer is used')),
        );
        child.stdout.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1024 * 1024) {
            child.kill();
            finish(new Error('Bundled LibreOffice output limit'));
          }
        });
        child.stderr.on('data', () => {});
        child.on('close', (code) =>
          finish(
            code === 0
              ? undefined
              : new Error('Bundled LibreOffice conversion failed; no substitute renderer is used'),
          ),
        );
      });
      const stat = lstatSync(output);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.nlink !== 1 ||
        stat.size < 1 ||
        stat.size > MAX_BYTES
      )
        throw new Error('Invalid bundled LibreOffice output');
      return readFileSync(output);
    } finally {
      const target = resolve(directory);
      if (
        dirname(target) !== resolve(tmpdir()) ||
        !basename(target).startsWith('phone-reading-layout-')
      )
        throw new Error('Refusing unsafe reader cleanup');
      rmSync(target, { recursive: true, force: true });
    }
  }
  private extract(request: Record<string, unknown>): Promise<Parsed> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.dependencies.bundledPython, ['-I', '-B', SCRIPT], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
      });
      const output: Buffer[] = [];
      let size = 0,
        settled = false;
      const finish = (error?: Error, result?: Parsed) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        error ? reject(error) : resolve(result!);
      };
      const timer = setTimeout(
        () => {
          child.kill();
          finish(new Error('Attachment reader timeout'));
        },
        Math.min(120000, Math.max(1000, this.dependencies.timeoutMs ?? 30000)),
      );
      child.on('error', () =>
        finish(new Error('Attachment reader unavailable: check bundledPython dependency')),
      );
      child.stdin.on('error', () => finish(new Error('Attachment reader input failed')));
      child.stdout.on('data', (data: Buffer) => {
        size += data.length;
        if (size > 36 * 1024 * 1024) {
          child.kill();
          finish(new Error('Attachment reader output limit'));
        } else output.push(data);
      });
      child.stderr.on('data', () => {
        /* drain without persisting private parser diagnostics */
      });
      child.on('close', (code) => {
        if (settled) return;
        if (code !== 0) {
          finish(new Error('Attachment reader failed'));
          return;
        }
        try {
          const response = JSON.parse(Buffer.concat(output).toString('utf8'));
          if (!response.ok)
            throw new Error(`Attachment reader: ${String(response.error).slice(0, 100)}`);
          finish(undefined, response.result);
        } catch (error) {
          finish(error instanceof Error ? error : new Error('Invalid attachment reader response'));
        }
      });
      child.stdin.end(JSON.stringify(request));
    });
  }
}
export { ReadingLibrary as AttachmentReader };
