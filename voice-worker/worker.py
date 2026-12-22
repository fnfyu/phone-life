"""One-shot, offline Seed-VC CLI. Only staged job audio is accepted; no shell/network.
GPL-3.0 upstream is a separate fixed checkout. This adapter does not modify it.
"""
import argparse
import contextlib
import gc
import hashlib
import json
import os
from pathlib import Path
import socket
import sys
import time
import traceback

ROOT = Path(__file__).resolve().parent
LOCK = json.loads((ROOT / 'models.lock.json').read_text(encoding='utf-8'))
os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', DO_NOT_TRACK='1')


def deny_network(*args, **kwargs):
    raise PermissionError('Network access is forbidden in the local voice worker')

# Inference has no online fallback, even if a dependency ignores HF offline flags.
socket.socket.connect = deny_network
socket.socket.connect_ex = deny_network
socket.socket.sendto = deny_network
socket.create_connection = deny_network
socket.getaddrinfo = deny_network


def validate_request(request):
    if request.name != 'request.json' or request.is_symlink() or request.stat().st_size > 4096:
        raise ValueError('Invalid job request.')
    data = json.loads(request.read_text(encoding='utf-8'))
    if not isinstance(data, dict) or set(data) != {'mode', 'source', 'reference'}:
        raise ValueError('Expected only mode, source and reference fields.')
    if data.get('mode') not in ('speech', 'singing'):
        raise ValueError('Expected speech or singing mode.')
    for key in ('source', 'reference'):
        path = Path(data.get(key, ''))
        if not path.is_absolute() or path.parent.resolve() != request.parent.resolve() or path.is_symlink():
            raise ValueError('Only staged job audio is accepted.')
        if path.suffix.lower() not in ('.wav', '.flac', '.mp3', '.m4a', '.ogg', '.opus') or not path.is_file() or path.stat().st_size > 16 * 1024 * 1024 or path.stat().st_nlink != 1:
            raise ValueError('Invalid staged audio.')
    return data


@contextlib.contextmanager
def gpu_lock():
    # OS releases this lock even after forced cancellation/crash. No stale PID files.
    file = (ROOT / 'gpu.lock').open('a+b')
    try:
        file.seek(0)
        if os.name == 'nt':
            import msvcrt
            if file.read(1) == b'':
                file.write(b'0'); file.flush()
            file.seek(0)
            try:
                msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                raise BlockingIOError('GPU worker busy') from None
        else:
            import fcntl
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        file.close()


def model_dir(repo):
    return ROOT / 'models' / repo.replace('/', '--') / LOCK['models'][repo]['revision']


def verify_install(mode):
    vendor = ROOT / 'vendor/seed-vc'
    head = (vendor / '.git/HEAD').read_text(encoding='utf-8').strip()
    if head != LOCK['code']['revision']:
        raise FileNotFoundError('Pinned source checkout missing')
    code_manifest = json.loads((ROOT / 'installed-code.json').read_text(encoding='utf-8'))
    for item in code_manifest:
        file = vendor / item['filename']
        with file.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != item['sha256']:
                raise FileNotFoundError('Pinned source checkout changed')
    needed = {'Plachta/Seed-VC', 'openai/whisper-small', 'funasr/campplus',
              'nvidia/bigvgan_v2_44khz_128band_512x' if mode == 'singing' else 'nvidia/bigvgan_v2_22khz_80band_256x'}
    if mode == 'singing':
        needed.add('lj1995/VoiceConversionWebUI')
    records = json.loads((ROOT / 'installed-models.json').read_text(encoding='utf-8'))
    indexed = {(x['repo'], x['filename']): x for x in records}
    for repo in needed:
        spec = LOCK['models'][repo]
        for filename in spec['files']:
            if repo == 'Plachta/Seed-VC' and filename != 'README.md':
                if ('44k' in filename) != (mode == 'singing'):
                    continue
            record = indexed.get((repo, filename))
            if not record or record['revision'] != spec['revision']:
                raise FileNotFoundError('Pinned model manifest missing')
            official_digest = spec.get('sha256', {}).get(filename)
            if official_digest and record['sha256'] != official_digest:
                raise FileNotFoundError('Model manifest does not match official fixed-revision LFS hash')
            file = model_dir(repo) / filename
            if not file.is_file() or file.stat().st_size != record['bytes']:
                raise FileNotFoundError('Pinned model file missing or changed')
            with file.open('rb') as stream:
                if hashlib.file_digest(stream, 'sha256').hexdigest() != record['sha256']:
                    raise FileNotFoundError('Pinned model hash mismatch')
    return vendor


def capabilities():
    result = {'engine': 'seed-vc', 'localOnly': True, 'codeRevision': LOCK['code']['revision'],
              'modelRevision': LOCK['models']['Plachta/Seed-VC']['revision'], 'python': sys.version.split()[0],
              'installedModels': (ROOT / 'installed-models.json').is_file()}
    try:
        import torch
        result.update(torch=torch.__version__, cudaAvailable=torch.cuda.is_available(), cpuAvailable=True)
        if torch.cuda.is_available():
            free, total = torch.cuda.mem_get_info()
            result.update(device=torch.cuda.get_device_name(0), freeVramBytes=free, totalVramBytes=total)
        else:
            result.update(device='cpu', warning='CPU path is offline and potentially very slow; no real-time claim.')
    except (ImportError, OSError) as error:
        result.update(cudaAvailable=False, cpuAvailable=False, error=type(error).__name__)
    return result


def infer(data, job):
    # Decode/validate before loading any neural model. PCM output is a real neural conversion only.
    import numpy as np
    import soundfile as sf
    for key, minimum, maximum in [('source', 0.5, 120.0), ('reference', 1.0, 25.0)]:
        try:
            info = sf.info(data[key])
            duration = info.frames / info.samplerate
            if not minimum <= duration <= maximum or not 8000 <= info.samplerate <= 192000 or not 1 <= info.channels <= 2:
                raise ValueError('Audio duration, rate or channels outside limits')
            audio, _ = sf.read(data[key], dtype='float32', always_2d=True)
            if not np.isfinite(audio).all() or float(np.sqrt(np.mean(audio ** 2))) < 0.0001:
                raise ValueError('Audio must be finite and non-silent')
            # A fixed, safe WAV filename is all the upstream CLI receives.
            normalized = job / (key + '-normalized.wav')
            sf.write(normalized, audio.mean(axis=1), info.samplerate, subtype='PCM_16')
            data[key] = str(normalized)
        except (RuntimeError, sf.LibsndfileError):
            raise ValueError('Unsupported audio encoding') from None
    vendor = verify_install(data['mode'])
    import torch
    if torch.cuda.is_available():
        free, _ = torch.cuda.mem_get_info()
        if free < (4 if data['mode'] == 'singing' else 3) * 1024 ** 3:
            raise torch.cuda.OutOfMemoryError('Insufficient free VRAM for validated offline profile')
        torch.cuda.reset_peak_memory_stats()
    sys.path.insert(0, str(vendor))
    os.chdir(vendor)
    import yaml
    import inference
    singing = data['mode'] == 'singing'
    seed = model_dir('Plachta/Seed-VC')
    config_name = 'config_dit_mel_seed_uvit_whisper_base_f0_44k.yml' if singing else 'config_dit_mel_seed_uvit_whisper_small_wavenet.yml'
    checkpoint = 'DiT_seed_v2_uvit_whisper_base_f0_44k_bigvgan_pruned_ft_ema_v2.pth' if singing else 'DiT_seed_v2_uvit_whisper_small_wavenet_bigvgan_pruned.pth'
    config = yaml.safe_load((seed / config_name).read_text(encoding='utf-8'))
    config['model_params']['speech_tokenizer']['name'] = str(model_dir('openai/whisper-small'))
    vocoder_repo = 'nvidia/bigvgan_v2_44khz_128band_512x' if singing else 'nvidia/bigvgan_v2_22khz_80band_256x'
    config['model_params']['vocoder']['name'] = str(model_dir(vocoder_repo))
    config_path = job / 'local-config.yml'
    config_path.write_text(yaml.safe_dump(config), encoding='utf-8')

    def local_model(repo_id, model_filename='pytorch_model.bin', config_filename=None):
        if repo_id not in LOCK['models'] or model_filename not in LOCK['models'][repo_id]['files']:
            raise FileNotFoundError('Undeclared dependency model')
        model = model_dir(repo_id) / model_filename
        if config_filename is None:
            return str(model)
        if config_filename not in LOCK['models'][repo_id]['files']:
            raise FileNotFoundError('Undeclared config')
        return str(model), str(model_dir(repo_id) / config_filename)

    # Replace upstream download adapter, not upstream code. All pretrained names above are local folders.
    inference.load_custom_model_from_hf = local_model
    if not torch.cuda.is_available():
        # Upstream hardcodes Whisper fp16; use real fp32 on CPU rather than pretending CUDA exists.
        from transformers import WhisperModel
        original = WhisperModel.from_pretrained
        def cpu_whisper(*args, **kwargs):
            kwargs['torch_dtype'] = torch.float32
            kwargs['local_files_only'] = True
            return original(*args, **kwargs)
        WhisperModel.from_pretrained = cpu_whisper
    args = argparse.Namespace(source=data['source'], target=data['reference'], output=str(job / 'rendered'),
                              diffusion_steps=30 if singing else 25, length_adjust=1.0, inference_cfg_rate=0.7,
                              f0_condition=singing, auto_f0_adjust=False, semi_tone_shift=0,
                              checkpoint=str(seed / checkpoint), config=str(config_path), fp16=torch.cuda.is_available())
    started = time.monotonic()
    inference.main(args)
    outputs = list((job / 'rendered').glob('*.wav'))
    if len(outputs) != 1:
        raise RuntimeError('Expected one genuine converted WAV')
    converted, rate = sf.read(outputs[0], dtype='float32', always_2d=True)
    if rate != (44100 if singing else 22050) or not np.isfinite(converted).all() or len(converted) < rate // 4 or float(np.sqrt(np.mean(converted ** 2))) < 0.00001:
        raise RuntimeError('Invalid neural conversion output')
    sf.write(job / 'converted.wav', converted, rate, subtype='PCM_16')
    metadata = {'engine': 'seed-vc', 'mode': data['mode'], 'localOnly': True, 'sampleRate': rate,
                'durationSeconds': len(converted) / rate, 'device': str(inference.device),
                'elapsedSeconds': round(time.monotonic() - started, 3),
                'peakVramBytes': torch.cuda.max_memory_allocated() if torch.cuda.is_available() else 0,
                'diffusionSteps': args.diffusion_steps, 'codeRevision': LOCK['code']['revision'],
                'modelRevision': LOCK['models']['Plachta/Seed-VC']['revision']}
    return {'status': 'converted', 'metadata': metadata}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', type=Path)
    parser.add_argument('--probe', action='store_true')
    args = parser.parse_args()
    if args.probe:
        print(json.dumps(capabilities()))
        return 0
    if not args.request:
        parser.error('--request or --probe is required')
    # Preserve symlink check before resolving. Request location is a trusted CLI setting, never an asset ID.
    request = args.request.absolute()
    result = {'status': 'failed', 'message': 'Local inference failed.'}
    code = 2
    try:
        data = validate_request(request)
        with gpu_lock():
            # Store diagnostic trace locally without returning host paths/audio to callers.
            # No user audio is ever logged; the TS adapter removes the ephemeral job directory.
            with (ROOT / 'last-diagnostic.log').open('w', encoding='utf-8') as log, contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
                try:
                    result = infer(data, request.parent)
                    code = 0
                except Exception:
                    traceback.print_exc()
                    raise
    except BlockingIOError:
        result = {'status': 'busy', 'message': 'Another worker owns the GPU.'}
    except (ValueError, TypeError, json.JSONDecodeError):
        result = {'status': 'invalid-input', 'message': 'Only valid staged non-silent local audio within duration limits is accepted.'}
    except (FileNotFoundError, ImportError):
        result = {'status': 'unavailable', 'message': 'Install fixed official local dependencies and models with scripts/setup-voice.py.'}
    except Exception as error:
        if type(error).__name__ == 'OutOfMemoryError' or 'out of memory' in str(error).lower():
            result = {'status': 'out-of-memory', 'message': 'Insufficient free GPU memory.'}
        else:
            result = {'status': 'failed', 'message': 'Local Seed-VC inference failed. See local diagnostic log.'}
    finally:
        gc.collect()
        if 'torch' in sys.modules:
            torch = sys.modules['torch']
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
    (request.parent / 'result.json').write_text(json.dumps(result), encoding='utf-8')
    return code


if __name__ == '__main__':
    sys.exit(main())
