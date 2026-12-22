"""Provision an isolated attachment-reader venv over bundled Office parsers."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import venv

ROOT = Path(__file__).resolve().parents[1]
ENV = ROOT / '.venv-reading'
PYTHON = ENV / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')


def run(args):
    subprocess.run([str(x) for x in args], cwd=ROOT, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--skip-packages', action='store_true')
    args = parser.parse_args()
    if not PYTHON.is_file():
        venv.EnvBuilder(with_pip=True, system_site_packages=True).create(ENV)
    if not args.skip_packages:
        run([PYTHON, '-m', 'pip', 'install', '--index-url', 'https://pypi.org/simple', '-r', ROOT / 'controller' / 'reading-requirements.txt'])
    run([PYTHON, '-c', 'import fitz, docx, openpyxl, pptx, PIL'])
    result = {'python': str(PYTHON.resolve()), 'venv': str(ENV.resolve()), 'systemSitePackages': True,
              'packages': {'PyMuPDF': '1.27.2', 'python-docx': 'bundled', 'openpyxl': 'bundled',
                           'python-pptx': 'bundled', 'Pillow': 'bundled'},
              'ocr': False, 'networkDuringReading': False}
    (ENV / 'reading-installed.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result), flush=True)


if __name__ == '__main__':
    main()
