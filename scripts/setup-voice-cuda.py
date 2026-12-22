"""Resumable official PyTorch CUDA wheels, SHA256 verified from the official release index.
Installs ONLY into workspace .venv-voice. Never reads audio or uses third-party mirrors.
Useful where pip's download-r2 origin is slow; uses the official CloudFront origin.
"""
import hashlib
import html
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import unquote, urlsplit
from urllib.request import Request, urlopen
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
import shutil


def parallel_download(url, partial, max_workers=24):
    with open_retry(Request(url, method='HEAD')) as response:
        total = int(response.headers['Content-Length'])
    prefix = partial.stat().st_size if partial.exists() else 0
    block = 16 * 1024 * 1024
    tasks = [(start, min(start + block, total) - 1) for start in range(prefix, total, block)]
    def segment(bounds):
        start, end = bounds
        file = partial.with_name(partial.name + f'.range-{start}-{end}')
        expected = end - start + 1
        for attempt in range(4):
            existing = file.stat().st_size if file.exists() else 0
            if existing == expected:
                return file
            if existing > expected:
                raise RuntimeError('Invalid cached CUDA range length')
            try:
                offset = start + existing
                with open_retry(Request(url, headers={'Range': f'bytes={offset}-{end}'})) as response:
                    content_range = response.headers.get('Content-Range', '')
                    if response.status != 206 or not content_range.startswith(f'bytes {offset}-{end}/'):
                        raise RuntimeError('Official origin did not honor exact HTTP Range')
                    with file.open('ab') as stream:
                        while chunk := response.read(1024 * 1024):
                            stream.write(chunk)
                if file.stat().st_size != expected:
                    raise OSError('Incomplete CUDA range')
                return file
            except OSError:
                if attempt == 3:
                    raise
                time.sleep(2 ** attempt)
    completed_bytes = prefix
    pieces = {}
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futures = {pool.submit(segment, task): task for task in tasks}
        for future in as_completed(futures):
            start, end = futures[future]
            pieces[start] = future.result()
            completed_bytes += end - start + 1
            print(f'Official download cached {completed_bytes}/{total} bytes', flush=True)
    assembled = partial.with_name(partial.name + '.assembled')
    with assembled.open('wb') as output:
        if prefix:
            with partial.open('rb') as source:
                shutil.copyfileobj(source, output, 1024 * 1024)
        for start, _ in tasks:
            with pieces[start].open('rb') as source:
                shutil.copyfileobj(source, output, 1024 * 1024)
    if assembled.stat().st_size != total:
        raise RuntimeError('Invalid assembled official wheel length')
    assembled.replace(partial)


def open_retry(request):
    for attempt in range(4):
        try:
            return urlopen(request, timeout=120)
        except (OSError, TimeoutError):
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / 'voice-worker/downloads'


def wheel(package):
    tag = f'cp{sys.version_info.major}{sys.version_info.minor}'
    filename = f'{package}-2.4.0+cu121-{tag}-{tag}-win_amd64.whl'
    index = f'https://download.pytorch.org/whl/cu121/{package}/'
    with open_retry(index) as response:
        page = response.read().decode()
    matches = [html.unescape(x) for x in re.findall(r'href="([^"]+)"', page) if filename in unquote(x)]
    if len(matches) != 1:
        raise RuntimeError('Fixed official CUDA wheel not uniquely found for this Python version')
    link = urlsplit(matches[0])
    if link.hostname not in ('download.pytorch.org', 'download-r2.pytorch.org') or not link.fragment.startswith('sha256='):
        raise RuntimeError('Unexpected official wheel origin/digest')
    expected_hash = link.fragment.split('=', 1)[1]
    url = 'https://download.pytorch.org' + link.path
    destination = DIRECTORY / filename
    partial = destination.with_suffix(destination.suffix + '.partial')
    if not destination.exists():
        offset = partial.stat().st_size if partial.exists() else 0
        print(f'{package}: resume {offset} bytes from fixed official origin', flush=True)
        parallel_download(url, partial)
        with partial.open('rb') as stream:
            actual = hashlib.file_digest(stream, 'sha256').hexdigest()
        if actual != expected_hash:
            raise RuntimeError('Official wheel SHA256 mismatch; do not install')
        partial.replace(destination)
    with destination.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != expected_hash:
            raise RuntimeError('Cached official wheel SHA256 mismatch')
    print(f'{package}: verified sha256={expected_hash}', flush=True)
    return destination


def main():
    if os.name != 'nt':
        raise RuntimeError('This pinned CUDA wheel helper targets Windows only')
    DIRECTORY.mkdir(parents=True, exist_ok=True)
    python = ROOT / '.venv-voice/Scripts/python.exe'
    paths = [wheel('torch'), wheel('torchaudio')]
    constraints = str(ROOT / 'voice-worker/constraints.txt')
    subprocess.run([str(python), '-m', 'pip', 'install', '--index-url', 'https://pypi.org/simple', '-c', constraints, *map(str, paths)], check=True, shell=False)
    subprocess.run([str(python), '-m', 'pip', 'install', '--index-url', 'https://pypi.org/simple', '-c', constraints, '-r', str(ROOT / 'voice-worker/requirements.txt')], check=True, shell=False)
    subprocess.run([str(python), str(ROOT / 'voice-worker/worker.py'), '--probe'], check=True, shell=False)


if __name__ == '__main__':
    main()
