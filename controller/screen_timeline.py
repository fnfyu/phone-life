"""Hardware H.264 screen stream receiver backed by ScreenStreamDaemon + PyAV.
Maintains a strictly bounded in-memory two-tier ring timeline (deduplicated keyframes
+ change/stability metrics) with zero disk persistence and instant sensitive-screen purge."""
from __future__ import annotations

from collections import deque
import datetime as dt
import hashlib
import io
import json
import struct
import subprocess
import threading
import time

from PIL import Image, ImageChops

MAGIC = b'PLVS'
TYPE_CONFIG = 1
TYPE_KEYFRAME = 2
TYPE_FRAME = 3
TYPE_PURGE = 4
TYPE_META = 5

VOICE_BRIDGE_PACKAGE = 'com.dsh.phonelife.voice'
MAX_PACKET_BYTES = 16 * 1024 * 1024
DEFAULT_IDLE_TIMEOUT = 90.0
DEFAULT_TIMELINE_SECONDS = 90.0
DEFAULT_MAX_TIMELINE_FRAMES = 120
DEFAULT_MAX_TIMELINE_BYTES = 40 * 1024 * 1024


class HardwareScreenTimeline:
    """Drop-in compatible timeline stream matching FrameStream's public interface."""

    def __init__(
        self,
        adb_path: str,
        serial: str,
        *,
        max_width: int = 540,
        fps: int = 15,
        bitrate: int = 1_500_000,
        idle_timeout: float = DEFAULT_IDLE_TIMEOUT,
        timeline_seconds: float = DEFAULT_TIMELINE_SECONDS,
        max_timeline_frames: int = DEFAULT_MAX_TIMELINE_FRAMES,
        max_timeline_bytes: int = DEFAULT_MAX_TIMELINE_BYTES,
    ):
        import av  # Ensure PyAV is available before spawning device daemon.
        self._av = av
        self.serial = serial
        self.source_name = 'adb-hw-stream'
        self.idle_timeout = max(1.0, float(idle_timeout))
        self.timeline_seconds = max(1.0, float(timeline_seconds))
        self.max_timeline_frames = max(4, int(max_timeline_frames))
        self.max_timeline_bytes = max(2 * 1024 * 1024, int(max_timeline_bytes))
        self.condition = threading.Condition()
        self.close_lock = threading.Lock()
        self.latest = None  # (png_bytes, mono, iso)
        self._latest_sha = None
        self._latest_thumb = None
        self._latest_content_thumb = None
        self._latest_content_sha = None
        self._timeline = deque()  # (png_bytes, mono, iso, sha)
        self._timeline_bytes = 0
        self.meta = None
        self.decoded_frames = 0
        self.duplicate_frames = 0
        self.change_count = 0
        self.content_change_count = 0
        self.stable_since = time.monotonic()
        self.content_stable_since = self.stable_since
        self.stopped = False
        self.error = None
        self.last_use = time.monotonic()
        self.origin = self.last_use
        self.wall = time.time()

        shell_cmd = (
            f'APK=$(pm path {VOICE_BRIDGE_PACKAGE} 2>/dev/null | head -n 1 | cut -d: -f2); '
            '[ -n "$APK" ] || exit 11; '
            f'CLASSPATH="$APK" exec app_process / {VOICE_BRIDGE_PACKAGE}.ScreenStreamDaemon '
            f'--max-width {int(max_width)} --fps {int(fps)} --bitrate {int(bitrate)}'
        )
        self.process = subprocess.Popen(
            [adb_path, '-s', serial, 'exec-out', 'sh', '-c', shell_cmd],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
        )
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()
        threading.Thread(target=self._watchdog, daemon=True).start()

    def _exact(self, count: int) -> bytes:
        data = bytearray()
        while len(data) < count:
            part = self.process.stdout.read(count - len(data))
            if not part:
                raise OSError('HW_STREAM_EOF')
            data.extend(part)
        return bytes(data)

    def _prune_timeline_locked(self, now_mono: float):
        cutoff = now_mono - self.timeline_seconds
        while self._timeline and (
            self._timeline[0][1] < cutoff
            or len(self._timeline) > self.max_timeline_frames
            or self._timeline_bytes > self.max_timeline_bytes
        ):
            evicted = self._timeline.popleft()
            self._timeline_bytes = max(0, self._timeline_bytes - len(evicted[0]))

    def _ingest_decoded_frame(self, video_frame, mono_stamp: float, iso: str):
        thumb = video_frame.reformat(width=128, height=128, format='gray').to_image().convert('L')
        with self.condition:
            prev_thumb = self._latest_thumb
        is_duplicate = (
            prev_thumb is not None
            and sum(ImageChops.difference(thumb, prev_thumb).histogram()[18:]) < 8
        )
        if is_duplicate:
            with self.condition:
                self.decoded_frames += 1
                self.duplicate_frames += 1
                if self.latest is not None:
                    self.latest = (self.latest[0], mono_stamp, iso)
                if self._timeline:
                    last = self._timeline[-1]
                    self._timeline[-1] = (last[0], mono_stamp, iso, last[3])
                self._prune_timeline_locked(mono_stamp)
                self.condition.notify_all()
            thumb.close()
            return

        buf = io.BytesIO()
        pil_img = video_frame.to_image()
        try:
            pil_img.save(buf, format='PNG', compress_level=1)
        finally:
            pil_img.close()
        raw_png = buf.getvalue()
        frame_sha = hashlib.sha256(raw_png).hexdigest()
        # Exclude top status bar (~7.8%) and bottom gesture bar (~4.7%) so clock/battery ticks
        # do not count as foreground app content changes (e.g., mid-think chat bubble detection).
        content_thumb = thumb.crop((0, 10, 128, 122))
        with self.condition:
            self.decoded_frames += 1
            if self._latest_thumb is None:
                self.stable_since = mono_stamp
                self.content_stable_since = mono_stamp
                self._latest_content_thumb = content_thumb
                self._latest_content_sha = hashlib.sha256(content_thumb.tobytes()).hexdigest()
            else:
                self.change_count += 1
                self.stable_since = mono_stamp
                prev_content = self._latest_content_thumb
                content_changed = (
                    prev_content is None
                    or sum(ImageChops.difference(content_thumb, prev_content).histogram()[18:]) >= 8
                )
                if content_changed:
                    self.content_change_count += 1
                    self.content_stable_since = mono_stamp
                    if prev_content is not None:
                        try:
                            prev_content.close()
                        except Exception:
                            pass
                    self._latest_content_thumb = content_thumb
                    self._latest_content_sha = hashlib.sha256(content_thumb.tobytes()).hexdigest()
                else:
                    content_thumb.close()
                try:
                    self._latest_thumb.close()
                except Exception:
                    pass
            self._latest_thumb = thumb
            self._latest_sha = frame_sha
            self.latest = (raw_png, mono_stamp, iso)
            self._timeline.append((raw_png, mono_stamp, iso, frame_sha))
            self._timeline_bytes += len(raw_png)
            self._prune_timeline_locked(mono_stamp)
            self.condition.notify_all()

    def _read(self):
        decoder = self._av.CodecContext.create('h264', 'r')
        # Single-frame low-delay decoding so the latest screen frame is emitted immediately
        # without being held inside FFmpeg's multi-frame thread pipeline or parser lookahead.
        decoder.thread_count = 1
        csd = bytearray()
        try:
            while not self.stopped:
                header = self._exact(17)
                if header[:4] != MAGIC:
                    raise ValueError('HW_STREAM_MAGIC')
                pkt_type = header[4]
                pts_us, length = struct.unpack('>QI', header[5:17])
                if length > MAX_PACKET_BYTES:
                    raise ValueError('HW_STREAM_OVERSIZE')
                payload = self._exact(length) if length else b''
                if pkt_type == TYPE_META:
                    self.meta = json.loads(payload.decode('utf-8'))
                    continue
                if pkt_type == TYPE_PURGE:
                    self.clear_timeline()
                    continue
                if pkt_type == TYPE_CONFIG:
                    csd = bytearray(payload)
                    continue
                if pkt_type not in (TYPE_KEYFRAME, TYPE_FRAME):
                    continue
                now_mono = time.monotonic()
                iso = dt.datetime.fromtimestamp(
                    self.wall + (now_mono - self.origin), dt.timezone.utc
                ).isoformat()
                unit = bytes(csd) + payload if (pkt_type == TYPE_KEYFRAME and csd) else payload
                packet = self._av.Packet(unit)
                for frame in decoder.decode(packet):
                    self._ingest_decoded_frame(frame, now_mono, iso)
        except (OSError, ValueError, OverflowError, Exception) as error:
            self.error = str(error)
        finally:
            self.close()
            if self.process.stdout:
                self.process.stdout.close()

    def _watchdog(self):
        while not self.stopped:
            time.sleep(0.25)
            now = time.monotonic()
            latest_stamp = self.latest[1] if self.latest else self.origin
            if now - self.last_use > self.idle_timeout or now - latest_stamp > 12.0:
                self.close()

    def clear_timeline(self):
        """Immediately purge all buffered frames from RAM (sensitive/locked screen)."""
        with self.condition:
            self._timeline.clear()
            self._timeline_bytes = 0
            self.latest = None
            self._latest_sha = None
            if self._latest_thumb is not None:
                try:
                    self._latest_thumb.close()
                except Exception:
                    pass
                self._latest_thumb = None
            if self._latest_content_thumb is not None:
                try:
                    self._latest_content_thumb.close()
                except Exception:
                    pass
                self._latest_content_thumb = None
            self._latest_content_sha = None
            self.stable_since = time.monotonic()
            self.content_stable_since = self.stable_since

    def wall_to_mono(self, wall_seconds: float) -> float:
        """Convert a UTC epoch timestamp (seconds) into this stream's monotonic clock."""
        return self.origin + (float(wall_seconds) - self.wall)

    def slice(self, since_mono: float, until_mono: float | None = None, max_frames: int = 12):
        """Return deduplicated frames captured within [since_mono, until_mono] from RAM."""
        self.last_use = time.monotonic()
        with self.condition:
            if self.stopped:
                return []
            items = [
                (png, mono, iso, sha)
                for (png, mono, iso, sha) in self._timeline
                if mono >= since_mono and (until_mono is None or mono <= until_mono)
            ]
        if len(items) <= max_frames:
            return items
        step = (len(items) - 1) / max(1, max_frames - 1)
        return [items[round(i * step)] for i in range(max_frames)]

    def stats(self) -> dict:
        now_mono = time.monotonic()
        with self.condition:
            latest_stamp = self.latest[1] if self.latest else None
            return {
                'source': self.source_name,
                'timelineFrames': len(self._timeline),
                'timelineBytes': self._timeline_bytes,
                'decodedFrames': self.decoded_frames,
                'duplicateFrames': self.duplicate_frames,
                'changeCount': self.change_count,
                'latestSha': self._latest_sha,
                'stableMs': round(max(0.0, (now_mono - self.stable_since) * 1000), 1),
                'contentChangeCount': self.content_change_count,
                'contentLatestSha': self._latest_content_sha,
                'contentStableMs': round(max(0.0, (now_mono - self.content_stable_since) * 1000), 1),
                'latestAgeMs': (
                    round(max(0.0, (now_mono - latest_stamp) * 1000), 1)
                    if latest_stamp is not None
                    else None
                ),
            }

    def get(self, not_before: float, timeout: float = 3.0):
        self.last_use = time.monotonic()
        deadline = self.last_use + timeout
        with self.condition:
            while not self.stopped:
                frame = self.latest
                if frame and frame[1] >= not_before and time.monotonic() - frame[1] < 3.5:
                    return frame
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    # Static hardware stream may not emit a new frame when pixels haven't changed;
                    # if we already have a recent live frame within the heartbeat window, return it.
                    if frame and time.monotonic() - frame[1] < 3.5:
                        return frame
                    break
                self.condition.wait(min(remaining, 0.2))
        self.close()
        raise TimeoutError(self.error or 'HW_STREAM_TIMEOUT')

    def wait_for_change_or_stable(
        self,
        not_before: float,
        *,
        baseline_sha: str | None = None,
        max_wait: float = 0.9,
        stable_ms: int = 240,
        strict_not_before: bool = False,
    ):
        """Post-action fast selection from RAM timeline without extra capture roundtrips."""
        self.last_use = time.monotonic()
        deadline = self.last_use + max(0.1, float(max_wait))
        stable_s = max(0.05, float(stable_ms) / 1000.0)
        with self.condition:
            while not self.stopped:
                now_mono = time.monotonic()
                frame = self.latest
                if frame and frame[1] >= not_before and now_mono - frame[1] < 3.5:
                    changed = baseline_sha is not None and self._latest_sha != baseline_sha
                    if changed and now_mono - self.stable_since >= stable_s:
                        return frame
                    if now_mono >= deadline:
                        return frame
                remaining = deadline - now_mono
                if remaining <= 0:
                    if frame and frame[1] >= not_before and now_mono - frame[1] < 3.5:
                        return frame
                    if not strict_not_before and frame and now_mono - frame[1] < 3.5:
                        return frame
                    break
                self.condition.wait(min(remaining, 0.1))
        if strict_not_before:
            raise TimeoutError(self.error or 'HW_STREAM_POST_ACTION_STALE')
        return self.get(not_before, timeout=max(0.5, max_wait))

    def close(self):
        with self.close_lock:
            with self.condition:
                if self.stopped:
                    if self.process.poll() is None:
                        raise TimeoutError('HW_STREAM_TERMINATION_UNKNOWN')
                    return
                self.stopped = True
                self.latest = None
                self._latest_sha = None
                if self._latest_thumb is not None:
                    try:
                        self._latest_thumb.close()
                    except Exception:
                        pass
                    self._latest_thumb = None
                self._timeline.clear()
                self._timeline_bytes = 0
                self.condition.notify_all()
            if self.process.poll() is None:
                self.process.kill()
            self.process.wait(timeout=2)
