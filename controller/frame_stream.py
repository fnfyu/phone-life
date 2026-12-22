"""One bounded PNG stream with an in-memory deduplicated ring timeline per controller.
No image files, queues or model calls leave RAM here."""
from collections import deque
import datetime as dt
import hashlib
import struct
import subprocess
import threading
import time

LIMIT = 24 * 1024 * 1024
DEFAULT_IDLE_TIMEOUT = 10.0
DEFAULT_TIMELINE_SECONDS = 25.0
DEFAULT_MAX_TIMELINE_FRAMES = 36
DEFAULT_MAX_TIMELINE_BYTES = 24 * 1024 * 1024


class FrameStream:
    def __init__(
        self,
        adb,
        serial,
        *,
        idle_timeout=DEFAULT_IDLE_TIMEOUT,
        timeline_seconds=DEFAULT_TIMELINE_SECONDS,
        max_timeline_frames=DEFAULT_MAX_TIMELINE_FRAMES,
        max_timeline_bytes=DEFAULT_MAX_TIMELINE_BYTES,
    ):
        self.serial = serial
        self.idle_timeout = max(1.0, float(idle_timeout))
        self.timeline_seconds = max(1.0, float(timeline_seconds))
        self.max_timeline_frames = max(2, int(max_timeline_frames))
        self.max_timeline_bytes = max(1024 * 1024, int(max_timeline_bytes))
        self.condition = threading.Condition()
        self.close_lock = threading.Lock()
        self.latest = None
        self._latest_sha = None
        self._timeline = deque()  # entries: (png, mono, iso, sha)
        self._timeline_bytes = 0
        self.change_count = 0
        self.stable_since = time.monotonic()
        self.stopped = False
        self.error = None
        self.last_use = time.monotonic()
        self.origin = self.last_use
        self.wall = time.time()
        # The uptime marker is emitted before each capture, not after transfer.
        command = "sh -c 'while true; do read up rest < /proc/uptime; echo FRAME:$up; screencap -p || exit; sleep 0.25; done'"
        self.process = subprocess.Popen(
            [adb, '-s', serial, 'exec-out', command],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
        )
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()
        threading.Thread(target=self._watchdog, daemon=True).start()

    def _exact(self, count):
        data = bytearray()
        while len(data) < count:
            part = self.process.stdout.read(count - len(data))
            if not part:
                raise OSError('FRAME_STREAM_EOF')
            data.extend(part)
        return bytes(data)

    def _prune_timeline_locked(self, now_mono):
        cutoff = now_mono - self.timeline_seconds
        while self._timeline and (
            self._timeline[0][1] < cutoff
            or len(self._timeline) > self.max_timeline_frames
            or self._timeline_bytes > self.max_timeline_bytes
        ):
            evicted = self._timeline.popleft()
            self._timeline_bytes = max(0, self._timeline_bytes - len(evicted[0]))

    def _read(self):
        first = None
        try:
            while not self.stopped:
                marker = self.process.stdout.readline(80)
                if not marker.startswith(b'FRAME:') or not marker.endswith(b'\n'):
                    raise ValueError('FRAME_STREAM_PROTOCOL')
                uptime = float(marker[6:].strip())
                if first is None:
                    first = uptime
                captured = self.origin + uptime - first
                png = bytearray(self._exact(8))
                if png != b'\x89PNG\r\n\x1a\n':
                    raise ValueError('FRAME_STREAM_PNG')
                while True:
                    header = self._exact(8)
                    size = struct.unpack('>I', header[:4])[0]
                    if len(png) + size + 12 > LIMIT:
                        raise ValueError('FRAME_STREAM_OVERSIZE')
                    png.extend(header)
                    png.extend(self._exact(size + 4))
                    if header[4:] == b'IEND':
                        break
                raw_png = bytes(png)
                frame_sha = hashlib.sha256(raw_png).hexdigest()
                iso = dt.datetime.fromtimestamp(
                    self.wall + uptime - first, dt.timezone.utc
                ).isoformat()
                with self.condition:
                    changed = self._latest_sha is not None and frame_sha != self._latest_sha
                    if self._latest_sha is None:
                        self.stable_since = captured
                    elif changed:
                        self.change_count += 1
                        self.stable_since = captured
                    self._latest_sha = frame_sha
                    self.latest = (raw_png, captured, iso)
                    # Deduplicate consecutive identical frames in the ring buffer while
                    # keeping the newest frame timestamp and memory strictly bounded.
                    if not self._timeline or self._timeline[-1][3] != frame_sha:
                        self._timeline.append((raw_png, captured, iso, frame_sha))
                        self._timeline_bytes += len(raw_png)
                    else:
                        prev = self._timeline[-1]
                        self._timeline[-1] = (prev[0], captured, iso, frame_sha)
                    self._prune_timeline_locked(captured)
                    self.condition.notify_all()
        except (OSError, ValueError, OverflowError) as error:
            self.error = str(error)
        finally:
            self.close()
            if self.process.stdout:
                self.process.stdout.close()

    def _watchdog(self):
        while not self.stopped:
            time.sleep(0.2)
            now = time.monotonic()
            latest_stamp = self.latest[1] if self.latest else self.origin
            if now - self.last_use > self.idle_timeout or now - latest_stamp > 5:
                self.close()

    def clear_timeline(self):
        """Immediately purge buffered screen frames (e.g. on sensitive or locked transitions)."""
        with self.condition:
            self._timeline.clear()
            self._timeline_bytes = 0
            self.latest = None
            self._latest_sha = None
            self.stable_since = time.monotonic()

    def slice(self, since_mono, until_mono=None, max_frames=12):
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

    def stats(self):
        now_mono = time.monotonic()
        with self.condition:
            latest_stamp = self.latest[1] if self.latest else None
            return {
                'timelineFrames': len(self._timeline),
                'timelineBytes': self._timeline_bytes,
                'changeCount': self.change_count,
                'stableMs': round(max(0.0, (now_mono - self.stable_since) * 1000), 1),
                'latestAgeMs': (
                    round(max(0.0, (now_mono - latest_stamp) * 1000), 1)
                    if latest_stamp is not None
                    else None
                ),
            }

    def get(self, not_before, timeout=3):
        self.last_use = time.monotonic()
        deadline = self.last_use + timeout
        with self.condition:
            while not self.stopped:
                frame = self.latest
                if frame and frame[1] >= not_before and time.monotonic() - frame[1] < 2:
                    return frame
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                self.condition.wait(remaining)
        self.close()
        raise TimeoutError(self.error or 'FRAME_STREAM_TIMEOUT')

    def wait_for_change_or_stable(
        self, not_before, *, baseline_sha=None, max_wait=0.9, stable_ms=250
    ):
        """Wait briefly after an action for either a visual change to settle or stability."""
        self.last_use = time.monotonic()
        deadline = self.last_use + max(0.1, float(max_wait))
        stable_s = max(0.05, float(stable_ms) / 1000.0)
        with self.condition:
            while not self.stopped:
                now_mono = time.monotonic()
                frame = self.latest
                if frame and frame[1] >= not_before and now_mono - frame[1] < 2:
                    changed = baseline_sha is not None and self._latest_sha != baseline_sha
                    if changed and now_mono - self.stable_since >= stable_s:
                        return frame
                    if now_mono >= deadline:
                        return frame
                remaining = deadline - now_mono
                if remaining <= 0:
                    if frame and frame[1] >= not_before:
                        return frame
                    break
                self.condition.wait(min(remaining, 0.12))
        return self.get(not_before, timeout=max(0.5, max_wait))

    def close(self):
        with self.close_lock:
            with self.condition:
                if self.stopped:
                    if self.process.poll() is None:
                        raise TimeoutError('FRAME_STREAM_TERMINATION_UNKNOWN')
                    return
                self.stopped = True
                self.latest = None
                self._latest_sha = None
                self._timeline.clear()
                self._timeline_bytes = 0
                self.condition.notify_all()
            if self.process.poll() is None:
                self.process.kill()
            self.process.wait(timeout=2)
