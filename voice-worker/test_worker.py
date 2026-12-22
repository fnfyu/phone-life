"""Public worker CLI tests; generated PCM is only a validation fixture, never conversion output."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import importlib.util
import math
import struct
import wave


def input_wav(path, seconds, silent=False):
    rate = 16000
    samples = [0 if silent else int(math.sin(2 * math.pi * 220 * i / rate) * 10000) for i in range(int(rate * seconds))]
    with wave.open(str(path), 'wb') as stream:
        stream.setnchannels(1); stream.setsampwidth(2); stream.setframerate(rate)
        stream.writeframes(struct.pack('<' + 'h' * len(samples), *samples))

WORKER = Path(__file__).with_name('worker.py')

class WorkerContract(unittest.TestCase):
    def test_paths_outside_job_are_rejected_before_model_load(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request = root / 'request.json'
            request.write_text(json.dumps({'mode': 'speech', 'source': str(root.parent / 'secret.wav'),
                                          'reference': str(root / 'reference.wav')}))
            completed = subprocess.run([sys.executable, str(WORKER), '--request', str(request)], capture_output=True, text=True)
            self.assertEqual(completed.returncode, 2, completed.stderr)
            result = json.loads((root / 'result.json').read_text())
            self.assertEqual(result['status'], 'invalid-input')
            self.assertNotIn(str(root.parent), result['message'])

    def test_non_object_request_is_invalid_without_loading_models(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request = root / 'request.json'
            request.write_text('[]', encoding='utf-8')
            completed = subprocess.run([sys.executable, str(WORKER), '--request', str(request)], capture_output=True, text=True)
            self.assertEqual(completed.returncode, 2)
            self.assertEqual(json.loads((root / 'result.json').read_text())['status'], 'invalid-input')

    @unittest.skipUnless(importlib.util.find_spec('numpy') and importlib.util.find_spec('soundfile'), 'requires installed decoder dependencies')
    def test_invalid_duration_and_silence_are_rejected_without_neural_conversion(self):
        for source_seconds, reference_seconds, silent in [(0.25, 1, False), (1, 26, False), (1, 1, True)]:
            with self.subTest(source_seconds=source_seconds, reference_seconds=reference_seconds, silent=silent), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                input_wav(root / 'source.wav', source_seconds, silent)
                input_wav(root / 'reference.wav', reference_seconds)
                request = root / 'request.json'
                request.write_text(json.dumps({'mode': 'speech', 'source': str(root / 'source.wav'), 'reference': str(root / 'reference.wav')}), encoding='utf-8')
                completed = subprocess.run([sys.executable, str(WORKER), '--request', str(request)], capture_output=True, text=True)
                self.assertEqual(completed.returncode, 2, completed.stderr)
                self.assertEqual(json.loads((root / 'result.json').read_text())['status'], 'invalid-input')

if __name__ == '__main__':
    unittest.main()
