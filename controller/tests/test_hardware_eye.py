"""Unit tests for Route A hardware eye: HardwareScreenTimeline, UiSocketClient, and timeline watch slicing."""
from fractions import Fraction
import io
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import av
from PIL import Image, ImageDraw
from screen_timeline import HardwareScreenTimeline, MAGIC, TYPE_META, TYPE_KEYFRAME, TYPE_PURGE
from ui_socket import UiSocketClient
from video_capture import capture


def encode_h264_steps(steps):
    encoder = av.CodecContext.create('libx264', 'w')
    encoder.width, encoder.height = 160, 128
    encoder.pix_fmt = 'yuv420p'
    encoder.time_base, encoder.framerate = Fraction(1, 15), Fraction(15, 1)
    encoder.options = {'preset': 'ultrafast', 'tune': 'zerolatency', 'crf': '0'}
    packets = []
    for idx, (color, label) in enumerate(steps):
        img = Image.new('RGB', (160, 128), color)
        ImageDraw.Draw(img).text((20, 40), label, fill='white', font_size=28)
        frame = av.VideoFrame.from_image(img)
        frame.pts = idx
        for pkt in encoder.encode(frame):
            packets.append((idx * 66_000, bytes(pkt)))
    for pkt in encoder.encode(None):
        packets.append((len(steps) * 66_000, bytes(pkt)))
    return packets


def plvs_packet(pkt_type: int, pts_us: int, payload: bytes) -> bytes:
    return MAGIC + struct.pack('>BQI', pkt_type, pts_us, len(payload)) + payload


class HardwareEyeTests(unittest.TestCase):
    def _spawn_hw_timeline(self, blob: bytes, *, hold_seconds: float = 5.0):
        import base64
        encoded = base64.b64encode(blob).decode('ascii')
        script = (
            "import sys,time,base64\n"
            f"data=base64.b64decode('{encoded}')\n"
            "sys.stdout.buffer.write(data)\n"
            "sys.stdout.buffer.flush()\n"
            f"time.sleep({hold_seconds})\n"
        )
        original = subprocess.Popen
        with patch(
            'screen_timeline.subprocess.Popen',
            side_effect=lambda *a, **kw: original([sys.executable, '-u', '-c', script], **kw),
        ):
            return HardwareScreenTimeline('fixture-adb', 'FIXTURE', idle_timeout=15.0)

    def test_hw_timeline_decodes_deduplicates_slices_and_purges_on_control_packet(self):
        # 2 identical red frames, 2 identical green frames, 1 blue frame -> 3 deduplicated keyframes.
        pkts = encode_h264_steps([
            ((220, 30, 30), 'S1'), ((220, 30, 30), 'S1'),
            ((30, 220, 30), 'S2'), ((30, 220, 30), 'S2'),
            ((30, 30, 220), 'S3'),
        ])
        meta = json.dumps({'width': 160, 'height': 128, 'fps': 15}).encode('utf-8')
        stream_bytes = bytearray(plvs_packet(TYPE_META, 0, meta))
        for pts_us, payload in pkts:
            stream_bytes.extend(plvs_packet(TYPE_KEYFRAME, pts_us, payload))

        tl = self._spawn_hw_timeline(bytes(stream_bytes))
        try:
            deadline = time.monotonic() + 3.0
            while tl.stats()['decodedFrames'] < 5 and time.monotonic() < deadline:
                time.sleep(0.02)
            st = tl.stats()
            self.assertEqual(st['source'], 'adb-hw-stream')
            self.assertEqual(st['timelineFrames'], 3)
            self.assertGreaterEqual(st['duplicateFrames'], 2)
            self.assertEqual(st['changeCount'], 2)

            frame = tl.get(tl.origin - 1.0, timeout=1.0)
            self.assertTrue(frame[0].startswith(b'\x89PNG\r\n\x1a\n'))

            sliced = tl.slice(tl.origin - 1.0, max_frames=10)
            self.assertEqual(len(sliced), 3)

            # Lookback watch slices directly from RAM without running screenrecord.
            controller = SimpleNamespace(
                adb=SimpleNamespace(path='fixture-adb'),
                sensitive=set(),
                _frame_stream=tl,
                ensure=lambda s: None,
                require_unlocked=lambda s: None,
                foreground=lambda s: 'com.example.reader',
                stop_frames=lambda: tl.close(),
            )
            watched = capture(controller, 'FIXTURE', {
                'duration': 5000,
                'lookbackMs': 15000,
                'dataConsent': True,
                'freeRoam': True,
            })
            self.assertEqual(watched['source'], 'screen-timeline-slice')
            self.assertEqual(watched['decodedFrames'], 3)
            self.assertTrue(len(watched['frames']) >= 1)

            # Explicit clear_timeline purges RAM immediately.
            tl.clear_timeline()
            self.assertIsNone(tl.latest)
            self.assertEqual(tl.stats()['timelineFrames'], 0)
        finally:
            tl.close()
            tl.reader.join(2)

    def test_hw_timeline_purge_packet_clears_buffer(self):
        pkts = encode_h264_steps([((200, 20, 20), 'A'), ((20, 200, 20), 'B')])
        stream_bytes = bytearray()
        for pts_us, payload in pkts:
            stream_bytes.extend(plvs_packet(TYPE_KEYFRAME, pts_us, payload))
        stream_bytes.extend(plvs_packet(TYPE_PURGE, 999_000, b''))

        tl = self._spawn_hw_timeline(bytes(stream_bytes))
        try:
            deadline = time.monotonic() + 2.0
            while tl.decoded_frames < 2 and time.monotonic() < deadline:
                time.sleep(0.02)
            time.sleep(0.1)
            self.assertIsNone(tl.latest)
            self.assertEqual(tl.stats()['timelineFrames'], 0)
        finally:
            tl.close()
            tl.reader.join(2)

    def test_ui_socket_client_handles_rpc_and_async_events(self):
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.bind(('127.0.0.1', 0))
        port = server.getsockname()[1]
        server.listen(1)
        events_received = []
        server_done = threading.Event()

        def serve():
            conn, _ = server.accept()
            try:
                reader = conn.makefile('r', encoding='utf-8', newline='\n')
                auth = json.loads(reader.readline())
                assert auth.get('auth') == 'secret-token'
                conn.sendall(b'{"ok":true,"protocol":1}\n')
                # Push async event first.
                conn.sendall(b'{"event":"ui-change","package":"com.example.chat","eventSequence":7}\n')
                req = json.loads(reader.readline())
                reply = {'id': req['id'], 'ok': True, 'result': {'status': 'completed', 'echo': req['method']}}
                conn.sendall((json.dumps(reply) + '\n').encode('utf-8'))
                conn.sendall(b'{"event":"screen-off"}\n')
                server_done.wait(2.0)
            finally:
                conn.close()
                server.close()

        t = threading.Thread(target=serve, daemon=True)
        t.start()
        fake_adb = SimpleNamespace(
            text=lambda serial, args, timeout=3: str(port),
            run=lambda serial, args, timeout=2, check=False: None,
        )
        client = UiSocketClient(fake_adb, 'FIXTURE', 'phonelife-ui-test', 'secret-token', on_event=events_received.append)
        try:
            res = client.call('ui_snapshot', {'observationId': 'obs-1'}, timeout=2.0)
            self.assertEqual(res['status'], 'completed')
            self.assertEqual(res['echo'], 'ui_snapshot')
            deadline = time.monotonic() + 1.5
            while len(events_received) < 2 and time.monotonic() < deadline:
                time.sleep(0.02)
            self.assertEqual(events_received[0]['event'], 'ui-change')
            self.assertEqual(events_received[1]['event'], 'screen-off')
        finally:
            server_done.set()
            client.close()
            t.join(2.0)

    def test_batch_device_state_parses_single_shell_roundtrip(self):
        from screen_observation import _batch_device_state, _parse_system_protection
        payload = (
            "__PL_POLICY__\n"
            "  showing=false mIsShowing=false isStatusBarKeyguard=false\n"
            "__PL_ACT__\n"
            "  mResumedActivity: ActivityRecord{abc u0 com.example.music/.MainActivity t12}\n"
            "__PL_WIN__\n"
            "Window #0 Window{w1 u0 com.example.music/.MainActivity}:\n"
            "  mAttrs= type=BASE_APPLICATION fl=0x0\n"
            "  mFrame=[0,0][1080,2400]\n"
            "  mHasSurface=true\n"
            "__PL_DISP__\n"
            "Display: mDisplayId=0\n"
            "  mCurrentFocus=Window{w1 u0 com.example.music/.MainActivity}\n"
        )
        ctrl = SimpleNamespace(
            adb=SimpleNamespace(text=lambda serial, args, timeout=3: payload),
            _foreground_activity={},
        )
        pkg, win_raw, disp_raw = _batch_device_state(ctrl, 'FIXTURE')
        self.assertEqual(pkg, 'com.example.music')
        self.assertEqual(ctrl._foreground_activity['FIXTURE'], 'com.example.music/.MainActivity')
        windows = []
        secure, known, fp = _parse_system_protection(win_raw, disp_raw, details=True, windows_out=windows)
        self.assertFalse(secure)
        self.assertTrue(known)
        self.assertTrue(bool(fp))
        self.assertEqual(len(windows), 1)
        self.assertTrue(windows[0]['focused'])


if __name__ == '__main__':
    unittest.main()
