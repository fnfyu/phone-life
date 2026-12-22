import base64
import io
import os
import subprocess
import sys
import time
import unittest
from unittest.mock import patch
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from frame_stream import FrameStream
from PIL import Image

class FrameStreamTests(unittest.TestCase):
    def stream(self, script):
        original = subprocess.Popen
        with patch('frame_stream.subprocess.Popen', side_effect=lambda *a, **kw: original([sys.executable, '-u', '-c', script], **kw)):
            return FrameStream('fixture-adb', 'fixture-device')

    def test_latest_only_freshness_idle_and_release(self):
        image = io.BytesIO(); Image.new('RGB', (12, 12)).save(image, format='PNG')
        blob = base64.b64encode(image.getvalue()).decode()
        s = self.stream("import sys,time,base64\npng=base64.b64decode('"+blob+"')\nfor i in range(40):\n sys.stdout.buffer.write(('FRAME:'+str(i*.05)+'\\n').encode()+png);sys.stdout.buffer.flush();time.sleep(.05)\ntime.sleep(10)")
        try:
            first = s.get(s.origin)
            time.sleep(.15)
            latest = s.get(s.origin)
            self.assertGreater(latest[1], first[1])
            fresh = s.get(time.monotonic())
            self.assertGreaterEqual(fresh[1], latest[1])
            s.last_use -= 11
            deadline = time.monotonic()+2
            while not s.stopped and time.monotonic() < deadline: time.sleep(.02)
            self.assertTrue(s.stopped)
            self.assertIsNone(s.latest)
        finally:
            s.close(); s.reader.join(2)
        self.assertIsNotNone(s.process.poll())

    def test_invalid_or_disconnected_stream_never_returns_pixels(self):
        for script in ["print('not a PNG')", "pass"]:
            s = self.stream(script)
            with self.assertRaises(TimeoutError): s.get(s.origin, .5)
            s.close(); s.reader.join(2)
            self.assertIsNone(s.latest)

    def test_timeout_stops_child(self):
        s = self.stream('import time;time.sleep(10)')
        with self.assertRaises(TimeoutError): s.get(s.origin, .05)
        s.reader.join(2)
        self.assertIsNotNone(s.process.poll())

    def test_timeline_deduplicates_slices_and_purges_on_clear(self):
        img1 = io.BytesIO(); Image.new('RGB', (12, 12), color=(10, 20, 30)).save(img1, format='PNG')
        img2 = io.BytesIO(); Image.new('RGB', (12, 12), color=(200, 40, 50)).save(img2, format='PNG')
        b1 = base64.b64encode(img1.getvalue()).decode()
        b2 = base64.b64encode(img2.getvalue()).decode()
        script = (
            "import sys,time,base64\n"
            f"p1=base64.b64decode('{b1}')\n"
            f"p2=base64.b64decode('{b2}')\n"
            "seq=[p1,p1,p2,p2,p1]\n"
            "for i,p in enumerate(seq):\n"
            " sys.stdout.buffer.write(('FRAME:'+str(i*.05)+'\\n').encode()+p);sys.stdout.buffer.flush();time.sleep(.04)\n"
            "time.sleep(10)"
        )
        s = self.stream(script)
        try:
            deadline = time.monotonic() + 2
            while s.stats()['changeCount'] < 2 and time.monotonic() < deadline:
                time.sleep(.02)
            st = s.stats()
            self.assertEqual(st['changeCount'], 2)
            self.assertEqual(st['timelineFrames'], 3)
            sliced = s.slice(s.origin - 1)
            self.assertEqual(len(sliced), 3)
            s.clear_timeline()
            self.assertIsNone(s.latest)
            self.assertEqual(s.stats()['timelineFrames'], 0)
        finally:
            s.close(); s.reader.join(2)

if __name__ == '__main__': unittest.main()
