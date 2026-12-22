"""Compatibility entry: server.py --adb ABSOLUTE_PATH stdio (stdio only)."""
import argparse
import os
from android_controller import main

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Explicit-action Android controller; JSON-line stdio, no network listener')
    parser.add_argument('--adb', help='Absolute path to approved official platform-tools adb')
    parser.add_argument('transport', nargs='?', default='stdio', choices=['stdio'])
    args = parser.parse_args()
    if args.adb:
        os.environ['ANDROID_CONTROLLER_ADB'] = args.adb
    raise SystemExit(main())
