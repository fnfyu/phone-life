import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { AssetLibrary } from './assets.js';

export type VoiceMode = 'speech' | 'singing';
/** This must be the application's personal AssetLibrary, never a general host-file resolver. */
export type VoiceAssetProvider = Pick<AssetLibrary, 'path' | 'add'>;
export interface VoiceMetadata {
  engine: 'seed-vc';
  mode: VoiceMode;
  localOnly: true;
  sampleRate: number;
  durationSeconds: number;
  device: string;
  elapsedSeconds: number;
  peakVramBytes: number;
  diffusionSteps: number;
  codeRevision: string;
  modelRevision: string;
  sourceId: string;
  referenceId: string;
  /** Technical fixtures are never final personal timbre/subjective quality acceptance. */
  syntheticFixture?: true;
  notQualityAcceptance?: true;
}
export type VoiceFailureStatus =
  | 'needs-reference'
  | 'invalid-input'
  | 'unavailable'
  | 'busy'
  | 'cancelled'
  | 'timeout'
  | 'failed'
  | 'out-of-memory';
export type VoiceResult =
  | { status: VoiceFailureStatus; message: string }
  | { status: 'converted'; assetId: string; metadata: VoiceMetadata };
export interface VoiceStudioOptions {
  assets: VoiceAssetProvider;
  workspace: string;
  timeoutMs?: number;
  pythonPath?: string;
}
const audioExtensions = new Set(['.wav', '.flac', '.mp3', '.m4a', '.ogg', '.opus']);
const installationMessage =
  'Run bundled Python scripts/setup-voice.py to install the local voice worker and fixed official models.';
// One process owns the GPU at a time, even across multiple VoiceStudio instances.
// The Python worker also takes an OS file lock for independent Node processes.
let activeGpuJob = false;

/** Offline VC/SVC, NOT text-to-speech, composition, or native QQ/WeChat voice-message sending.
 * convert accepts only personal asset IDs. Missing reference never substitutes a downloaded voice.
 * Phone TTS exported to WAV may be imported as a speech source; singing needs a sung/authorized source.
 * Results are private by default; the caller separately handles any sharing permission.
 */
export class VoiceStudio {
  private readonly workspace: string;
  private readonly timeoutMs: number;
  constructor(private readonly options: VoiceStudioOptions) {
    this.workspace = resolve(options.workspace);
    this.timeoutMs = Math.max(1000, Math.min(15 * 60_000, options.timeoutMs ?? 10 * 60_000));
  }

  async convert(
    sourceId: string,
    referenceId: string | undefined,
    mode: VoiceMode,
    options: { signal?: AbortSignal } = {},
  ): Promise<VoiceResult> {
    if (options.signal?.aborted)
      return { status: 'cancelled', message: 'Voice conversion cancelled.' };
    if (!referenceId)
      return {
        status: 'needs-reference',
        message: 'Add an authorized personal reference audio asset (1–25 seconds).',
      };
    const validId = (value: unknown): value is string =>
      typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
    if (!validId(sourceId) || !validId(referenceId) || !['speech', 'singing'].includes(mode))
      return {
        status: 'invalid-input',
        message: 'Expected personal audio asset IDs and speech or singing mode.',
      };
    if (this.options.pythonPath !== undefined) {
      const python = this.options.pythonPath;
      let valid = false;
      try {
        valid =
          typeof python === 'string' &&
          isAbsolute(python) &&
          /^python(?:w|3(?:\.\d+)?)?(?:\.exe)?$/i.test(basename(python)) &&
          lstatSync(python).isFile();
      } catch {
        /* Missing/changed configured executable is not a fallback request. */
      }
      if (!valid)
        return {
          status: 'unavailable',
          message:
            'Configured voice Python must be an existing absolute Python executable; no PATH or default fallback is used.',
        };
    }
    if (activeGpuJob)
      return { status: 'busy', message: 'A local voice conversion is already running.' };
    activeGpuJob = true;
    let directory: string | undefined;
    const workerRoot = join(this.workspace, 'voice-worker');
    const jobsRoot = join(workerRoot, 'jobs');
    try {
      let inputs: { data: Buffer; extension: string; synthetic: boolean }[];
      try {
        inputs = [sourceId, referenceId].map((id) => {
          const { asset, path } = this.options.assets.path(id);
          const extension = extname(path).toLowerCase();
          if (
            asset.kind !== 'audio' ||
            !asset.mime.startsWith('audio/') ||
            !isAbsolute(path) ||
            !audioExtensions.has(extension)
          )
            throw new Error('Not an audio asset');
          const stat = lstatSync(path);
          if (
            stat.isSymbolicLink() ||
            !stat.isFile() ||
            stat.nlink !== 1 ||
            stat.size > 16 * 1024 * 1024
          )
            throw new Error('Untrusted audio');
          const data = readFileSync(path);
          if (
            data.length !== asset.bytes ||
            createHash('sha256').update(data).digest('hex') !== asset.sha256
          )
            throw new Error('Audio changed');
          return {
            data,
            extension,
            synthetic:
              asset.tags?.includes('synthetic') === true ||
              asset.origin?.startsWith('synthetic-technical-fixture') === true,
          };
        });
      } catch {
        return {
          status: 'invalid-input',
          message: 'Source/reference must be unchanged authorized personal local audio assets.',
        };
      }
      const python =
        this.options.pythonPath ??
        join(
          this.workspace,
          '.venv-voice',
          process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
        );
      const worker = join(workerRoot, 'worker.py');
      if (!existsSync(python) || !existsSync(worker))
        return { status: 'unavailable', message: installationMessage };
      mkdirSync(jobsRoot, { recursive: true });
      if (lstatSync(jobsRoot).isSymbolicLink() || realpathSync(jobsRoot) !== resolve(jobsRoot))
        throw new Error('Untrusted job directory');
      directory = mkdtempSync(join(jobsRoot, 'job-'));
      const source = join(directory, 'source' + inputs[0].extension),
        reference = join(directory, 'reference' + inputs[1].extension);
      writeFileSync(source, inputs[0].data, { flag: 'wx' });
      writeFileSync(reference, inputs[1].data, { flag: 'wx' });
      writeFileSync(join(directory, 'request.json'), JSON.stringify({ source, reference, mode }), {
        flag: 'wx',
      });
      if (options.signal?.aborted)
        return { status: 'cancelled', message: 'Voice conversion cancelled.' };
      const exit = await this.run(python, worker, directory, options.signal);
      if (exit === 'cancelled' || exit === 'timeout')
        return {
          status: exit,
          message:
            exit === 'timeout'
              ? 'Local voice conversion exceeded its time limit.'
              : 'Voice conversion cancelled.',
        };
      const resultPath = join(directory, 'result.json');
      if (!existsSync(resultPath) || lstatSync(resultPath).size > 16384)
        return { status: 'failed', message: 'Local voice worker exited without a valid result.' };
      const result: unknown = JSON.parse(readFileSync(resultPath, 'utf8'));
      if (!result || typeof result !== 'object') throw new Error('Invalid worker result');
      const value = result as Record<string, unknown>;
      if (value.status !== 'converted') {
        const allowed: VoiceFailureStatus[] = [
          'invalid-input',
          'unavailable',
          'busy',
          'failed',
          'out-of-memory',
        ];
        const status = allowed.includes(value.status as VoiceFailureStatus)
          ? (value.status as VoiceFailureStatus)
          : 'failed';
        // Worker errors are intentionally fixed messages, never tracebacks containing host paths/audio.
        const messages: Partial<Record<VoiceFailureStatus, string>> = {
          unavailable: installationMessage,
          'invalid-input':
            'Invalid audio: source must be 0.5–120 seconds and reference 1–25 seconds, decodable and non-silent.',
          busy: 'A local voice worker already owns the GPU.',
          'out-of-memory': 'Not enough free GPU memory; close other GPU tasks and retry.',
        };
        return {
          status,
          message:
            messages[status] ??
            'Local Seed-VC inference failed; inspect the local diagnostic log (no audio was uploaded).',
        };
      }
      if (exit !== 0)
        return { status: 'failed', message: 'Local voice worker failed; no audio was imported.' };
      const output = join(directory, 'converted.wav');
      const stat = lstatSync(output);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.nlink !== 1 ||
        stat.size < 44 ||
        stat.size > 16 * 1024 * 1024 ||
        realpathSync(output) !== resolve(output)
      )
        throw new Error('Untrusted output');
      const data = readFileSync(output);
      if (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE')
        throw new Error('Worker did not produce WAV');
      const m = value.metadata as Partial<VoiceMetadata> | undefined;
      if (
        !m ||
        m.engine !== 'seed-vc' ||
        m.localOnly !== true ||
        m.mode !== mode ||
        m.sampleRate !== (mode === 'singing' ? 44100 : 22050) ||
        !Number.isFinite(m.durationSeconds) ||
        !Number.isFinite(m.elapsedSeconds) ||
        !Number.isFinite(m.peakVramBytes) ||
        !Number.isFinite(m.diffusionSteps) ||
        typeof m.device !== 'string' ||
        !/^[a-f0-9]{40}$/.test(m.codeRevision ?? '') ||
        !/^[a-f0-9]{40}$/.test(m.modelRevision ?? '')
      )
        throw new Error('Invalid conversion metadata');
      if (options.signal?.aborted)
        return { status: 'cancelled', message: 'Voice conversion cancelled.' };
      const synthetic = inputs.some((input) => input.synthetic);
      const metadata = {
        ...m,
        sourceId,
        referenceId,
        ...(synthetic ? { syntheticFixture: true, notQualityAcceptance: true } : {}),
      } as VoiceMetadata;
      const asset = this.options.assets.add({
        title: `${synthetic ? 'SYNTHETIC technical' : 'Local'} ${mode === 'singing' ? 'singing voice' : 'speech voice'} conversion`,
        filename: 'converted.wav',
        data,
        kind: 'audio',
        tags: [
          'seed-vc',
          mode,
          'local-only',
          ...(synthetic ? ['synthetic', 'technical-fixture', 'not-personal-voice'] : []),
        ],
        origin: `seed-vc:${metadata.modelRevision};source=${sourceId};reference=${referenceId}`,
        shareable: false,
      });
      return { status: 'converted', assetId: asset.id, metadata };
    } catch {
      return {
        status: 'failed',
        message: 'Local voice conversion failed safely; no host audio was uploaded.',
      };
    } finally {
      activeGpuJob = false;
      if (
        directory &&
        relative(jobsRoot, directory).startsWith('job-') &&
        resolve(directory).startsWith(
          resolve(jobsRoot) + (process.platform === 'win32' ? '\\' : '/'),
        )
      ) {
        try {
          rmSync(directory, { recursive: true, force: true });
        } catch {
          /* A locked file can be cleaned on a later maintenance pass. */
        }
      }
    }
  }

  private run(
    python: string,
    worker: string,
    directory: string,
    signal?: AbortSignal,
  ): Promise<number | 'cancelled' | 'timeout'> {
    return new Promise((resolveResult) => {
      // Arguments contain only fixed local executables and a freshly-created job request; no shell, no source-derived CLI switches.
      const child = spawn(python, [worker, '--request', join(directory, 'request.json')], {
        cwd: this.workspace,
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          HF_HUB_OFFLINE: '1',
          TRANSFORMERS_OFFLINE: '1',
          HF_HUB_DISABLE_TELEMETRY: '1',
          DO_NOT_TRACK: '1',
          PYTHONNOUSERSITE: '1',
          PYTHONUNBUFFERED: '1',
        },
      });
      let reason: 'cancelled' | 'timeout' | undefined;
      const cancel = () => {
        reason = 'cancelled';
        child.kill('SIGKILL');
      };
      const timer = setTimeout(() => {
        reason = 'timeout';
        child.kill('SIGKILL');
      }, this.timeoutMs);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
      const finish = (code: number | null) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        resolveResult(reason ?? code ?? 1);
      };
      child.once('error', () => finish(1));
      child.once('close', finish); // Completion waits for actual process exit, releasing CUDA and its OS lock.
    });
  }
}
