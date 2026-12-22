"""Persistent local JSONL ASR; input PCM is memory-only, mono S16LE 16 kHz.
No network inference or model downloads. Use scripts/setup-asr.py explicitly first.
Commands: health; transcribe {pcmBase64,sampleRate:16000,startSample,language?}.
Segment timestamps are absolute within the capture session (startSample included).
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
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
REVISION = '536b0662742c02347bc0e980a01041f333bce120'
MODEL_DIR = ROOT / '.venv-asr' / 'models' / 'faster-whisper-small' / REVISION
# Defaults are intentionally CPU/int8. No GPU detection may silently change them.
MODEL = None
MAX_BYTES = 16000 * 2 * 30
MODEL_VERIFIED = False
MODEL_HASHES = {
    'model.bin': '3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671',
    'config.json': 'b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828',
    'tokenizer.json': 'fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab',
    'vocabulary.txt': '34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913',
}
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', TRANSFORMERS_OFFLINE='1')


def health():
    global MODEL_VERIFIED
    try:
        version = importlib.metadata.version('faster-whisper')
    except importlib.metadata.PackageNotFoundError:
        version = None
    available = version is not None and all((MODEL_DIR / f).is_file() for f in ('model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt'))
    if available and not MODEL_VERIFIED:
        for filename, expected in MODEL_HASHES.items():
            with (MODEL_DIR / filename).open('rb') as stream:
                digest = hashlib.file_digest(stream, 'sha256').hexdigest()
            if digest != expected:
                raise RuntimeError('Local model does not match the pinned official small revision')
        MODEL_VERIFIED = True
    return dict(available=available,
                model='Systran/faster-whisper-small', revision=REVISION, device='cpu', computeType='int8',
                loaded=MODEL is not None, rawAudioSaved=False, networkInference=False,
                fasterWhisper=version, dependenciesAvailable=version is not None)


def transcribe(request):
    global MODEL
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
    if not health()['available']:
        raise RuntimeError('Pinned local ASR model is not installed; run scripts/setup-asr.py')
    if MODEL is None:
        loading = time.monotonic()
        from faster_whisper import WhisperModel
        MODEL = WhisperModel(str(MODEL_DIR), device='cpu', compute_type='int8', cpu_threads=max(1, min(8, (os.cpu_count() or 4) // 2)), local_files_only=True)
        model_load_ms = round((time.monotonic() - loading) * 1000)
    language = request.get('language')
    if language is not None and (not isinstance(language, str) or not language.isalpha() or len(language) > 3):
        raise ValueError('Invalid language')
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
                           boundaryCut=boundary_cut,
                           avgLogprob=segment.avg_logprob, noSpeechProbability=segment.no_speech_prob))
    return dict(segments=output, language=info.language, languageProbability=info.language_probability,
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
    global MODEL_DIR
    parser = argparse.ArgumentParser()
    parser.add_argument('--probe', action='store_true')
    parser.add_argument('--model-path', type=Path)
    args = parser.parse_args()
    if args.model_path is not None:
        if not args.model_path.is_absolute():
            parser.error('--model-path must be an absolute local directory')
        MODEL_DIR = args.model_path.resolve()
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
