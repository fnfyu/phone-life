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

    def test_hw_timeline_ignores_status_bar_clock_tick_in_content_change_count(self):
        # Frame 0 & 1 differ ONLY in the top status bar strip (y < 9 out of 128);
        # Frame 2 changes the middle content area (simulating a new chat bubble).
        encoder = av.CodecContext.create('libx264', 'w')
        encoder.width, encoder.height = 160, 128
        encoder.pix_fmt = 'yuv420p'
        encoder.time_base, encoder.framerate = Fraction(1, 15), Fraction(15, 1)
        encoder.options = {'preset': 'ultrafast', 'tune': 'zerolatency', 'crf': '0'}
        frames_img = []
        for idx in range(3):
            img = Image.new('RGB', (160, 128), (30, 30, 30))
            draw = ImageDraw.Draw(img)
            # Top status bar (y in [0, 8)): flip completely bright on frame 1
            draw.rectangle([0, 0, 159, 7], fill=(240, 240, 240) if idx == 1 else (10, 10, 10))
            if idx == 2:
                # Chat bubble in middle content region
                draw.rectangle([20, 60, 140, 100], fill=(80, 220, 100))
            frames_img.append(img)

        pkts = []
        for idx, img in enumerate(frames_img):
            frame = av.VideoFrame.from_image(img)
            frame.pts = idx
            for pkt in encoder.encode(frame):
                pkts.append((idx * 66_000, bytes(pkt)))
        for pkt in encoder.encode(None):
            pkts.append((len(frames_img) * 66_000, bytes(pkt)))

        # First verify only frames 0 + 1 (status bar only)
        stream_bar_only = bytearray()
        for pts_us, payload in pkts[:2]:
            stream_bar_only.extend(plvs_packet(TYPE_KEYFRAME, pts_us, payload))
        tl1 = self._spawn_hw_timeline(bytes(stream_bar_only))
        try:
            deadline = time.monotonic() + 2.0
            while tl1.stats()['decodedFrames'] < 2 and time.monotonic() < deadline:
                time.sleep(0.02)
            st1 = tl1.stats()
            self.assertEqual(st1['changeCount'], 1)
            self.assertEqual(st1['contentChangeCount'], 0)
            self.assertIsNotNone(st1['contentLatestSha'])
        finally:
            tl1.close()
            tl1.reader.join(2)

        # Now verify all 3 frames (status bar change + real bubble change)
        stream_all = bytearray()
        for pts_us, payload in pkts:
            stream_all.extend(plvs_packet(TYPE_KEYFRAME, pts_us, payload))
        tl2 = self._spawn_hw_timeline(bytes(stream_all))
        try:
            deadline = time.monotonic() + 2.0
            while tl2.stats()['decodedFrames'] < 3 and time.monotonic() < deadline:
                time.sleep(0.02)
            st2 = tl2.stats()
            self.assertEqual(st2['changeCount'], 2)
            self.assertEqual(st2['contentChangeCount'], 1)
        finally:
            tl2.close()
            tl2.reader.join(2)

    def test_hw_timeline_gapless_catchup_watch_covers_think_gap_without_waiting(self):
        import datetime as dt
        pkts = encode_h264_steps([
            ((220, 40, 40), 'G1'),
            ((40, 220, 40), 'G2'),
            ((40, 40, 220), 'G3'),
        ])
        stream_bytes = bytearray()
        for pts_us, payload in pkts:
            stream_bytes.extend(plvs_packet(TYPE_KEYFRAME, pts_us, payload))

        tl = self._spawn_hw_timeline(bytes(stream_bytes))
        try:
            deadline = time.monotonic() + 2.5
            while tl.stats()['timelineFrames'] < 3 and time.monotonic() < deadline:
                time.sleep(0.02)
            # Simulate that previous watch ended 12 seconds ago while the model was thinking.
            since_iso = dt.datetime.fromtimestamp(time.time() - 12.0, dt.timezone.utc).isoformat()
            controller = SimpleNamespace(
                adb=SimpleNamespace(path='fixture-adb'),
                sensitive=set(),
                _frame_stream=tl,
                ensure=lambda s: None,
                require_unlocked=lambda s: None,
                foreground=lambda s: 'com.example.piliplus',
                stop_frames=lambda: tl.close(),
            )
            t0 = time.monotonic()
            watched = capture(controller, 'FIXTURE', {
                'duration': 10000,
                'sinceAt': since_iso,
                'dataConsent': True,
                'freeRoam': True,
            })
            elapsed = time.monotonic() - t0
            self.assertLess(elapsed, 2.0)
            self.assertEqual(watched['source'], 'screen-timeline-catchup')
            self.assertGreaterEqual(watched['catchupMs'], 10000)
            self.assertEqual(watched['decodedFrames'], 3)
            self.assertTrue(len(watched['frames']) >= 1)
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

    def test_vpn_active_parsing_and_package_scoped_cache(self):
        from screen_observation import _parse_vpn_active, _cached_vpn_active
        vivo_off = (
            "Inter-| Receive | Transmit\n"
            "  ip6tnl0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n"
            "  ip6_vti0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n"
            "  ip_vti0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n"
            "  sit0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n"
            "  ccmni0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n"
            "  lo: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0\n"
            "  wlan0: 5000 10 0 0 0 0 0 0 2000 8 0 0 0 0 0 0\n"
        )
        self.assertFalse(_parse_vpn_active(vivo_off))
        self.assertTrue(_parse_vpn_active(vivo_off + "  tun0: 123 4 0 0 0 0 0 0 456 5 0 0 0 0 0 0\n"))
        self.assertTrue(_parse_vpn_active(vivo_off + "  wg0: 10 1 0 0 0 0 0 0 10 1 0 0 0 0 0 0\n"))

        responses = iter([
            vivo_off,
            vivo_off + "  tun0: 1 1 0 0 0 0 0 0 1 1 0 0 0 0 0 0\n",
        ])
        calls = []

        def fake_text(serial, args, timeout=1.5):
            calls.append(args)
            return next(responses)

        ctrl = SimpleNamespace(adb=SimpleNamespace(text=fake_text))
        self.assertIsNone(_cached_vpn_active(ctrl, 'FIXTURE', 'com.twitter.android', False))
        self.assertEqual(len(calls), 0)

        self.assertFalse(_cached_vpn_active(ctrl, 'FIXTURE', 'com.github.metacubex.clash.meta', True))
        self.assertEqual(len(calls), 1)
        # Same package within 10s hits cache
        self.assertFalse(_cached_vpn_active(ctrl, 'FIXTURE', 'com.github.metacubex.clash.meta', True))
        self.assertEqual(len(calls), 1)
        # Switching foreground package invalidates cache immediately
        self.assertTrue(_cached_vpn_active(ctrl, 'FIXTURE', 'com.twitter.android', True))
        self.assertEqual(len(calls), 2)

    def test_observe_skips_second_system_protection_for_free_roam_hw_stream_post_action(self):
        import screen_observation
        from unittest.mock import patch

        png = b'\x89PNG\r\n\x1a\n' + b'\x00' * 16 + (1080).to_bytes(4, 'big') + (2400).to_bytes(4, 'big')
        fake_node = {
            'nodeRef': 'n1',
            'parentRef': None,
            'package': 'com.example.app',
            'className': 'android.widget.TextView',
            'resourceId': 'title',
            'text': 'Hello',
            'description': '',
            'bounds': [0, 0, 100, 100],
            'windowId': 1,
            'visible': True,
            'enabled': True,
            'clickable': False,
            'editable': False,
            'password': False,
            'focused': False,
        }

        def make_ctrl():
            def fake_bridge(serial, method, params, timeout):
                obs_id = params.get('observationId', '')
                return {
                    'uiProtocolVersion': 1,
                    'status': 'completed',
                    'observationId': obs_id,
                    'foregroundPackage': 'com.example.app',
                    'activeWindowId': 1,
                    'width': 1080,
                    'height': 2400,
                    'rotation': 0,
                    'displayId': 0,
                    'generation': 1,
                    'eventSequence': 1,
                    'snapshotId': 'snap-1',
                    'serviceSessionId': 'sess-1',
                    'windowFingerprint': 'wf-1',
                    'complete': True,
                    'truncated': False,
                    'passwordEvidence': 'negative',
                    'secureWindow': False,
                    'windows': [],
                    'nodes': [fake_node],
                }

            return SimpleNamespace(
                adb=SimpleNamespace(runner=None, text=lambda *a, **k: ''),
                sensitive=set(),
                _screen_cache={},
                _uia_cooldown={},
                _foreground_activity={'FIXTURE': 'com.example.app/.Main'},
                _frame_stream=SimpleNamespace(stopped=False, latest=(png, 1.0, '2026-12-29T00:00:00+00:00'), stats=lambda: {}),
                ensure=lambda serial: None,
                _allowed_foreground=lambda serial, add, perm: 'com.example.app',
                _device_bridge=fake_bridge,
                stop_frames=lambda: None,
                status=lambda serial: {
                    'serial': serial, 'connected': True, 'package': 'com.example.app',
                    'battery': 90, 'temperature': 25.0, 'width': 1080, 'height': 2400, 'rotation': 0,
                },
            )

        perf_ticks = iter([0.0, 0.0, 0.0, 0.15, 0.16, 0.2, 0.21])
        def fake_capture(*args, **kwargs):
            return png, 'adb-hw-stream'

        # free_roam=True with live hw stream and capture_ms=150ms (<1200ms) skips 2nd system_protection
        prot_calls_free = 0
        def fake_prot_free(*args, **kwargs):
            nonlocal prot_calls_free
            prot_calls_free += 1
            return False, True, 'fp-1'

        ctrl_free = make_ctrl()
        with patch.object(screen_observation, 'system_protection', side_effect=fake_prot_free), \
             patch.object(screen_observation, 'capture_png', side_effect=fake_capture), \
             patch.object(screen_observation.time, 'perf_counter', side_effect=lambda: next(perf_ticks, 0.25)):
            screen_observation.observe(ctrl_free, 'FIXTURE', include_screenshot=True, free_roam=True, post_action=True)
        self.assertEqual(prot_calls_free, 1)

        # free_roam=False MUST still perform the second system_protection check
        perf_ticks_std = iter([0.0, 0.0, 0.0, 0.15, 0.16, 0.2, 0.21])
        prot_calls_std = 0
        def fake_prot_std(*args, **kwargs):
            nonlocal prot_calls_std
            prot_calls_std += 1
            return False, True, 'fp-1'

        ctrl_std = make_ctrl()
        with patch.object(screen_observation, 'system_protection', side_effect=fake_prot_std), \
             patch.object(screen_observation, 'capture_png', side_effect=fake_capture), \
             patch.object(screen_observation.time, 'perf_counter', side_effect=lambda: next(perf_ticks_std, 0.25)):
            screen_observation.observe(ctrl_std, 'FIXTURE', include_screenshot=True, free_roam=False, post_action=True)
        self.assertEqual(prot_calls_std, 2)

    def test_device_senses_and_vpn_refresh_are_non_blocking_background_caches(self):
        import screen_observation

        senses_done = threading.Event()
        vpn_done = threading.Event()

        def slow_bridge(serial, op, params, timeout):
            time.sleep(0.15)
            senses_done.set()
            return {
                'status': 'completed',
                'mediaVolume': 5,
                'mediaMaxVolume': 15,
                'mediaMuted': False,
                'musicActive': False,
                'battery': 88,
                'temperature': 27.5,
            }

        def slow_adb_text(serial, args, timeout=1.5):
            time.sleep(0.15)
            vpn_done.set()
            return 'Inter-|\n tun0: 123 0 0 0 0 0 0 0 456 0 0 0 0 0 0 0\n'

        ctrl = SimpleNamespace(
            adb=SimpleNamespace(text=slow_adb_text),
            _device_bridge=slow_bridge,
        )

        t0 = time.perf_counter()
        vpn_val = screen_observation._cached_vpn_active(
            ctrl, 'DEV1', 'com.example.app', True, non_blocking=True
        )
        screen_observation._schedule_device_senses_refresh(ctrl, 'DEV1')
        elapsed_ms = (time.perf_counter() - t0) * 1000
        self.assertIsNone(vpn_val)
        self.assertLess(elapsed_ms, 80.0, 'background refresh must not block observe()')

        self.assertTrue(senses_done.wait(1.5))
        self.assertTrue(vpn_done.wait(1.5))
        # Give worker thread a moment to commit caches after signaling
        deadline = time.monotonic() + 1.0
        while (not getattr(ctrl, '_senses_cache', {}).get('DEV1') or not getattr(ctrl, '_vpn_cache', {}).get('DEV1')) and time.monotonic() < deadline:
            time.sleep(0.01)

        self.assertEqual(
            screen_observation._cached_vpn_active(
                ctrl, 'DEV1', 'com.example.app', True, non_blocking=True
            ),
            True,
        )
        self.assertEqual(ctrl._senses_cache['DEV1'][1]['battery'], 88)
        self.assertEqual(ctrl._battery_cache['DEV1'][1], 88)

    def test_downscale_png_if_large_jpeg_mode_produces_smaller_valid_jpeg(self):
        import random
        import screen_observation
        from PIL import Image

        # Build a realistic photo-like textured 1080x2400 image (smooth blocks + texture)
        rng = random.Random(42)
        small = Image.frombytes('RGB', (270, 600), bytes(rng.getrandbits(8) for _ in range(270 * 600 * 3)))
        img = small.resize((1080, 2400), Image.Resampling.BILINEAR)
        buf = io.BytesIO()
        img.save(buf, format='PNG')
        full_png = buf.getvalue()

        wire_jpeg = screen_observation._downscale_png_if_large(full_png, max_width=540, as_jpeg=True)
        wire_png = screen_observation._downscale_png_if_large(full_png, max_width=540, as_jpeg=False)
        self.assertTrue(wire_jpeg.startswith(b'\xff\xd8'), 'JPEG must start with SOI')
        self.assertTrue(wire_jpeg.endswith(b'\xff\xd9'), 'JPEG must end with EOI')
        self.assertLess(len(wire_jpeg), len(wire_png), 'JPEG wire image must be much smaller than downscaled PNG')
        with Image.open(io.BytesIO(wire_jpeg)) as jimg:
            self.assertEqual(jimg.size, (540, 1200))

        self.assertTrue(wire_png.startswith(b'\x89PNG\r\n\x1a\n'))
        with Image.open(io.BytesIO(wire_png)) as pimg:
            self.assertEqual(pimg.size, (540, 1200))


if __name__ == '__main__':
    unittest.main()
