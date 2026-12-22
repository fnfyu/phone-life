"""Local AI singing cover pipeline: optional song search/download -> HDemucs vocal separation -> Seed-VC 44.1kHz singing conversion -> vocal/accompaniment remix -> MP3."""
import argparse
import contextlib
import gc
import html
import http.cookiejar
import json
import math
import os
import re
import subprocess
import sys
import time
import traceback
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LOCK = json.loads((ROOT / 'models.lock.json').read_text(encoding='utf-8'))
TORCH_CACHE = ROOT / 'models' / 'torch'
os.environ.setdefault('TORCH_HOME', str(TORCH_CACHE))
os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')
os.environ.setdefault('DO_NOT_TRACK', '1')

AUDIO_EXTS = ('.wav', '.flac', '.mp3', '.m4a', '.ogg', '.opus', '.aac', '.webm')


@contextlib.contextmanager
def gpu_lock():
    file = (ROOT / 'gpu.lock').open('a+b')
    try:
        file.seek(0)
        if os.name == 'nt':
            import msvcrt
            if file.read(1) == b'':
                file.write(b'0')
                file.flush()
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


def get_ffmpeg():
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def run_ffmpeg(args, timeout=120):
    exe = get_ffmpeg()
    proc = subprocess.run(
        [exe, '-y', '-hide_banner', '-loglevel', 'error', *args],
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    if proc.returncode != 0:
        raise RuntimeError(f'ffmpeg failed: {(proc.stderr or proc.stdout).strip()[:240]}')


def capabilities():
    info = {
        'engine': 'seed-vc-cover',
        'separator': 'torchaudio-hdemucs',
        'seedVcInstalled': (ROOT / 'installed-models.json').is_file(),
        'hdemucsCached': TORCH_CACHE.exists() and any(TORCH_CACHE.rglob('*.pt*')),
        'python': sys.version.split()[0],
    }
    try:
        info['ffmpeg'] = get_ffmpeg()
    except Exception:
        info['ffmpeg'] = None
    try:
        import yt_dlp
        info['ytDlp'] = yt_dlp.version.__version__
    except Exception:
        info['ytDlp'] = None
    try:
        import torch
        info['torch'] = torch.__version__
        info['cudaAvailable'] = torch.cuda.is_available()
        if torch.cuda.is_available():
            free, total = torch.cuda.mem_get_info()
            info['device'] = torch.cuda.get_device_name(0)
            info['freeVramBytes'] = free
            info['totalVramBytes'] = total
        else:
            info['device'] = 'cpu'
    except Exception as e:
        info['cudaAvailable'] = False
        info['error'] = type(e).__name__
    return info


_BROWSER_UA = (
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
    'AppleWebKit/537.36 (KHTML, like Gecko) '
    'Chrome/131.0.0.0 Safari/537.36'
)

_AVOID_KEYWORDS = (
    '伴奏', '纯音乐', '钢琴', '吉他', '口琴', '二胡', '小提琴', '古筝', '笛子',
    '教学', '教程', '翻唱', 'cover', 'dj版', 'dj ', ' dj', '鬼畜', 'reaction',
    '卡拉ok', 'ktv', '消音', '乐器', '简谱', '串烧', '合集', '循环', '1小时',
    '一小时', 'bgm', 'instrumental', 'karaoke',
)

_SOFT_PENALTY_KEYWORDS = ('试听', '音响', '大声听', 'live', '现场', '演唱会')

_PREFER_KEYWORDS = (
    '原唱', '官方', 'official', 'mv', 'hi-res', '无损', 'flac', '歌词', '音源',
)


def _strip_html(text: str) -> str:
    return html.unescape(re.sub(r'<[^>]+>', '', str(text or ''))).strip()


def _parse_duration_seconds(raw) -> int | None:
    if isinstance(raw, (int, float)):
        return int(raw)
    text = str(raw or '').strip()
    if not text:
        return None
    parts = text.split(':')
    try:
        nums = [int(p) for p in parts]
    except ValueError:
        return None
    if len(nums) == 2:
        return nums[0] * 60 + nums[1]
    if len(nums) == 3:
        return nums[0] * 3600 + nums[1] * 60 + nums[2]
    return nums[0] if len(nums) == 1 else None


def _score_song_candidate(title: str, duration: int | None, play: int = 0) -> float:
    lower = title.lower()
    score = 0.0
    for kw in _AVOID_KEYWORDS:
        if kw in lower:
            score -= 40.0
    for kw in _SOFT_PENALTY_KEYWORDS:
        if kw in lower:
            score -= 12.0
    for kw in _PREFER_KEYWORDS:
        if kw in lower:
            score += 8.0
    if duration is not None:
        if 120 <= duration <= 360:
            score += 15.0
        elif 60 <= duration <= 420:
            score += 6.0
        elif duration < 45:
            score -= 25.0
    if play > 0:
        score += min(18.0, math.log10(max(play, 10)) * 3.0)
    return score


def _search_bilibili_candidates(query: str, max_duration: int = 420, limit: int = 6):
    # 通过常规匿名访问主站获取标准会话 cookie（buvid3 / b_nut），避免 yt-dlp 内置 bilisearch 触发 412
    cj = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    opener.addheaders = [
        ('User-Agent', _BROWSER_UA),
        ('Referer', 'https://www.bilibili.com/'),
        ('Accept-Language', 'zh-CN,zh;q=0.9'),
    ]
    with opener.open('https://www.bilibili.com/', timeout=12) as home_resp:
        home_resp.read(1024)

    api_url = 'https://api.bilibili.com/x/web-interface/search/type?' + urllib.parse.urlencode({
        'search_type': 'video',
        'keyword': query,
        'page': 1,
    })
    req = urllib.request.Request(api_url, headers={'Referer': 'https://search.bilibili.com/'})
    with opener.open(req, timeout=12) as resp:
        payload = json.loads(resp.read().decode('utf-8'))

    if payload.get('code') not in (0, None):
        raise RuntimeError(f"B站搜索接口返回异常：code={payload.get('code')} {payload.get('message') or ''}".strip())

    results = ((payload.get('data') or {}).get('result')) or []
    ranked = []
    fallback = []
    for item in results:
        if not isinstance(item, dict):
            continue
        bvid = str(item.get('bvid') or '').strip()
        aid = str(item.get('aid') or '').strip()
        if bvid:
            url = f'https://www.bilibili.com/video/{bvid}'
        elif aid:
            url = f'https://www.bilibili.com/video/av{aid}'
        else:
            continue
        title = _strip_html(item.get('title') or query)
        dur = _parse_duration_seconds(item.get('duration'))
        try:
            play = int(item.get('play') or 0)
        except (TypeError, ValueError):
            play = 0
        cand = {
            'url': url,
            'title': title,
            'duration': dur,
            'score': _score_song_candidate(title, dur, play),
        }
        if dur is None or (20 <= dur <= max_duration):
            ranked.append(cand)
        elif dur <= 600:
            fallback.append(cand)

    pool = ranked if ranked else fallback
    pool.sort(key=lambda c: c['score'], reverse=True)
    return pool[:limit]


def download_song_by_query(query: str, job: Path, max_duration: int = 420):
    import yt_dlp

    q = query.strip()
    is_url = bool(re.match(r'^https?://', q, re.I))
    out_tpl = str(job / 'downloaded.%(ext)s')
    ffmpeg_dir = str(Path(get_ffmpeg()).parent)

    def clear_stale():
        for stale in job.glob('downloaded.*'):
            stale.unlink(missing_ok=True)

    def download_url(url: str, fallback_title: str = ''):
        clear_stale()
        headers = {'User-Agent': _BROWSER_UA}
        if 'bilibili.com' in url.lower():
            headers['Referer'] = 'https://www.bilibili.com/'
        dl_opts = {
            'quiet': True,
            'no_warnings': True,
            'noprogress': True,
            'noplaylist': True,
            'socket_timeout': 20,
            'retries': 2,
            'format': 'bestaudio/best',
            'outtmpl': out_tpl,
            'ffmpeg_location': ffmpeg_dir,
            'http_headers': headers,
        }
        with yt_dlp.YoutubeDL(dl_opts) as dl:
            info = dl.extract_info(url, download=True)
        files = [p for p in job.glob('downloaded.*') if p.is_file() and not p.name.endswith('.part')]
        if not files:
            return None
        title = (info.get('title') if isinstance(info, dict) else None) or fallback_title or q
        final_url = (info.get('webpage_url') if isinstance(info, dict) else None) or url
        return {
            'path': files[0],
            'title': str(title)[:180],
            'url': str(final_url)[:400],
        }

    def try_flat_search(target_expr: str):
        opts = {
            'quiet': True,
            'no_warnings': True,
            'noplaylist': True,
            'ignoreerrors': True,
            'socket_timeout': 20,
            'retries': 2,
            'extract_flat': True,
        }
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(target_expr, download=False)
        if not info:
            return None
        entries = info.get('entries') if isinstance(info, dict) and 'entries' in info else [info]
        urls = []
        for entry in entries or []:
            if not isinstance(entry, dict):
                continue
            dur = _parse_duration_seconds(entry.get('duration'))
            if dur is not None and (dur < 20 or dur > max_duration):
                continue
            url = entry.get('webpage_url') or entry.get('url')
            if url and re.match(r'^https?://', str(url), re.I):
                urls.append((str(url), str(entry.get('title') or q)))
        for url, title in urls[:3]:
            try:
                found = download_url(url, title)
                if found:
                    return found
            except Exception:
                clear_stale()
        return None

    if is_url:
        found = download_url(q, q)
        if not found:
            raise LookupError('无法从该链接下载有效音频（可能链接不可访问或时长过长）')
        return found

    errors = []

    # 1. 优先直连 B站公开搜索接口（稳定、单请求拿完整列表并过滤纯伴奏/翻唱/教学）
    try:
        candidates = _search_bilibili_candidates(q, max_duration=max_duration)
        for cand in candidates[:4]:
            try:
                found = download_url(cand['url'], cand['title'])
                if found:
                    return found
            except Exception as exc:
                errors.append(f"B站下载失败({cand['url']}): {exc}")
                clear_stale()
    except Exception as exc:
        errors.append(f'B站搜索失败: {exc}')

    # 2. 兜底 yt-dlp 搜索（extract_flat 避免单条失败拖垮整批结果）
    for prefix in (f'bilisearch5:{q}', f'ytsearch5:{q} official audio'):
        try:
            found = try_flat_search(prefix)
            if found:
                return found
        except Exception as exc:
            errors.append(f'{prefix}: {exc}')
            clear_stale()

    if errors:
        raise LookupError(f'全网搜索歌曲失败：{errors[0][:180]}')
    raise LookupError(f'没有搜到合适的原曲：{q}')


def separate_vocals_hdemucs(stereo_wav: Path, job: Path):
    import numpy as np
    import soundfile as sf
    import torch
    import torchaudio

    bundle = torchaudio.pipelines.HDEMUCS_HIGH_MUSDB_PLUS
    target_sr = bundle.sample_rate  # 44100
    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    model = bundle.get_model().to(device)
    model.eval()

    audio, sr = sf.read(stereo_wav, dtype='float32', always_2d=True)
    if sr != target_sr:
        raise ValueError(f'Expected {target_sr} Hz WAV for separation')
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)
    elif audio.shape[1] > 2:
        audio = audio[:, :2]

    waveform = torch.from_numpy(audio.T.copy()).unsqueeze(0)  # (1, 2, T)
    ref = waveform.mean(0)
    mean = ref.mean()
    std = ref.std() + 1e-8
    norm_wave = (waveform - mean) / std

    total_len = norm_wave.shape[-1]
    segment_len = int(10.0 * target_sr)
    overlap_len = int(1.0 * target_sr)
    step = segment_len - overlap_len
    num_sources = 4

    out = torch.zeros((1, num_sources, 2, total_len), dtype=torch.float32)
    weight = torch.zeros((1, 1, 1, total_len), dtype=torch.float32)

    fade = torch.ones(segment_len, dtype=torch.float32)
    if overlap_len > 0:
        ramp = torch.linspace(0.0, 1.0, overlap_len)
        fade[:overlap_len] = ramp
        fade[-overlap_len:] = ramp.flip(0)

    with torch.no_grad():
        pos = 0
        while pos < total_len:
            end = min(pos + segment_len, total_len)
            chunk = norm_wave[:, :, pos:end]
            chunk_len = end - pos
            if chunk_len < segment_len:
                pad = segment_len - chunk_len
                chunk = torch.nn.functional.pad(chunk, (0, pad))
            est = model(chunk.to(device)).cpu()[:, :, :, :chunk_len]
            w = fade[:chunk_len].clone()
            if pos == 0:
                w[: min(overlap_len, chunk_len)] = 1.0
            if end == total_len:
                w[max(0, chunk_len - overlap_len) :] = 1.0
            out[:, :, :, pos:end] += est * w.view(1, 1, 1, -1)
            weight[:, :, :, pos:end] += w.view(1, 1, 1, -1)
            if end == total_len:
                break
            pos += step

    sources = (out / weight.clamp_min(1e-6)) * std + mean
    # sources order for HDEMUCS_HIGH_MUSDB_PLUS: ['drums', 'bass', 'other', 'vocals']
    sources_np = sources[0].numpy()  # (4, 2, T)
    vocals_stereo = sources_np[3].T  # (T, 2)
    accompaniment = (sources_np[0] + sources_np[1] + sources_np[2]).T  # (T, 2)
    vocals_mono = vocals_stereo.mean(axis=1)

    vocals_path = job / 'vocals-44k.wav'
    accomp_path = job / 'accompaniment-44k.wav'
    sf.write(vocals_path, vocals_mono, target_sr, subtype='PCM_16')
    sf.write(accomp_path, accompaniment, target_sr, subtype='PCM_16')

    del model, waveform, norm_wave, out, weight, sources
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    return vocals_path, accomp_path


def model_dir(repo):
    return ROOT / 'models' / repo.replace('/', '--') / LOCK['models'][repo]['revision']


def run_seed_vc_singing(
    vocals_wav: Path,
    reference_wav: Path,
    job: Path,
    auto_pitch: bool,
    pitch_shift: int,
    diffusion_steps: int,
):
    import numpy as np
    import soundfile as sf
    import torch
    import yaml

    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ['TRANSFORMERS_OFFLINE'] = '1'

    if torch.cuda.is_available():
        free, _ = torch.cuda.mem_get_info()
        if free < 3 * 1024 ** 3:
            raise torch.cuda.OutOfMemoryError('Insufficient free VRAM for Seed-VC singing conversion')

    vendor = ROOT / 'vendor/seed-vc'
    if not (vendor / 'inference.py').is_file():
        raise FileNotFoundError('Seed-VC vendor checkout missing; run scripts/setup-voice.py')

    prev_cwd = os.getcwd()
    if str(vendor) not in sys.path:
        sys.path.insert(0, str(vendor))
    os.chdir(vendor)
    try:
        import inference

        seed = model_dir('Plachta/Seed-VC')
        config_name = 'config_dit_mel_seed_uvit_whisper_base_f0_44k.yml'
        checkpoint = 'DiT_seed_v2_uvit_whisper_base_f0_44k_bigvgan_pruned_ft_ema_v2.pth'
        config = yaml.safe_load((seed / config_name).read_text(encoding='utf-8'))
        config['model_params']['speech_tokenizer']['name'] = str(model_dir('openai/whisper-small'))
        config['model_params']['vocoder']['name'] = str(model_dir('nvidia/bigvgan_v2_44khz_128band_512x'))
        config_path = job / 'local-config.yml'
        config_path.write_text(yaml.safe_dump(config), encoding='utf-8')

        def local_model(repo_id, model_filename='pytorch_model.bin', config_filename=None):
            if repo_id not in LOCK['models'] or model_filename not in LOCK['models'][repo_id]['files']:
                raise FileNotFoundError('Undeclared dependency model')
            m = model_dir(repo_id) / model_filename
            if config_filename is None:
                return str(m)
            return str(m), str(model_dir(repo_id) / config_filename)

        inference.load_custom_model_from_hf = local_model
        if not torch.cuda.is_available():
            from transformers import WhisperModel
            original = WhisperModel.from_pretrained

            def cpu_whisper(*a, **kw):
                kw['torch_dtype'] = torch.float32
                kw['local_files_only'] = True
                return original(*a, **kw)

            WhisperModel.from_pretrained = cpu_whisper

        rendered_dir = job / 'rendered'
        rendered_dir.mkdir(exist_ok=True)
        ns = argparse.Namespace(
            source=str(vocals_wav),
            target=str(reference_wav),
            output=str(rendered_dir),
            diffusion_steps=diffusion_steps,
            length_adjust=1.0,
            inference_cfg_rate=0.7,
            f0_condition=True,
            auto_f0_adjust=bool(auto_pitch),
            semi_tone_shift=int(pitch_shift),
            checkpoint=str(seed / checkpoint),
            config=str(config_path),
            fp16=torch.cuda.is_available(),
        )
        inference.main(ns)
        outputs = list(rendered_dir.glob('*.wav'))
        if not outputs:
            raise RuntimeError('Seed-VC did not produce a converted WAV')
        converted, rate = sf.read(outputs[0], dtype='float32', always_2d=True)
        if not np.isfinite(converted).all() or len(converted) < rate // 4:
            raise RuntimeError('Seed-VC produced invalid audio')
        return converted.mean(axis=1), rate, str(inference.device)
    finally:
        os.chdir(prev_cwd)


def remix_and_encode(
    converted_vocals,
    orig_vocals_wav: Path,
    accomp_wav: Path | None,
    sr: int,
    job: Path,
):
    import numpy as np
    import soundfile as sf

    orig_v, orig_sr = sf.read(orig_vocals_wav, dtype='float32', always_2d=True)
    orig_v = orig_v.mean(axis=1)
    if orig_sr != sr:
        raise ValueError('Sample rate mismatch during remix')

    target_len = len(orig_v)
    if len(converted_vocals) > target_len:
        conv = converted_vocals[:target_len]
    elif len(converted_vocals) < target_len:
        conv = np.pad(converted_vocals, (0, target_len - len(converted_vocals)))
    else:
        conv = converted_vocals.copy()

    # Smooth vocal activity gate from original vocals so pure instrumental intros/breaks stay clean.
    hop = max(1, sr // 20)  # 50 ms frames
    n_frames = max(1, math.ceil(target_len / hop))
    pad_len = n_frames * hop - target_len
    orig_padded = np.pad(orig_v, (0, pad_len))
    frame_rms = np.sqrt(np.mean(orig_padded.reshape(n_frames, hop) ** 2, axis=1) + 1e-12)
    gate_frames = np.clip((frame_rms - 0.005) / 0.015, 0.015, 1.0)
    # Smooth over ~200 ms
    kernel = np.array([0.15, 0.2, 0.3, 0.2, 0.15], dtype=np.float32)
    gate_frames = np.convolve(gate_frames, kernel, mode='same')
    gate = np.interp(
        np.arange(target_len, dtype=np.float32),
        np.arange(n_frames, dtype=np.float32) * hop + hop * 0.5,
        gate_frames,
    ).astype(np.float32)

    active_mask = frame_rms > 0.02
    if np.any(active_mask):
        conv_padded = np.pad(conv, (0, pad_len))
        conv_rms_frames = np.sqrt(np.mean(conv_padded.reshape(n_frames, hop) ** 2, axis=1) + 1e-12)
        orig_active_rms = float(np.median(frame_rms[active_mask]))
        conv_active_rms = float(np.median(conv_rms_frames[active_mask]))
        if conv_active_rms > 1e-5:
            gain = min(2.5, max(0.35, (orig_active_rms / conv_active_rms) * 1.08))
            conv = conv * gain

    conv = conv * gate
    vocals_stereo = np.stack([conv, conv], axis=1)

    if accomp_wav is not None and accomp_wav.is_file():
        acc, acc_sr = sf.read(accomp_wav, dtype='float32', always_2d=True)
        if acc_sr != sr:
            raise ValueError('Accompaniment sample rate mismatch')
        if acc.shape[1] == 1:
            acc = np.repeat(acc, 2, axis=1)
        if len(acc) > target_len:
            acc = acc[:target_len]
        elif len(acc) < target_len:
            acc = np.pad(acc, ((0, target_len - len(acc)), (0, 0)))
        mixed = vocals_stereo + acc * 0.38
    else:
        # 清唱模式：裁掉超过 1 秒的纯伴奏前奏空白，保留 0.35 秒自然起唱留白
        voice_indices = np.flatnonzero(frame_rms > 0.015)
        if voice_indices.size > 0:
            first_sample = int(voice_indices[0]) * hop
            lead_keep = int(sr * 0.35)
            if first_sample > sr:
                start_sample = max(0, first_sample - lead_keep)
                vocals_stereo = vocals_stereo[start_sample:]
                target_len = len(vocals_stereo)
        mixed = vocals_stereo

    peak = float(np.max(np.abs(mixed))) if mixed.size else 0.0
    if peak > 0.94:
        mixed = np.tanh((mixed / peak) * 1.15) * 0.94 / math.tanh(1.15)

    mixed_wav = job / 'mixed.wav'
    sf.write(mixed_wav, mixed, sr, subtype='PCM_16')
    mp3_path = job / 'cover.mp3'
    ffmpeg_args = ['-i', str(mixed_wav)]
    if accomp_wav is None:
        # 清唱加轻微 85Hz 高通，减少手机外放低频共振与麦克风轰鸣
        ffmpeg_args.extend(['-af', 'highpass=f=85'])
    ffmpeg_args.extend(['-ac', '2', '-ar', str(sr), '-b:a', '192k', str(mp3_path)])
    run_ffmpeg(ffmpeg_args, timeout=90)
    duration_ms = int(round((target_len / sr) * 1000))
    return mp3_path, duration_ms


def run_job(data: dict, job: Path):
    started = time.monotonic()
    ref_raw = Path(data.get('reference', ''))
    if not ref_raw.is_file():
        raise ValueError('Reference audio file not found')

    keep_accompaniment = bool(data.get('keepAccompaniment', True))
    auto_pitch = bool(data.get('autoPitch', True))
    pitch_shift = int(data.get('pitchShift', 0))
    if not -12 <= pitch_shift <= 12:
        raise ValueError('pitchShift must be in -12..12')
    max_seconds = max(10, min(360, int(data.get('maxSeconds', 260))))
    diffusion_steps = max(15, min(50, int(data.get('diffusionSteps', 30))))

    source_kind = data.get('sourceKind')
    source_title = str(data.get('title') or '').strip()
    source_url = None
    if source_kind == 'query':
        query = str(data.get('query') or '').strip()
        if not query:
            raise ValueError('Missing song query')
        dl = download_song_by_query(query, job)
        raw_source = dl['path']
        source_title = source_title or dl['title']
        source_url = dl['url']
    elif source_kind == 'file':
        raw_source = Path(data.get('sourceFile', ''))
        if not raw_source.is_file():
            raise ValueError('Source song file not found')
        source_title = source_title or raw_source.stem
    else:
        raise ValueError('Unsupported sourceKind')

    # Decode reference (max 20s clean mono 44.1kHz WAV) and source (stereo 44.1kHz WAV)
    ref_wav = job / 'reference-20s.wav'
    run_ffmpeg(['-i', str(ref_raw), '-t', '20', '-ac', '1', '-ar', '44100', '-c:a', 'pcm_s16le', str(ref_wav)])

    src_wav = job / 'source-44k.wav'
    run_ffmpeg(['-i', str(raw_source), '-t', str(max_seconds), '-ac', '2', '-ar', '44100', '-c:a', 'pcm_s16le', str(src_wav)])

    with gpu_lock():
        if keep_accompaniment:
            vocals_wav, accomp_wav = separate_vocals_hdemucs(src_wav, job)
        else:
            vocals_wav = job / 'vocals-44k.wav'
            run_ffmpeg(['-i', str(src_wav), '-ac', '1', '-ar', '44100', '-c:a', 'pcm_s16le', str(vocals_wav)])
            accomp_wav = None

        converted_vocals, sr, device = run_seed_vc_singing(
            vocals_wav,
            ref_wav,
            job,
            auto_pitch=auto_pitch,
            pitch_shift=pitch_shift,
            diffusion_steps=diffusion_steps,
        )
        mp3_path, duration_ms = remix_and_encode(converted_vocals, vocals_wav, accomp_wav, sr, job)

    return {
        'status': 'converted',
        'outputFile': mp3_path.name,
        'durationMs': duration_ms,
        'sourceTitle': source_title,
        'sourceUrl': source_url,
        'keepAccompaniment': keep_accompaniment,
        'autoPitch': auto_pitch,
        'pitchShift': pitch_shift,
        'device': device,
        'elapsedSeconds': round(time.monotonic() - started, 2),
        'engine': 'local-seed-vc-cover',
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', type=Path)
    parser.add_argument('--probe', action='store_true')
    args = parser.parse_args()
    if args.probe:
        print(json.dumps(capabilities(), ensure_ascii=False))
        return 0
    if not args.request:
        parser.error('--request or --probe is required')
    request = args.request.absolute()
    result = {'status': 'failed', 'message': '本地翻唱失败，请查看 voice-worker/last-cover.log'}
    code = 2
    try:
        data = json.loads(request.read_text(encoding='utf-8'))
        with (ROOT / 'last-cover.log').open('w', encoding='utf-8') as log, contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
            try:
                result = run_job(data, request.parent)
                code = 0
            except Exception:
                traceback.print_exc()
                raise
    except BlockingIOError:
        result = {'status': 'busy', 'message': '显卡正在执行另一项语音任务，请稍后再试。'}
    except LookupError as err:
        result = {'status': 'not_found', 'message': str(err)[:240]}
    except (ValueError, TypeError, json.JSONDecodeError) as err:
        result = {'status': 'invalid_input', 'message': str(err)[:240]}
    except (FileNotFoundError, ImportError) as err:
        result = {'status': 'unavailable', 'message': f'本地翻唱依赖或模型缺失：{str(err)[:200]}'}
    except Exception as err:
        if type(err).__name__ == 'OutOfMemoryError' or 'out of memory' in str(err).lower():
            result = {'status': 'out_of_memory', 'message': '显卡剩余显存不足，请关闭占用显存的程序后重试。'}
        else:
            result = {'status': 'failed', 'message': f'本地翻唱出错：{str(err)[:200]}'}
    finally:
        gc.collect()
        if 'torch' in sys.modules:
            t = sys.modules['torch']
            if t.cuda.is_available():
                t.cuda.empty_cache()
    (request.parent / 'result.json').write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
    return code


if __name__ == '__main__':
    sys.exit(main())
