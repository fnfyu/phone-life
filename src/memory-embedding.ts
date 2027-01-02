import childProcess, { type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface MemoryEmbeddingPort {
  readonly modelKey: string;
  readonly dimensions: number;
  embed(texts: string[], signal?: AbortSignal, kind?: 'query' | 'passage'): Promise<number[][]>;
  status(): {
    state: string;
    modelKey: string;
    dimensions: number;
    localOnly: true;
    error?: string;
  };
  close(): void;
}

type Pending = {
  rows: number;
  resolve: (vectors: number[][]) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
};

const MAX_TEXTS = 128;
const MAX_TEXT_CHARS = 16000;
const MAX_TOTAL_CHARS = 262144;
const MAX_FRAME_BYTES = 2 * 1024 * 1024;
const MODEL_ID = 'intfloat/multilingual-e5-small';

/** Lazy, persistent, data-only Python worker. Never falls back to lexical/hash vectors.
 * Model/tokenizer integrity is verified by the worker before its ready handshake.
 * Cancellation is process-wide: it terminates inference and rejects ALL pending work.
 */
export class LocalMemoryEmbeddings implements MemoryEmbeddingPort {
  readonly modelKey: string = 'unavailable';
  readonly dimensions: number = 0;
  private state: 'cold' | 'loading' | 'ready' | 'unavailable' = 'cold';
  private error?: string;
  private worker?: ChildProcessWithoutNullStreams;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly timeoutMs: number;
  private readonly pythonPath: string;
  private readonly modelPath: string;
  private closed = false;

  constructor(options: { pythonPath: string; modelPath: string; timeoutMs?: number }) {
    this.pythonPath = options.pythonPath;
    this.modelPath = options.modelPath;
    this.timeoutMs = options.timeoutMs ?? 120000;
    try {
      if (
        !isAbsolute(this.pythonPath) ||
        !isAbsolute(this.modelPath) ||
        !Number.isFinite(this.timeoutMs) ||
        this.timeoutMs < 1 ||
        this.timeoutMs > 2147483647
      ) {
        throw new Error('invalid options');
      }
      const path = join(this.modelPath, 'memory-model.json');
      if (fs.statSync(path).size > 65536) throw new Error('invalid manifest size');
      const manifest = JSON.parse(fs.readFileSync(path, 'utf8'));
      if (
        manifest?.schemaVersion !== 1 ||
        manifest.ready !== true ||
        manifest.localOnly !== true ||
        manifest.modelId !== MODEL_ID ||
        !/^[0-9a-f]{40}$/.test(manifest.revision ?? '') ||
        manifest.dimensions !== 384 ||
        manifest.format !== 'safetensors' ||
        manifest.pooling !== 'attention-mask-mean' ||
        manifest.normalization !== 'l2' ||
        manifest.maxTokens !== 512 ||
        manifest.prefixes?.query !== 'query: ' ||
        manifest.prefixes?.passage !== 'passage: ' ||
        manifest.modelKey !== `${MODEL_ID}@${manifest.revision}:mean-l2-e5-v1`
      ) {
        throw new Error('invalid manifest');
      }
      this.modelKey = manifest.modelKey;
      this.dimensions = manifest.dimensions;
    } catch {
      this.state = 'unavailable';
      this.error = 'Local embedding manifest or paths unavailable';
    }
  }

  status(): {
    state: string;
    modelKey: string;
    dimensions: number;
    localOnly: true;
    error?: string;
  } {
    return {
      state: this.state,
      modelKey: this.modelKey,
      dimensions: this.dimensions,
      localOnly: true,
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /** Protected only as an offline transport test seam; runtime paths are never request data. */
  protected spawnWorker(): ChildProcessWithoutNullStreams {
    const script = fileURLToPath(new URL('../controller/memory_embeddings.py', import.meta.url));
    // stderr is deliberately discarded: dependency errors must not leak raw input.
    return childProcess.spawn(
      this.pythonPath,
      ['-I', '-B', '-u', '-X', 'utf8', script, '--model-path', this.modelPath],
      {
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          HF_HUB_OFFLINE: '1',
          TRANSFORMERS_OFFLINE: '1',
          HF_HUB_DISABLE_TELEMETRY: '1',
          DO_NOT_TRACK: '1',
          TOKENIZERS_PARALLELISM: 'false',
          ...(process.env.PHONE_LIFE_EMBED_CPU_ONLY === '1'
            ? { CUDA_VISIBLE_DEVICES: '-1' }
            : { PHONE_LIFE_EMBED_CUDA: '1' }),
        },
      },
    );
  }

  private start(): void {
    if (this.worker) return;
    this.state = 'loading';
    const worker = this.spawnWorker();
    this.worker = worker;
    worker.stdout.setEncoding('utf8');
    worker.stderr.resume(); // Never collect, interpolate or log dependency stderr.
    worker.stderr.on('error', () => {
      /* Diagnostic stream is not protocol data. */
    });
    worker.stdout.on('data', (chunk: string) => {
      if (this.worker !== worker) return;
      this.buffer += chunk;
      let newline: number;
      while ((newline = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        if (Buffer.byteLength(line) > MAX_FRAME_BYTES)
          return this.fail('Local embedding protocol error');
        this.receive(line);
        if (this.worker !== worker) return;
      }
      if (Buffer.byteLength(this.buffer) > MAX_FRAME_BYTES)
        this.fail('Local embedding protocol error');
    });
    worker.on('error', () => {
      if (this.worker === worker) this.fail('Local embedding worker unavailable');
    });
    worker.stdin.on('error', () => {
      if (this.worker === worker) this.fail('Local embedding transport unavailable');
    });
    worker.stdout.on('error', () => {
      if (this.worker === worker) this.fail('Local embedding transport unavailable');
    });
    worker.on('close', () => {
      if (this.worker === worker) this.fail('Local embedding worker stopped');
    });
  }

  embed(
    texts: string[],
    signal?: AbortSignal,
    kind: 'query' | 'passage' = 'passage',
  ): Promise<number[][]> {
    if (signal?.aborted) {
      const error = new Error('Local embedding cancelled');
      error.name = 'AbortError';
      this.fail(error.message, error);
      return Promise.reject(error);
    }
    if (this.closed || this.state === 'unavailable')
      return Promise.reject(new Error(this.error ?? 'Local embedding unavailable'));
    if (
      !Array.isArray(texts) ||
      texts.length > MAX_TEXTS ||
      !['query', 'passage'].includes(kind) ||
      texts.some((text) => typeof text !== 'string' || text.length > MAX_TEXT_CHARS) ||
      texts.reduce((sum, text) => sum + text.length, 0) > MAX_TOTAL_CHARS
    ) {
      return Promise.reject(new Error('Invalid local embedding batch'));
    }
    if (!texts.length) return Promise.resolve([]);
    if (this.pending.size >= 8) return Promise.reject(new Error('Local embedding queue full'));
    const id = this.nextId++;
    const payload = JSON.stringify({ type: 'embed', id, texts, kind }) + '\n';
    if (Buffer.byteLength(payload) > MAX_FRAME_BYTES)
      return Promise.reject(new Error('Local embedding batch too large'));
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const error = new Error('Local embedding cancelled');
        error.name = 'AbortError';
        this.fail(error.message, error);
      };
      const timer = setTimeout(() => this.fail('Local embedding timed out'), this.timeoutMs);
      this.pending.set(id, {
        rows: texts.length,
        resolve,
        reject,
        timer,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      try {
        this.start();
        this.worker!.stdin.write(payload, (error) => {
          if (error && this.pending.has(id)) this.fail('Local embedding transport unavailable');
        });
      } catch {
        this.fail('Local embedding worker unavailable');
      }
    });
  }

  private receive(line: string): void {
    try {
      const frame = JSON.parse(line);
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw new Error();
      if (frame.type === 'ready') {
        if (
          this.state !== 'loading' ||
          frame.protocol !== 1 ||
          frame.modelKey !== this.modelKey ||
          frame.dimensions !== this.dimensions
        )
          throw new Error();
        this.state = 'ready';
        return;
      }
      if (frame.type === 'fatal') {
        this.fail('Local embedding model unavailable');
        return;
      }
      if (this.state !== 'ready' || !Number.isSafeInteger(frame.id)) throw new Error();
      const pending = this.pending.get(frame.id);
      if (!pending) throw new Error();
      if (frame.type === 'error') {
        this.fail('Local embedding inference failed');
        return;
      }
      if (
        frame.type !== 'result' ||
        frame.modelKey !== this.modelKey ||
        frame.dimensions !== this.dimensions ||
        !Array.isArray(frame.vectors) ||
        frame.vectors.length !== pending.rows
      )
        throw new Error();
      const vectors = frame.vectors.map((row: unknown) => {
        if (
          !Array.isArray(row) ||
          row.length !== this.dimensions ||
          row.some((value) => typeof value !== 'number' || !Number.isFinite(value))
        )
          throw new Error();
        const norm = Math.sqrt(row.reduce((sum, value) => sum + value * value, 0));
        if (!Number.isFinite(norm) || Math.abs(norm - 1) > 0.01) throw new Error();
        return row.map((value) => value / norm);
      });
      clearTimeout(pending.timer);
      pending.cleanup();
      this.pending.delete(frame.id);
      pending.resolve(vectors);
    } catch {
      this.fail('Local embedding protocol error');
    }
  }

  private fail(message: string, error = new Error(message)): void {
    this.state = 'unavailable';
    this.error = message;
    const worker = this.worker;
    this.worker = undefined;
    this.buffer = '';
    if (worker) {
      worker.stdin.destroy();
      worker.kill();
    }
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.cleanup();
      pending.reject(error);
    }
    this.pending.clear();
  }

  close(): void {
    this.closed = true;
    this.fail('Local embedding adapter closed');
  }
}
