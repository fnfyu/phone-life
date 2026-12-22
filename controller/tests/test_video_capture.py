from fractions import Fraction
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import io
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import av
from PIL import Image, ImageDraw
from video_capture import Keyframes, decode_chunks, capture
from android_controller import ControllerError


def short_intro():
    encoder = av.CodecContext.create('libx264', 'w')
    encoder.width, encoder.height = 320, 240
    encoder.pix_fmt = 'yuv420p'
    encoder.time_base, encoder.framerate = Fraction(1, 30), Fraction(30, 1)
    encoder.options = {'preset': 'ultrafast', 'tune': 'zerolatency', 'crf': '0'}
    result = bytearray()
    for index in range(18):
        step = index//3
        image = Image.new('RGB', (320, 240), [(220, 20, 20), (20, 220, 20), (20, 20, 220), (220, 220, 20), (220, 20, 220), (20, 220, 220)][step])
        ImageDraw.Draw(image).text((70, 90), 'STEP '+str(step+1), fill='white', font_size=32)
        frame = av.VideoFrame.from_image(image)
        frame.pts = index
        for packet in encoder.encode(frame):
            result.extend(bytes(packet))
    for packet in encoder.encode(None):
        result.extend(bytes(packet))
    return bytes(result)


class VideoCaptureTest(unittest.TestCase):
    def test_slow_frame_processing_does_not_block_recording_output_or_trigger_its_watchdog(self):
        state = {'ended': False, 'killed': False}
        class Output(io.BytesIO):
            def read1(self, count):
                value = self.read(count)
                if not value:
                    state['ended'] = True
                return value
        process = SimpleNamespace(stdout=Output(b'RECORDER:123:456\n'+short_intro()), stderr=io.BytesIO(),
                                  poll=lambda: 0 if state['ended'] else None,
                                  kill=lambda: state.update(killed=True), wait=lambda timeout: 1 if state['killed'] else 0)
        controller = SimpleNamespace(adb=SimpleNamespace(path='fixture-adb', run=lambda *a, **kw: None), sensitive=set(),
                                     ensure=lambda s: None, require_unlocked=lambda s: None,
                                     foreground=lambda s: 'com.example.intro', stop_frames=lambda: None)
        timer = threading.Timer
        add = Keyframes._add
        def slow_add(*args):
            time.sleep(.02)
            return add(*args)
        with patch('video_capture.subprocess.Popen', return_value=process), patch('video_capture.threading.Timer', side_effect=lambda interval, callback: timer(.1, callback)), patch.object(Keyframes, '_add', slow_add):
            result = capture(controller, 'FIXTURE', {'duration': 5000, 'dataConsent': True, 'freeRoam': True})
        self.assertFalse(state['killed'])
        self.assertEqual(result['decodedFrames'], 18)

    def test_fragmented_h264_keeps_all_six_100ms_scenes_in_order(self):
        blob = short_intro()
        selected = Keyframes(48)
        frames = list(decode_chunks(blob[i:i+57] for i in range(0, len(blob), 57)))
        for index, frame in enumerate(frames):
            selected.add_frame(frame, index*1000/30, str(index))
        self.assertEqual(selected.decoded, 18)
        self.assertEqual([s['index'] for s in selected.samples], [0, 3, 6, 9, 12, 15])
        self.assertEqual([p['sampleCount'] for p in selected.storyboards()], [4, 2])
        self.assertEqual(selected.dropped, 0)

    def test_overflow_is_reported_instead_of_pretending_every_scene_was_retained(self):
        selected = Keyframes(4)
        for index in range(8):
            selected.add(Image.new('RGB', (40, 40), 'white' if index%2 else 'black'), index*100, str(index))
        self.assertEqual(len(selected.samples), 4)
        self.assertEqual(selected.dropped, 4)

    def test_capacity_keeps_the_end_of_a_changing_clip_instead_of_only_its_opening(self):
        selected = Keyframes(4)
        for index in range(20):
            selected.add(Image.new('RGB', (40, 40), 'white' if index%2 else 'black'), index*100, str(index))
        indexes = [sample['index'] for sample in selected.samples]
        self.assertEqual(indexes[0], 0)
        self.assertEqual(indexes[-1], 19)
        self.assertTrue(any(5 <= i <= 14 for i in indexes))
        self.assertEqual(selected.dropped, 16)

    def test_foreground_change_stops_and_releases_the_owned_capture_process(self):
        processes = []
        original = subprocess.Popen
        controller = SimpleNamespace(adb=SimpleNamespace(path='fixture-adb'), sensitive=set(), ensure=lambda s: None,
                                     require_unlocked=lambda s: None, stop_frames=lambda: None)
        calls = 0
        def foreground(serial):
            nonlocal calls
            calls += 1
            return 'com.example.intro' if calls == 1 else 'com.example.other'
        controller.foreground = foreground
        def start(*args, **kwargs):
            process = original([sys.executable, '-u', '-c', 'import time;time.sleep(10)'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                               creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            processes.append(process)
            return process
        with patch('video_capture.subprocess.Popen', side_effect=start):
            with self.assertRaises(ControllerError) as failure:
                capture(controller, 'FIXTURE', {'duration': 5000, 'dataConsent': True, 'freeRoam': True})
        self.assertEqual(failure.exception.code, 'VIDEO_FOREGROUND_CHANGED')
        self.assertIsNotNone(processes[0].poll())


if __name__ == '__main__':
    unittest.main()
