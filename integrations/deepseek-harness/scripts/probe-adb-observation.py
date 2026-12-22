"""One normal read-only observation with bounded ADB failure diagnostics; no UI input/reset."""
import json, sqlite3, subprocess, sys, time
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
installed = ROOT/'controller' if '--workspace' in sys.argv else (Path.home()/'.dsh/profiles/desktop/node_modules/dsh-phone-life/controller')
sys.path.insert(0, str(installed))
from android_controller import Adb, Controller, ControllerError
db_file = (Path.home()/'.dsh/phone-life/phone-life.sqlite').as_posix()
with sqlite3.connect(f'file:{db_file}?mode=ro', uri=True) as db:
    config = json.loads(db.execute("SELECT value FROM kv WHERE key='config'").fetchone()[0])
trace = []
def runner(argv, **kwargs):
    text = ' '.join(argv[1:])
    operation = ('portal-full' if 'state_full' in text else 'uiautomator-dump' if 'uiautomator' in text
                 else 'dump-cleanup' if 'rm' in argv and 'android-controller-' in text else 'screenshot' if 'screencap' in text
                 else 'foreground' if 'activities' in text else 'lock-state' if 'policy' in text else 'adb-read')
    start = time.monotonic()
    try:
        result = subprocess.run(argv, **kwargs)
    except subprocess.TimeoutExpired:
        trace.append(dict(operation=operation, timeout=True, elapsedMs=round((time.monotonic()-start)*1000)))
        raise
    row = dict(operation=operation, status=result.returncode, elapsedMs=round((time.monotonic()-start)*1000), stdoutBytes=len(result.stdout))
    if result.returncode:
        # Normal observation never includes input text or authentication-token requests.
        row['stderr'] = result.stderr.decode('utf-8', errors='replace')[:1200]
        # Do not retain any XML/UI text even on a successful or failed observation.
        stdout = result.stdout.decode('utf-8', errors='replace')
        row['idleFailure'] = 'could not get idle state' in stdout.lower() or 'could not get idle state' in row['stderr'].lower()
    trace.append(row)
    return result
started = time.monotonic()
try:
    observation = Controller(Adb(config['adbPath'], runner=runner)).observe(config['serial'], False, set(config['denyApps']+config['sensitiveApps']))
    report = dict(ok=True, package=observation['package'], uiSource=observation['uiSource'], uiNodes=len(observation['ui']))
except ControllerError as error:
    report = dict(ok=False, code=error.code, message=str(error))
report.update(elapsedMs=round((time.monotonic()-started)*1000), trace=trace, inputActions=0, serverResets=0, screenshots=False)
(ROOT/'artifacts'/('adb-observation-fixed-probe.json' if '--workspace' in sys.argv else 'adb-observation-error-probe.json')).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(report, ensure_ascii=False, indent=2))
raise SystemExit(0 if report['ok'] else 1)
