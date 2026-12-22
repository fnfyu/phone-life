"""Provision ONLY .venv-asr and a revision-pinned official model. No device/audio access."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import venv

ROOT = Path(__file__).resolve().parents[1]
MODEL_REPO = 'Systran/faster-whisper-small'
MODEL_REVISION = '536b0662742c02347bc0e980a01041f333bce120'
MODEL_DIR = ROOT / '.venv-asr' / 'models' / 'faster-whisper-small' / MODEL_REVISION
FILES = ['config.json', 'model.bin', 'tokenizer.json', 'vocabulary.txt']


def run(args):
    subprocess.run([str(x) for x in args], cwd=ROOT, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--skip-packages', action='store_true')
    parser.add_argument('--skip-models', action='store_true')
    args = parser.parse_args()
    env = ROOT / '.venv-asr'
    python = env / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    if not python.is_file():
        venv.EnvBuilder(with_pip=True).create(env)
    if not args.skip_packages:
        run([python, '-m', 'pip', 'install', '--index-url', 'https://pypi.org/simple', '-r', ROOT / 'requirements-asr.lock.txt'])
    if not args.skip_models:
        if Path(sys.executable).resolve() != python.resolve():
            run([python, __file__, '--skip-packages'])
            return
        os.environ.update(HF_HUB_DISABLE_TELEMETRY='1', HF_HUB_DISABLE_SYMLINKS_WARNING='1', HF_ENDPOINT='https://huggingface.co', HF_HUB_DISABLE_XET='1')
        from huggingface_hub import hf_hub_download
        records = []
        for filename in FILES:
            print('Downloading official pinned model: ' + filename, flush=True)
            path = Path(hf_hub_download(repo_id=MODEL_REPO, filename=filename, revision=MODEL_REVISION, local_dir=MODEL_DIR))
            with path.open('rb') as stream:
                digest = hashlib.file_digest(stream, 'sha256').hexdigest()
            records.append(dict(filename=filename, bytes=path.stat().st_size, sha256=digest))
        metadata = dict(repo=MODEL_REPO, revision=MODEL_REVISION, device='cpu', computeType='int8', files=records)
        (env / 'asr-installed.json').write_text(json.dumps(metadata, indent=2), encoding='utf-8')
        print(json.dumps(metadata), flush=True)
    run([python, ROOT / 'controller' / 'local_asr_worker.py', '--probe'])


if __name__ == '__main__':
    main()
