"""Install isolated local Seed-VC. Network downloads only official code/declared model files.
Run with bundled Python: python scripts/setup-voice.py [--skip-packages] [--skip-models]
No user audio is read. Inference never downloads or uploads anything.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import venv
from concurrent.futures import ThreadPoolExecutor
import time
from urllib.parse import quote
from urllib.request import Request, urlopen
import importlib.util

# The same installer-only range helper; never imported by the offline inference worker.
_range_spec = importlib.util.spec_from_file_location('voice_installer_http', Path(__file__).with_name('setup-voice-cuda.py'))
_range_helper = importlib.util.module_from_spec(_range_spec)
_range_spec.loader.exec_module(_range_helper)


def download_pinned(task):
    repo, revision, filename, directory = task
    directory.mkdir(parents=True, exist_ok=True)
    file = directory / filename
    if not file.exists():
        partial = file.with_name(file.name + '.partial')
        url = f'https://huggingface.co/{repo}/resolve/{revision}/{quote(filename, safe="/")}'
        if filename in LOCK['models'][repo].get('sha256', {}):
            _range_helper.parallel_download(url, partial, max_workers=8)
            partial.replace(file)
        else:
            for attempt in range(3):
                try:
                    offset = partial.stat().st_size if partial.exists() else 0
                    request = Request(url, headers={'Range': f'bytes={offset}-'} if offset else {})
                    with urlopen(request, timeout=60) as response:
                        append = offset > 0 and response.status == 206
                        expected = int(response.headers.get('Content-Length', '0')) + (offset if append else 0)
                        with partial.open('ab' if append else 'wb') as stream:
                            while chunk := response.read(1024 * 1024):
                                stream.write(chunk)
                        if expected and partial.stat().st_size != expected:
                            raise OSError('Incomplete pinned model download')
                    partial.replace(file)
                    break
                except Exception:
                    if attempt == 2:
                        raise
                    time.sleep(2)
    with file.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    expected_digest = LOCK['models'][repo].get('sha256', {}).get(filename)
    if expected_digest and digest != expected_digest:
        raise RuntimeError(f'Pinned official model SHA256 mismatch: {repo}/{filename}')
    print(f'Cached {repo}/{filename}: {file.stat().st_size} bytes sha256={digest}', flush=True)
    return {'repo': repo, 'revision': revision, 'filename': filename, 'bytes': file.stat().st_size, 'sha256': digest}

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / 'voice-worker'
LOCK = json.loads((WORKER / 'models.lock.json').read_text(encoding='utf-8'))

def run(args, cwd=ROOT):
    subprocess.run([str(x) for x in args], cwd=cwd, check=True, shell=False)

def main():
    p = argparse.ArgumentParser()
    p.add_argument('--skip-packages', action='store_true')
    p.add_argument('--skip-models', action='store_true')
    args = p.parse_args()
    env = ROOT / '.venv-voice'
    python = env / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    if not python.exists():
        venv.EnvBuilder(with_pip=True).create(env)
    vendor = WORKER / 'vendor/seed-vc'
    if not vendor.exists():
        # Fetch only the exact commit metadata, then materialize code/license files.
        # A normal full clone includes upstream celebrity/song demo audio: never fetch those blobs.
        run(['git', 'init', vendor])
        run(['git', '-C', vendor, 'remote', 'add', 'origin', LOCK['code']['url']])
        run(['git', '-C', vendor, 'config', 'remote.origin.promisor', 'true'])
        run(['git', '-C', vendor, 'config', 'remote.origin.partialclonefilter', 'blob:none'])
        run(['git', '-C', vendor, 'sparse-checkout', 'set', '--no-cone', '/*', '!/examples/', '!/assets/'])
        run(['git', '-C', vendor, 'fetch', '--filter=blob:none', '--depth=1', 'origin', LOCK['code']['revision']])
        run(['git', '-C', vendor, 'checkout', '--detach', LOCK['code']['revision']])
    if (vendor / 'examples').exists() or (vendor / 'assets').exists():
        raise RuntimeError('Old full checkout includes upstream demo audio. Replace it with a fresh code-only filtered checkout; never use those samples.')
    # Verify exclusion at the Git-object level too: sparse hiding alone is insufficient.
    tree = subprocess.check_output(['git', '-C', str(vendor), 'ls-tree', '-r', LOCK['code']['revision'], '--', 'examples', 'assets'], text=True)
    missing = subprocess.check_output(['git', '-C', str(vendor), 'rev-list', '--objects', '--all', '--missing=print'], text=True)
    missing_ids = {row[1:] for row in missing.splitlines() if row.startswith('?')}
    demo_ids = [row.split()[2] for row in tree.splitlines() if row.lower().endswith(('.wav', '.mp3', '.flac', '.webm', '.mp4'))]
    if any(blob not in missing_ids for blob in demo_ids):
        raise RuntimeError('Checkout retains upstream demo blobs; use a fresh filtered code-only checkout.')
    # Never silently replace an existing/modified checkout.
    revision = subprocess.check_output(['git', '-C', str(vendor), 'rev-parse', 'HEAD'], text=True).strip()
    if revision != LOCK['code']['revision']:
        raise RuntimeError('Existing Seed-VC checkout does not match fixed revision')
    dirty = subprocess.check_output(['git', '-C', str(vendor), 'status', '--porcelain', '--untracked-files=no'], text=True).strip()
    if dirty:
        raise RuntimeError('Existing Seed-VC checkout has modified tracked files')
    tracked = subprocess.check_output(['git', '-C', str(vendor), 'ls-files'], text=True).splitlines()
    code_records = []
    for name in tracked:
        file = vendor / name
        if file.is_file() and file.suffix in ('.py', '.yml', '.yaml', '.json'):
            with file.open('rb') as stream:
                code_records.append({'filename': name, 'sha256': hashlib.file_digest(stream, 'sha256').hexdigest()})
    (WORKER / 'installed-code.json').write_text(json.dumps(code_records, indent=2), encoding='utf-8')
    if not args.skip_packages:
        if os.name == 'nt':
            run([python, ROOT / 'scripts/setup-voice-cuda.py'])
        else:
            run([python, '-m', 'pip', 'install', '--index-url', 'https://download.pytorch.org/whl/cu121', 'torch==2.4.0', 'torchaudio==2.4.0'])
            run([python, '-m', 'pip', 'install', '--index-url', 'https://pypi.org/simple', '-r', WORKER / 'requirements.txt'])
    if not args.skip_models:
        # Standard-library downloading can run while CUDA pip wheels install. No shared pip writes.
        # A fixed allowlist, pinned HTTPS URLs and resumable partial files; never download repository samples/voices.
        tasks = []
        for repo, spec in LOCK['models'].items():
            directory = WORKER / 'models' / repo.replace('/', '--') / spec['revision']
            for filename in spec['files']:
                print(f'Download pinned {repo}/{filename}', flush=True)
                tasks.append((repo, spec['revision'], filename, directory))
        with ThreadPoolExecutor(max_workers=4) as pool:
            records = list(pool.map(download_pinned, tasks))
        (WORKER / 'installed-models.json').write_text(json.dumps(records, indent=2), encoding='utf-8')
    run([python, WORKER / 'worker.py', '--probe'])

if __name__ == '__main__':
    main()
