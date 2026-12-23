# Voice Worker (`voice-worker/`)

This directory contains **two distinct Python workers** with different offline/security boundaries:

1. **`voice-worker/worker.py`** (`VoiceStudio`, `src/voice-studio.ts`): **strictly offline** personal voice conversion (VC / F0-conditioned SVC) over controlled `AssetLibrary` audio assets.
2. **`voice-worker/cover_worker.py`** (invoked by `src/character-voice.ts` when `characterVoice.singingProvider = "local-cover"`): **online-capable** local AI song cover pipeline (song search/download + stem separation + Seed-VC + mixdown).

> Note: Elsewhere in the repository, `src/huggingface-voice.ts` provides an explicit opt-in cloud Hugging Face `Plachta/Seed-VC` Space path (singing mode, controlled by `allowCloudVoice` and `voiceApiKeyEnv`), and `src/character-voice.ts` additionally supports cloud TTS/music providers (DashScope CosyVoice, MiniMax T2A/Music, kie.ai Suno) and shareable `voice_message` audio outputs.

---

## 1. Strict Offline VC / SVC (`voice-worker/worker.py` + `VoiceStudio`)

`worker.py` converts an **existing source audio asset** toward an authorized **reference audio asset**. It is not TTS, a composer, or direct QQ/WeChat sending. No celebrity/third-party sample voices are downloaded; a missing reference returns `needs-reference`.

```ts
const studio = new VoiceStudio({
  assets, // existing personal AssetLibrary instance (path/add)
  workspace: 'D:\\path\\to\\phone-life',
  timeoutMs: 600_000,
  // pythonPath: 'D:\\path\\to\\phone-life\\.venv-voice\\Scripts\\python.exe',
  // Explicit absolute Python path; missing/relative path never falls back to PATH.
});
const result = await studio.convert(sourceAssetId, referenceAssetId, 'speech', { signal });
// mode 'singing': F0-conditioned 44.1 kHz SVC (no automatic pitch shift)
```

- **Asset & path safety**: `AssetLibrary.path` validates collection membership, canonical path, and SHA-256. `VoiceStudio` copies inputs into a unique job directory and never accepts arbitrary host paths or URLs. Generated audio is private (`shareable: false`) by default.
- **Offline & hash verification**: Every run verifies `installed-models.json` and `installed-code.json` SHA-256 digests and detached Seed-VC revision (`51383efd921027683c89e5348211d93ff12ac2a8`) before loading, installs an allowlisted local-file resolver, and blocks all socket connects / DNS / `sendto` with HF/Transformers offline and telemetry disabled.
- **Runtime limits**: source 0.5–120 s, reference 1–25 s, 8–192 kHz, global mutex + cross-process `gpu.lock` (returns `busy`), conservative VRAM preflight (3 GiB speech / 4 GiB singing) with CPU fp32 fallback, abort/timeout kills the one-shot worker and releases CUDA memory. Diagnostic tracebacks stay in `voice-worker/last-diagnostic.log`.

---

## 2. Local AI Song Cover Pipeline (`voice-worker/cover_worker.py`)

Invoked by `src/character-voice.ts` for `singingProvider: "local-cover"`. **This worker does NOT share `worker.py`'s strict offline or asset-only invariants:**

- **Network access**: Does **not** block sockets; may query Bilibili web/search API (`api.bilibili.com`) and invoke `yt_dlp` (`bilisearch5:`, `ytsearch5:`, or direct `http(s)://` URLs) to search and download song audio when given a query/URL.
- **Additional dependencies & models**: Uses `yt_dlp`, `imageio_ffmpeg`, and `torchaudio.pipelines.HDEMUCS_HIGH_MUSDB_PLUS` (vocal/accompaniment separation, cached under `voice-worker/models/torch`), which are **not** pinned in `voice-worker/requirements.txt` or `voice-worker/models.lock.json`.
- **Input/pitch/hash differences**: Accepts direct local file paths (`reference`, `sourceFile`), checks only that `vendor/seed-vc/inference.py` exists (does **not** run `installed-code.json` / `installed-models.json` SHA-256 verification), supports `autoPitch` (default `true`) and `pitchShift` (`-12..12`), outputs `cover.mp3`, and writes diagnostics to `voice-worker/last-cover.log`.
- **Packaging note**: `package.json` `files` currently lists `voice-worker/worker.py` and does not include `voice-worker/cover_worker.py`.

---

## Installation (isolated `.venv-voice`)

Run from the workspace using the bundled or explicit Python (3.12 matches the pinned CUDA profile; requires `git` on `PATH` for sparse Seed-VC checkout):

```powershell
& 'D:\path\to\phone-life\runtime\python\python.exe' scripts/setup-voice.py
```

This creates `.venv-voice`, a detached **filtered, code-only sparse** Seed-VC checkout under `voice-worker/vendor/seed-vc` (excluding upstream `examples` and `assets`), installs stable Torch/Torchaudio 2.4.0 CUDA 12.1 on Windows via `scripts/setup-voice-cuda.py`, and downloads the pinned model allowlist in [`models.lock.json`](models.lock.json) under `voice-worker/models`.

If pip's default wheel origin is slow, resume the SHA-256-verified official wheel and prefetch models separately:

```powershell
.\.venv-voice\Scripts\python.exe -u scripts/setup-voice-cuda.py
.\.venv-voice\Scripts\python.exe -u scripts/setup-voice.py --skip-packages
```

Do not bundle `.venv-voice`, model weights, downloads, fixtures, job directories, or vendor git history in release packages. Keep upstream licenses (Seed-VC GPL-3.0, Whisper-small Apache-2.0, BigVGAN MIT, CAM++ Apache-2.0, RMVPE MIT) intact if redistributing.

## Pinned upstream provenance (`worker.py`)

- [Seed-VC](https://github.com/Plachtaa/seed-vc/tree/51383efd921027683c89e5348211d93ff12ac2a8) (GPL-3.0): v1 speech 22,050 Hz (25 steps) / F0-conditioned singing 44,100 Hz `ft_ema_v2` (30 steps).
- [OpenAI Whisper-small](https://huggingface.co/openai/whisper-small/tree/973afd24965f72e36ca33b3055d56a652f456b4d) (Apache-2.0): local content encoder only.
- [NVIDIA BigVGAN 22 kHz](https://huggingface.co/nvidia/bigvgan_v2_22khz_80band_256x/tree/633ff708ed5b74903e86ff1298cf4a98e921c513) & [44 kHz](https://huggingface.co/nvidia/bigvgan_v2_44khz_128band_512x/tree/95a9d1dcb12906c03edd938d77b9333d6ded7dfb) (MIT).
- [FunASR CAM++](https://huggingface.co/funasr/campplus/tree/e4b6ede7ce16997aff4ae69fbca1f0175e2afede) (Apache-2.0) & [RMVPE `rmvpe.pt`](https://huggingface.co/lj1995/VoiceConversionWebUI/tree/e6d0c1a17da07c33557852f9dfa2bd44cc75737d) (MIT).
- Machine-readable revisions & SHA-256 pins: [`models.lock.json`](models.lock.json), [`constraints.txt`](constraints.txt).

## Tests & technical fixtures (`worker.py`)

```powershell
node --import tsx --test tests/voice-studio.test.ts
.\.venv-voice\Scripts\python.exe voice-worker/test_worker.py
# Synthetic local fixtures (technical execution checks only, not timbre acceptance):
.\scripts\setup-voice-fixtures.ps1
.\.venv-voice\Scripts\python.exe scripts/setup-voice-singing-fixture.py
$env:VOICE_INTEGRATION='1'; node --import tsx --test tests/voice-studio.test.ts
```

Baseline CUDA fixture runs (RTX 4060 Laptop 8 GiB, `torch 2.4.0+cu121`) are archived in `fixtures/converted-synthetic-*.{wav,json}` (explicitly tagged `syntheticFixture` / `notQualityAcceptance`).
