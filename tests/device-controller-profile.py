"""Opt-in real diagnostic counter click with per-call timings; never opens another app."""
import json
import os
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'controller'))
from android_controller import Controller, Adb
import screen_observation
import screen_target

serial = os.environ.get('PHONE_LIFE_SERIAL', 'DEVICE_SERIAL_FIXTURE')
controller = Controller(Adb('tools/google-platform-tools/platform-tools/adb.exe'))
calls = []
functions = []
phase = 'observe'
invoke = controller.adb._invoke

def instrument(owner, name):
    original = getattr(owner, name)
    def timed(*args, **kwargs):
        started = time.perf_counter()
        try:
            return original(*args, **kwargs)
        finally:
            functions.append(dict(phase=phase, function=name, elapsedMs=(time.perf_counter()-started)*1000))
    setattr(owner, name, timed)

for name in ('ensure', '_allowed_foreground', 'require_unlocked', 'foreground', '_device_bridge', 'status'):
    instrument(controller, name)
for owner, name in ((screen_observation, 'system_protection'), (screen_target, 'system_protection'),
                    (screen_target, 'validate_resolution'), (screen_target, 'current_guard')):
    instrument(owner, name)

def measured(selector, args, **kwargs):
    start = time.perf_counter()
    label = args[:]
    if '--arg' in label:
        label = label[:label.index('--arg')]
    try:
        return invoke(selector, args, **kwargs)
    finally:
        calls.append(dict(phase=phase, command=label, elapsedMs=(time.perf_counter()-start)*1000))

controller.adb._invoke = measured
try:
    started = time.perf_counter()
    observation = controller.dispatch('observe', dict(serial=serial, includeScreenshot=True))
    observe_ms = (time.perf_counter()-started)*1000
    assert observation['package'] == 'com.dsh.phonelife.voice'
    screen = observation['screen']
    assert screen['activity'].endswith('/.UiDiagnosticActivity')
    node = next(n for n in observation['ui'] if n['text'].upper() == 'INCREMENT COUNTER')
    box = node['bounds']
    candidate = dict(id='profile-counter', description=node['text'], boundsPx=box, anchorBoundsPx=box,
                     pointPx=dict(x=(box[0]+box[2])/2, y=(box[1]+box[3])/2), nodeId=node['id'],
                     nodeRef=node['nodeRef'], windowId=screen['windowId'], role='button',
                     labels=[v for v in [node.get('text'), node.get('description'), node.get('text'), node.get('description'), node.get('resourceId')] if v],
                     sources=['accessibility'], visible=True, enabled=True, clickable=True)
    target = dict(id='profile-target', status='resolved', observationId=screen['observationId'], deviceId=serial,
                  appId=observation['package'], windowId=screen['windowId'], windowFingerprint=screen['windowFingerprint'],
                  screenshotId=screen['image']['id'], intent=dict(description=node['text']), candidate=candidate,
                  candidates=[candidate], expiresAt=screen['expiresAt'])
    phase = 'execute-target'
    started = time.perf_counter()
    result = controller.dispatch('execute-target', dict(serial=serial, requestId=str(uuid.uuid4()), target=target))
    execute_ms = (time.perf_counter()-started)*1000
    phase = 'after'
    after = controller.dispatch('observe', dict(serial=serial))
    counters = lambda o: [n['text'] for n in o['ui'] if n['text'].startswith('Counter:')]
    report = dict(observeMs=observe_ms, executeMs=execute_ms, timing=observation['timing'], receipt=result,
                  before=counters(observation), after=counters(after), calls=calls, functions=functions)
    Path(sys.argv[1]).write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps({k:v for k,v in report.items() if k not in {'calls', 'functions', 'timing', 'receipt'}}, indent=2))
    assert result['acknowledged'] is True
    assert counters(observation) != counters(after)
finally:
    controller.stop_frames()
