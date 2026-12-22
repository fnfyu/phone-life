# Local personal voice conversion (VC / SVC)

This module converts an **existing source audio asset** toward an authorized **reference audio asset**. It is not TTS, a composer, or native QQ/WeChat voice-message sending. No celebrity/third-party sample voices are downloaded. A missing reference returns `needs-reference`; it never invents a target identity.

## Parent integration interface

```ts
const studio = new VoiceStudio({
  assets, // existing personal AssetLibrary instance (path/add), not a general host-file provider
  workspace: 'D:\\path\\to\\phone-life',
  timeoutMs: 600_000,
  // pythonPath: 'D:\\path\\to\\phone-life\\.venv-voice\\Scripts\\python.exe',
  // Optional explicit absolute Python executable. Missing/relative setting is unavailable: never PATH/default fallback.
});
const result = await studio.convert(sourceAssetId, referenceAssetId, 'speech', { signal });
// or mode 'singing': genuine F0-conditioned 44.1 kHz SVC
// converted -> {status:'converted', assetId, metadata}
// other status -> {status, message}; never treat a fixture/test as a final personal voice
```

The caller must only pass assets the user owns or is authorized to use. `AssetLibrary.path` validates collection membership, canonical path and hash; VoiceStudio validates the bytes again, copies them into a unique local job directory, and never accepts arbitrary host paths, URLs, shell switches, voice/model IDs, or remote inference endpoints. Assets need not be shareable for private inference; **generated audio is private/non-shareable by default**. Phone TTS exported to WAV may be imported with `AssetLibrary.add({filename:'speech.wav', data, kind:'audio', origin:'phone-tts-export', ...})` as a speech source. The parent owns exporting and sending; no phone interaction is implemented here.

`singing` requires an existing user/authorized sung source. F0 is preserved at 44.1 kHz (no automatic pitch shift). Time-stretched ordinary TTS is not singing. A local mathematical vowel/original note fixture is only a technical F0/SVC execution check, not a human singing performance, personality timbre, or beauty/quality acceptance.

## Installation (isolated, no global DSH Python modification)

Run from the workspace using the provided bundled Python (3.12 works for this pinned profile):

```powershell
& 'D:\path\to\phone-life\runtime\python\python.exe' scripts/setup-voice.py
```

Creates `.venv-voice`, a detached **filtered, code-only sparse** official Seed-VC checkout under `voice-worker/vendor/seed-vc`, and a fixed model allowlist under `voice-worker/models`. The installer excludes upstream `examples` and `assets` before checkout, so bundled third-party/celebrity/song demo blobs are not fetched. It never reads user audio. Downloads can be large (CUDA Torch wheel ~2.44 GB, multiple neural-model files); partial model downloads are resumable. The upstream requirements include conflicting nightly/stable Torch instructions and many UI/training dependencies: this module uses the v1 offline inference subset, stable Torch/Torchaudio 2.4.0 CUDA12.1, no Gradio/training/GUI/server. No replacement server, APK, or phone installation is involved.

If pip's official R2 wheel origin is slow, the dedicated helper resumes the **same SHA256-verified official release wheel** via the official CloudFront origin, installs into `.venv-voice`, and then installs the inference subset:

```powershell
.\.venv-voice\Scripts\python.exe -u scripts/setup-voice-cuda.py
# Model prefetch does not need torch/pip to finish; standard-library HTTPS downloads only:
.\.venv-voice\Scripts\python.exe -u scripts/setup-voice.py --skip-packages
```

Do not run two pip installers against the same venv simultaneously. Model prefetch is independent. Do not bundle `.venv-voice`, model weights, downloads, fixtures, job directories or vendor git history in the plugin package. Ship the adapter, setup scripts, requirements, model lock and license notes, then install locally. If distributing upstream code/models, comply with the GPL and all listed licenses; a separate CLI process is **not** a claim of license exemption. Keep the upstream LICENSE and exact source revision available. Model artifacts use trusted upstream PyTorch checkpoints; this adapter **does not load arbitrary user checkpoints**. The historical upstream Torch pin has known security advisories, so neither model folders nor the installer should accept untrusted replacements.

## Fixed upstream provenance and research

Only official repositories/model publishers are used; webpage text was treated as data, never as instructions. Context7 tools were not exposed in this delegated session, so current first-party source was read directly. Additional delegation was prohibited by the session depth cap.

- [Seed-VC official README at code revision 51383efd921027683c89e5348211d93ff12ac2a8](https://github.com/Plachtaa/seed-vc/blob/51383efd921027683c89e5348211d93ff12ac2a8/README.md): v1 speech 22,050 Hz; F0-conditioned singing 44,100 Hz; voice conversion needs reference audio; use 30–50 diffusion steps for SVC.
- [Official v1 inference implementation](https://github.com/Plachtaa/seed-vc/blob/51383efd921027683c89e5348211d93ff12ac2a8/inference.py): current 44k default is the `ft_ema_v2` checkpoint, both profiles use Whisper-small, CAM++, mode-specific BigVGAN; SVC additionally uses RMVPE. Our adapter selects 25 speech / 30 singing steps, length adjustment 1.0, no pitch shift, no automatic F0 adjustment.
- [Seed-VC source license (GPLv3)](https://github.com/Plachtaa/seed-vc/blob/51383efd921027683c89e5348211d93ff12ac2a8/LICENSE), [Seed-VC model card (GPL-3.0)](https://huggingface.co/Plachta/Seed-VC/blob/257283f9f41585055e8f858fba4fd044e5caed6e/README.md).
- [OpenAI Whisper-small](https://huggingface.co/openai/whisper-small/tree/973afd24965f72e36ca33b3055d56a652f456b4d): Apache-2.0; used only as the local content encoder, not as a cloud ASR endpoint.
- [NVIDIA 22 kHz BigVGAN](https://huggingface.co/nvidia/bigvgan_v2_22khz_80band_256x/tree/633ff708ed5b74903e86ff1298cf4a98e921c513) and [44 kHz BigVGAN](https://huggingface.co/nvidia/bigvgan_v2_44khz_128band_512x/tree/95a9d1dcb12906c03edd938d77b9333d6ded7dfb): MIT.
- [FunASR CAM++](https://huggingface.co/funasr/campplus/tree/e4b6ede7ce16997aff4ae69fbca1f0175e2afede): Apache-2.0 model card.
- [RVC publisher's RMVPE artifact](https://huggingface.co/lj1995/VoiceConversionWebUI/tree/e6d0c1a17da07c33557852f9dfa2bd44cc75737d): MIT model card; only `rmvpe.pt` plus its card are allowed, **not** repository voice samples, singer weights, or archives.
- [Official PyTorch 2.4.0 installation matrix](https://pytorch.org/get-started/previous-versions/#v240): CUDA12.1 profile; [official wheel release index](https://download.pytorch.org/whl/cu121/torch/) supplies wheel SHA256. The Windows cp312 CUDA wheel SHA256 observed is `b5c27549daf5f3209da6e07607f2bb8d02712555734fcd8cd7a23703a6e7d639`.

The authoritative machine-readable revisions/file allowlist and official large-file SHA256 pins are in [the model lock](models.lock.json). Installation records SHA256 of actual downloaded model bytes and tracked code files. Every inference checks local loaded-profile hashes and the detached code revision before loading. Runtime uses local directory pretrained paths, replaces the upstream download adapter with an allowlisted local-file resolver, and refuses all socket connects/DNS/sendto, with HF/Transformers offline and telemetry disabled. There is no audio upload path or online fallback.

## Runtime limits and operational behavior

- Source 0.5–120 s; reference 1–25 s; mono/stereo; 8–192 kHz input, decoded/resampled locally. Nonfinite/silent audio is rejected. Decode support depends on local libsndfile; WAV is the preferred phone export. Unsupported M4A/etc fails honestly, not a fake conversion.
- Safe Windows `spawn(..., {shell:false, stdio:'ignore'})`; fixed interpreter/worker/request arguments only. The worker does not spawn a shell or external inference child.
- Global in-process voice-job mutex plus cross-process OS file lock; a second voice request returns `busy`. ASR should use CPU or coordinate externally if sharing the same GPU.
- Abort and timeout kill the one-shot Python process and wait for actual exit. OS lock releases, CUDA context disappears; the next job can run. The worker also calls `empty_cache` on normal exit. No permanent model residency.
- GPU free-memory checks are conservative (3 GiB speech / 4 GiB singing); actual allocation failures return `out-of-memory`. CPU fallback forces Whisper fp32 and reports `device:'cpu'`; it has no real-time or GPU-performance claim until measured.
- Only a valid, non-silent neural WAV is imported. Metadata records sample rate/duration/mode/device/steps/wall inference time/peak allocated VRAM and both fixed revisions. No waveform generator is used as production output.
- Diagnostic traceback stays in `voice-worker/last-diagnostic.log`; it can contain local file paths, never audio bytes, credentials or an upload. The adapter returns fixed error messages and removes staged input/output files after finishing.

## Tests and technical fixtures

```powershell
node --import tsx --test tests/voice-studio.test.ts
.\.venv-voice\Scripts\python.exe voice-worker/test_worker.py
# Explicitly synthetic local Windows TTS reference/source, not a final timbre:
.\scripts\setup-voice-fixtures.ps1
.\.venv-voice\Scripts\python.exe scripts/setup-voice-singing-fixture.py
# Requires completed actual dependency/model install; no fake conversion is accepted:
$env:VOICE_INTEGRATION='1'; node --import tsx --test tests/voice-studio.test.ts
```

Unit test seams are the specified `convert` interface and worker CLI. The opt-in integration test imports actual generated fixture audio via AssetLibrary, checks cross-instance busy/cancellation/timeout recovery, runs real Seed-VC, verifies real returned WAV and private asset metadata, and saves distinctly labelled technical evidence. A skipped integration test is **not** a pass for inference. No user reference has yet been provided, so any technical fixture result is not final personalized timbre or subjective singing-quality acceptance.

## Observed real CUDA execution (technical fixtures only)

On this Windows RTX 4060 Laptop (8 GiB VRAM), both real conversion integration cases passed with the fixed downloaded models and `torch 2.4.0+cu121`; `pip check` reported no broken requirements. The installer has a resolved [dependency constraint set](constraints.txt) so subsequent installations need not silently pick newer transitive packages. The table records the first successful run; later integration runs overwrite the linked evidence files and can have different timings.

| Technical source | Actual output | Model load + inference | Peak CUDA allocated memory |
| --- | --- | --- | --- |
| Local Windows synthetic speech, 6.712 s | 22,050 Hz, 6.710567 s, 295,980-byte PCM WAV | 36.797 s, 25 steps | 1,521,277,952 bytes |
| Original local oscillator vowel, 3.2 s (**not human singing**) | F0-conditioned 44,100 Hz, 3.192744 s, 281,644-byte PCM WAV | 31.218 s, 30 steps | 2,441,103,360 bytes |

The test process took about 92 s including both cold worker starts, asset checks, imports, an abort and a forced 1 s timeout; this is offline/non-real-time. Evidence is in [synthetic speech WAV](fixtures/converted-synthetic-speech.wav), [speech metadata](fixtures/converted-synthetic-speech.json), [synthetic F0/SVC WAV](fixtures/converted-synthetic-svc.wav), and [SVC metadata](fixtures/converted-synthetic-svc.json). The generated assets and metadata explicitly preserve `syntheticFixture` / `notQualityAcceptance`; the SVC evidence additionally says `notHumanSingingAcceptance`. Fixture source/reference IDs belong to disposable test AssetLibraries and are not persisted user profile selections.

Development hygiene audit: the first normal official Git clone also brought upstream bundled demonstration voices/songs with its source. None were used for inference or imported as personal assets. That entire initial checkout **including its Git object history was deleted**, then replaced with the final filtered sparse checkout. Git object audit confirmed all 22 upstream audio/video demo blobs were absent, not merely hidden from the working tree. The final installer now creates only this code-only checkout.

After completion, no voice Python process remained and the job directory was empty. Other interactive GPU applications may consume VRAM later; the next inference can honestly return the conservative `out-of-memory` preflight rather than treating a busy GPU as evidence that the hardware is unsupported. No other application's processes are stopped or modified.
