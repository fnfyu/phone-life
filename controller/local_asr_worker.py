"""Persistent local JSONL ASR; input PCM is memory-only, mono S16LE 16 kHz.
No network inference or model downloads. Use scripts/setup-asr.py explicitly first.
Commands: health; transcribe {pcmBase64,sampleRate:16000,startSample,language?}.
Segment timestamps are absolute within the capture session (startSample included).
Prefers local SenseVoice-Small (speech + emotion + BGM/laughter/applause events) when installed,
with automatic fallback to pinned faster-whisper-small.
"""
import argparse
import base64
import binascii
import importlib.metadata
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
REVISION = '536b0662742c02347bc0e980a01041f333bce120'
MODEL_DIR = ROOT / '.venv-asr' / 'models' / 'faster-whisper-small' / REVISION
SENSEVOICE_DIR = ROOT / '.venv-asr' / 'models' / 'sensevoice-small'
CUSTOM_MODEL_PATH = False
# Defaults are intentionally CPU/int8. No GPU detection may silently change them.
MODEL = None
SENSEVOICE_MODEL = None
ACTIVE_ENGINE = None
MAX_BYTES = 16000 * 2 * 30
MODEL_VERIFIED = False
MODEL_HASHES = {
    'model.bin': '3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671',
    'config.json': 'b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828',
    'tokenizer.json': 'fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab',
    'vocabulary.txt': '34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913',
}
EMOTION_MAP = {
    'HAPPY': 'happy',
    'SAD': 'sad',
    'ANGRY': 'angry',
    'NEUTRAL': 'neutral',
    'FEARFUL': 'fearful',
    'DISGUSTED': 'disgusted',
    'SURPRISED': 'surprised',
}
EVENT_MAP = {
    'BGM': 'BGM',
    'SPEECH': 'Speech',
    'LAUGHTER': 'Laughter',
    'APPLAUSE': 'Applause',
    'CRYING': 'Crying',
    'CRY': 'Crying',
    'COUGH': 'Cough',
    'SNEEZE': 'Sneeze',
    'BREATH': 'Breath',
}
TAG_RE = re.compile(r'<\|([^|]+)\|>')
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', TRANSFORMERS_OFFLINE='1')


def _sensevoice_available(directory: Path) -> bool:
    try:
        importlib.metadata.version('sherpa-onnx')
    except importlib.metadata.PackageNotFoundError:
        return False
    return (directory / 'model.int8.onnx').is_file() and (directory / 'tokens.txt').is_file()


def _whisper_available(directory: Path) -> tuple[bool, str | None]:
    try:
        version = importlib.metadata.version('faster-whisper')
    except importlib.metadata.PackageNotFoundError:
        version = None
    ready = version is not None and all(
        (directory / f).is_file() for f in ('model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt')
    )
    return ready, version


def _select_engine() -> tuple[str | None, Path | None]:
    if CUSTOM_MODEL_PATH:
        if _sensevoice_available(MODEL_DIR):
            return 'sensevoice-small', MODEL_DIR
        ready, _ = _whisper_available(MODEL_DIR)
        if ready:
            return 'faster-whisper-small', MODEL_DIR
        return None, None
    if _sensevoice_available(SENSEVOICE_DIR):
        return 'sensevoice-small', SENSEVOICE_DIR
    ready, _ = _whisper_available(MODEL_DIR)
    if ready:
        return 'faster-whisper-small', MODEL_DIR
    return None, None


def health():
    global MODEL_VERIFIED
    engine, selected_dir = _select_engine()
    _, fw_version = _whisper_available(MODEL_DIR)
    if engine == 'faster-whisper-small' and selected_dir is not None and not MODEL_VERIFIED:
        for filename, expected in MODEL_HASHES.items():
            with (selected_dir / filename).open('rb') as stream:
                digest = hashlib.file_digest(stream, 'sha256').hexdigest()
            if digest != expected:
                raise RuntimeError('Local model does not match the pinned official small revision')
        MODEL_VERIFIED = True
    available = engine is not None
    loaded = (SENSEVOICE_MODEL is not None) if engine == 'sensevoice-small' else (MODEL is not None)
    return dict(
        available=available,
        engine=engine or 'none',
        model='sensevoice-small-int8' if engine == 'sensevoice-small' else 'Systran/faster-whisper-small',
        revision=REVISION,
        device='cpu',
        computeType='int8',
        loaded=loaded,
        supportsEmotion=engine == 'sensevoice-small',
        supportsAudioEvents=engine == 'sensevoice-small',
        rawAudioSaved=False,
        networkInference=False,
        fasterWhisper=fw_version,
        dependenciesAvailable=available or fw_version is not None,
    )


def _clean_tag(raw: str | None) -> str:
    if not raw:
        return ''
    m = TAG_RE.search(raw)
    return (m.group(1) if m else raw).strip().upper()


def _parse_sensevoice_meta(raw_emotion: str | None, raw_event: str | None, raw_lang: str | None):
    emo_key = _clean_tag(raw_emotion)
    emotion = EMOTION_MAP.get(emo_key)
    evt_key = _clean_tag(raw_event)
    mapped_event = EVENT_MAP.get(evt_key)
    events = [mapped_event] if mapped_event and mapped_event != 'Speech' else []
    lang_key = _clean_tag(raw_lang).lower()
    lang = lang_key if re.fullmatch(r'[a-z]{2,3}', lang_key) else None
    return emotion, events, lang


def _vad_speech_ranges(audio):
    try:
        from faster_whisper.vad import VadOptions, get_speech_timestamps
        chunks = get_speech_timestamps(
            audio,
            VadOptions(min_silence_duration_ms=400, speech_pad_ms=200),
            sampling_rate=16000,
        )
        return [(int(c['start']), int(c['end'])) for c in chunks if c['end'] > c['start']]
    except Exception:
        return [(0, len(audio))]


def _classify_non_speech_acoustic(audio, rms: float):
    import numpy as np
    if rms < 0.008 or len(audio) < 4000:
        return None
    frame = 1600
    energies = [
        float(np.sqrt(np.mean(audio[i : i + frame] ** 2)))
        for i in range(0, len(audio) - frame + 1, frame)
    ]
    if not energies:
        return None
    active_ratio = sum(1 for e in energies if e >= 0.006) / len(energies)
    if active_ratio < 0.35:
        return None
    return 'music-or-bgm' if active_ratio >= 0.6 else 'ambient-sound'


def _transcribe_sensevoice(audio, start_sample: int, language: str | None, model_dir: Path, started: float):
    global SENSEVOICE_MODEL, ACTIVE_ENGINE
    model_load_ms = 0
    if SENSEVOICE_MODEL is None:
        loading = time.monotonic()
        import sherpa_onnx
        SENSEVOICE_MODEL = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(model_dir / 'model.int8.onnx'),
            tokens=str(model_dir / 'tokens.txt'),
            num_threads=max(1, min(6, (os.cpu_count() or 4) // 2)),
            use_itn=True,
            language=language or 'auto',
            debug=False,
        )
        ACTIVE_ENGINE = 'sensevoice-small'
        model_load_ms = round((time.monotonic() - loading) * 1000)

    inference_started = time.monotonic()
    offset = start_sample / 16.0
    duration_ms = len(audio) / 16.0
    ranges = _vad_speech_ranges(audio)
    output = []
    detected_lang = language or 'zh'

    if ranges:
        for s_idx, e_idx in ranges:
            clip = audio[s_idx:e_idx]
            if len(clip) < 1600:
                continue
            stream = SENSEVOICE_MODEL.create_stream()
            stream.accept_waveform(16000, clip)
            SENSEVOICE_MODEL.decode_stream(stream)
            res = stream.result
            text = TAG_RE.sub('', (res.text or '')).strip()
            emotion, events, lang = _parse_sensevoice_meta(res.emotion, res.event, res.lang)
            if lang:
                detected_lang = lang
            if not text and not events:
                continue
            start_ms = round(offset + (s_idx / 16.0))
            end_ms = round(offset + (e_idx / 16.0))
            boundary_cut = bool((e_idx / 16000.0) >= (len(audio) / 16000.0) - 0.25)
            acoustic = 'speech+bgm' if ('BGM' in events and text) else ('speech' if text else 'sound-event')
            seg = dict(
                text=text if text else ('[' + '/'.join(events) + ']'),
                startMs=start_ms,
                endMs=end_ms,
                confidence=0.88 if text else 0.72,
                uncertain=bool(boundary_cut or not text),
                boundaryCut=boundary_cut,
                acoustic=acoustic,
            )
            if emotion:
                seg['emotion'] = emotion
            if events:
                seg['audioEvents'] = events
            output.append(seg)
    else:
        import numpy as np
        rms = float(np.sqrt(np.mean(audio * audio)))
        acoustic = _classify_non_speech_acoustic(audio, rms)
        if acoustic:
            # Probe SenseVoice for event tags only (never emit hallucinated speech text when VAD found no speech).
            probe = audio[: min(len(audio), 16000 * 6)]
            stream = SENSEVOICE_MODEL.create_stream()
            stream.accept_waveform(16000, probe)
            SENSEVOICE_MODEL.decode_stream(stream)
            res = stream.result
            emotion, events, _ = _parse_sensevoice_meta(res.emotion, res.event, res.lang)
            if acoustic == 'music-or-bgm' and 'BGM' not in events:
                events = ['BGM', *events]
            elif not events:
                events = ['Ambient']
            label = '[持续音乐/BGM，无人声]' if 'BGM' in events else ('[' + '/'.join(events) + '，无人声]')
            seg = dict(
                text=label,
                startMs=round(offset),
                endMs=round(offset + duration_ms),
                confidence=0.7,
                uncertain=True,
                boundaryCut=False,
                acoustic=acoustic,
                audioEvents=events[:6],
            )
            if emotion and emotion != 'neutral':
                seg['emotion'] = emotion
            output.append(seg)

    return dict(
        segments=output,
        language=detected_lang,
        engine='sensevoice-small',
        durationMs=duration_ms,
        latencyMs=round((time.monotonic() - started) * 1000),
        inferenceMs=round((time.monotonic() - inference_started) * 1000),
        modelLoadMs=model_load_ms,
        rawAudioSaved=False,
        networkInference=False,
        modelRevision='sensevoice-small-int8',
    )


def transcribe(request):
    global MODEL, ACTIVE_ENGINE
    started = time.monotonic()
    model_load_ms = 0
    if request.get('sampleRate') != 16000:
        raise ValueError('Only mono 16000 Hz S16LE is accepted')
    start_sample = request.get('startSample', 0)
    if isinstance(start_sample, bool) or not isinstance(start_sample, int) or start_sample < 0:
        raise ValueError('Invalid startSample')
    encoded = request.get('pcmBase64')
    if not isinstance(encoded, str) or len(encoded) > ((MAX_BYTES + 2) // 3) * 4:
        raise ValueError('PCM input must be base64 and at most 30 seconds')
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError('Invalid base64 PCM') from error
    if not data or len(data) % 2 or len(data) > MAX_BYTES:
        raise ValueError('Invalid PCM length')
    import numpy as np
    audio = np.frombuffer(data, dtype='<i2').astype(np.float32) / 32768.0
    # Silence is measured evidence, not a successful invented transcript.
    peak = float(np.max(np.abs(audio)))
    rms = float(np.sqrt(np.mean(audio * audio)))
    if peak < 0.0001:
        return dict(segments=[], durationMs=len(audio) / 16, signal='silent', rms=rms, rawAudioSaved=False)
    language = request.get('language')
    if language is not None and (not isinstance(language, str) or not language.isalpha() or len(language) > 3):
        raise ValueError('Invalid language')
    info_health = health()
    if not info_health['available']:
        raise RuntimeError('Pinned local ASR model is not installed; run scripts/setup-asr.py')
    engine, selected_dir = _select_engine()
    if engine == 'sensevoice-small' and selected_dir is not None:
        return _transcribe_sensevoice(audio, start_sample, language, selected_dir, started)
    if MODEL is None:
        loading = time.monotonic()
        from faster_whisper import WhisperModel
        MODEL = WhisperModel(str(selected_dir or MODEL_DIR), device='cpu', compute_type='int8', cpu_threads=max(1, min(8, (os.cpu_count() or 4) // 2)), local_files_only=True)
        ACTIVE_ENGINE = 'faster-whisper-small'
        model_load_ms = round((time.monotonic() - loading) * 1000)
    inference_started = time.monotonic()
    segments, info = MODEL.transcribe(audio, language=language, beam_size=5, temperature=0.0,
        vad_filter=True, vad_parameters=dict(min_silence_duration_ms=500, speech_pad_ms=200),
        condition_on_previous_text=False, word_timestamps=True, hallucination_silence_threshold=1.0)
    output = []
    offset = start_sample / 16
    for segment in segments:
        text = segment.text.strip()
        if not text:
            continue
        confidence = max(0.0, min(1.0, math.exp(segment.avg_logprob)))
        boundary_cut = bool(segment.end >= len(audio) / 16000 - 0.25)
        output.append(dict(text=text, startMs=round(offset + max(0, segment.start) * 1000), endMs=round(offset + min(len(audio) / 16000, segment.end) * 1000),
                           confidence=confidence, uncertain=bool(segment.avg_logprob < -0.5 or segment.no_speech_prob > 0.3 or boundary_cut),
                           boundaryCut=boundary_cut, acoustic='speech',
                           avgLogprob=segment.avg_logprob, noSpeechProbability=segment.no_speech_prob))
    if not output:
        acoustic = _classify_non_speech_acoustic(audio, rms)
        if acoustic:
            output.append(dict(
                text='[持续音乐/BGM，无人声]' if acoustic == 'music-or-bgm' else '[环境声音，无人声]',
                startMs=round(offset),
                endMs=round(offset + len(audio) / 16.0),
                confidence=0.65,
                uncertain=True,
                boundaryCut=False,
                acoustic=acoustic,
                audioEvents=['BGM'] if acoustic == 'music-or-bgm' else ['Ambient'],
            ))
    return dict(segments=output, language=info.language, languageProbability=info.language_probability,
                engine='faster-whisper-small',
                durationMs=len(audio) / 16, latencyMs=round((time.monotonic() - started) * 1000),
                inferenceMs=round((time.monotonic() - inference_started) * 1000), modelLoadMs=model_load_ms,
                rawAudioSaved=False, networkInference=False, modelRevision=REVISION)


def handle(request):
    command = request.get('command', 'transcribe')
    if command == 'health':
        return health()
    if command == 'transcribe':
        return transcribe(request)
    raise ValueError('Unknown ASR command')


def main():
    global MODEL_DIR, CUSTOM_MODEL_PATH
    parser = argparse.ArgumentParser()
    parser.add_argument('--probe', action='store_true')
    parser.add_argument('--model-path', type=Path)
    args = parser.parse_args()
    if args.model_path is not None:
        if not args.model_path.is_absolute():
            parser.error('--model-path must be an absolute local directory')
        MODEL_DIR = args.model_path.resolve()
        CUSTOM_MODEL_PATH = True
    if args.probe:
        result = health()
        print(json.dumps(result), flush=True)
        return 0 if result['available'] else 2
    # readline has a hard bound; malformed huge requests cannot allocate unbounded memory.
    while True:
        line = sys.stdin.buffer.readline(1400001)
        if not line:
            return 0
        request = {}
        response_id = None
        try:
            if len(line) > 1400000 or not line.endswith(b'\n'):
                raise ValueError('ASR request exceeds bounded JSONL message')
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError('ASR request must be an object')
            candidate = request.get('id')
            if candidate is not None and (not isinstance(candidate, (str, int)) or isinstance(candidate, bool) or len(str(candidate)) > 128):
                raise ValueError('Invalid bounded request id')
            response_id = candidate
            result = handle(request)
            response = dict(id=response_id, ok=True, **result)
            encoded_response = json.dumps(response, ensure_ascii=False, allow_nan=False)
        except Exception as error:
            response = dict(id=response_id, ok=False,
                            error={'type': type(error).__name__, 'message': str(error)[:500]}, segments=[])
            encoded_response = json.dumps(response, ensure_ascii=False)
        print(encoded_response, flush=True)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    raise SystemExit(main())
