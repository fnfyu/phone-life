"""Public JSONL seam tests. Real fixture is explicitly SAPI synthesis, never device audio.
Set PHONE_ASR_REAL_TEST=1 and run using .venv-asr/Scripts/python.exe for real inference.
"""
import base64
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
import tempfile

ROOT = Path(__file__).resolve().parents[2]
WORKER = ROOT / 'controller' / 'local_asr_worker.py'


def requests(items, model_path=None):
    payload = ''.join(json.dumps(item) + '\n' for item in items)
    command = [sys.executable, '-u', str(WORKER)] + (['--model-path', str(model_path)] if model_path else [])
    result = subprocess.run(command, input=payload, text=True,
                            encoding='utf-8', capture_output=True, timeout=180, check=True)
    return [json.loads(line) for line in result.stdout.splitlines()]


class LocalAsrProtocolTests(unittest.TestCase):
    def test_silence_and_invalid_input_never_invent_text(self):
        results = requests([
            dict(id='silence', command='transcribe', pcmBase64=base64.b64encode(bytes(32000)).decode(), sampleRate=16000, startSample=0),
            dict(id='bad', command='transcribe', pcmBase64='not-base64', sampleRate=16000, startSample=0),
            dict(id='rate', command='transcribe', pcmBase64='AAAA', sampleRate=44100, startSample=0),
        ])
        self.assertTrue(results[0]['ok'])
        self.assertEqual(results[0]['segments'], [])
        self.assertEqual(results[0]['signal'], 'silent')
        self.assertFalse(results[0]['rawAudioSaved'])
        self.assertFalse(results[1]['ok'])
        self.assertFalse(results[2]['ok'])
        self.assertEqual(results[1]['segments'], [])

    def test_missing_model_is_explicit_and_worker_never_fabricates_words(self):
        with tempfile.TemporaryDirectory(prefix='asr-empty-model-') as directory:
            results = requests([
                dict(id='missing', command='transcribe', pcmBase64=base64.b64encode(bytes([0, 4]) * 16000).decode(), sampleRate=16000, startSample=0),
                dict(id='health', command='health'),
            ], model_path=directory)
        self.assertFalse(results[0]['ok'])
        self.assertEqual(results[0]['segments'], [])
        self.assertIn('not installed', results[0]['error']['message'])
        self.assertTrue(results[1]['ok'])
        self.assertFalse(results[1]['available'])
        self.assertFalse(results[1]['loaded'])

    @unittest.skipUnless(os.environ.get('PHONE_ASR_REAL_TEST') == '1' and os.name == 'nt', 'explicit real synthetic fixture opt-in')
    def test_real_chinese_synthetic_speech_offline_in_memory(self):
        # SpMemoryStream emits PCM in memory; no synthetic audio or real recording is written.
        phrase = '这是一段合成语音测试。今天下午三点，我们在图书馆见面。请记住会议时间，不要打开麦克风。'
        script = """
$ErrorActionPreference = 'Stop'
$voice = New-Object -ComObject SAPI.SpVoice
$voice.Voice = @($voice.GetVoices() | Where-Object { $_.GetDescription() -like '*Huihui*' })[0]
$stream = New-Object -ComObject SAPI.SpMemoryStream
$stream.Format.Type = 18
$voice.AudioOutputStream = $stream
$voice.Rate = -1
$null = $voice.Speak('PHRASE')
[Convert]::ToBase64String([byte[]]$stream.GetData())
""".replace('PHRASE', phrase)
        synth = subprocess.run(['pwsh', '-NoProfile', '-Command', script], capture_output=True,
                               text=True, encoding='utf-8', check=True, timeout=30)
        pcm = base64.b64decode(synth.stdout.strip(), validate=True)
        self.assertGreater(len(pcm), 32000)
        self.assertLessEqual(len(pcm), 960000)
        request = dict(id='synthetic-zh', command='transcribe', pcmBase64=base64.b64encode(pcm).decode(), sampleRate=16000, startSample=160000, language='zh')
        results = requests([dict(id='health-before', command='health'), request, dict(id='health-after', command='health')])
        result = results[1]
        self.assertTrue(result['ok'], result)
        text = ''.join(segment['text'] for segment in result['segments'])
        for anchor in ('下午', '图书馆', '麦克风'):
            self.assertIn(anchor, text)
        self.assertTrue('三点' in text or '3点' in text, text)
        self.assertFalse(results[0]['loaded'])
        self.assertTrue(results[2]['loaded'])
        self.assertTrue(all(segment['startMs'] >= 10000 for segment in result['segments']))
        self.assertTrue(all('uncertain' in segment for segment in result['segments']))
        evidence = dict(fixture='explicit synthetic Microsoft Huihui Desktop; no device or human recording', expected=phrase,
                        sampleRate=16000, bytes=len(pcm), result=result, modelHealth=results[2],
                        scope='Desktop offline ASR only. Not a phone/APK/capture acceptance test.')
        (ROOT / '.venv-asr' / 'synthetic-acceptance.json').write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(evidence, ensure_ascii=False))


if __name__ == '__main__':
    unittest.main()
