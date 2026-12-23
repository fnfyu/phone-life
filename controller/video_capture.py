"""Bounded H264 capture and lossless, ordered storyboards. No video/image files."""
import base64
import datetime as dt
import io
import json
import math
import queue
import subprocess
import threading
import time

from PIL import Image, ImageChops, ImageDraw, ImageFont


def decode_chunks(chunks):
    import av
    decoder = av.CodecContext.create('h264', 'r')
    # Readiness is reported by the encoded-stream reader, independently of
    # decoder buffering; frame threading can therefore keep up with 60 fps.
    decoder.thread_count = 4
    decoder.thread_type = 'FRAME'
    for data in chunks:
        for packet in decoder.parse(data):
            yield from decoder.decode(packet)
    for packet in decoder.parse(b''):
        yield from decoder.decode(packet)
    yield from decoder.decode(None)


class Keyframes:
    def __init__(self, limit, min_interval_ms=0):
        self.limit = limit
        self.min_interval_ms = min_interval_ms
        self.samples = []
        self.thumbnails = []
        self.diffs = []  # cached visual diff between thumbnails[i] and thumbnails[i+1]
        self.previous = None
        self.decoded = self.duplicates = self.dropped = self.bytes = 0
        self.last_time = None
        self.last_kept_time = None
        self.max_gap = 0

    @staticmethod
    def _thumb_diff(a, b):
        histogram = ImageChops.difference(a, b).histogram()
        return sum(value * count for value, count in enumerate(histogram)) / 16384

    def add(self, image, offset_ms, at):
        if (
            self.min_interval_ms > 0
            and self.decoded >= 24
            and self.last_kept_time is not None
            and offset_ms - self.last_kept_time < self.min_interval_ms
        ):
            self.decoded += 1
            self.dropped += 1
            self.last_time = offset_ms
            return
        small = image.convert('L').resize((128, 128), Image.Resampling.BILINEAR)
        self._add(lambda: image, small, offset_ms, at)

    def add_frame(self, frame, offset_ms, at):
        if (
            self.min_interval_ms > 0
            and self.decoded >= 24
            and self.last_kept_time is not None
            and offset_ms - self.last_kept_time < self.min_interval_ms
        ):
            self.decoded += 1
            self.dropped += 1
            self.last_time = offset_ms
            return
        small = frame.reformat(width=128, height=128, format='gray').to_image().convert('L')
        self._add(frame.to_image, small, offset_ms, at)

    def _add(self, image_factory, small, offset_ms, at):
        self.decoded += 1
        if self.last_time is not None:
            self.max_gap = max(self.max_gap, offset_ms-self.last_time)
        self.last_time = offset_ms
        if self.previous is not None and sum(ImageChops.difference(small, self.previous).histogram()[18:]) < 8:
            self.duplicates += 1
            return
        self.previous = small
        self.last_kept_time = offset_ms
        image = image_factory()
        if image.mode != 'RGB':
            image = image.convert('RGB')
        raw_bytes = image.width * image.height * 3
        if raw_bytes > 32*1024*1024:
            image.close()
            self.dropped += 1
            return
        self.bytes += raw_bytes
        self.samples.append({'img': image, 'bytes': raw_bytes, 'at': at, 'offsetMs': round(offset_ms, 3), 'index': self.decoded-1})
        if self.thumbnails:
            self.diffs.append(self._thumb_diff(self.thumbnails[-1], small))
        self.thumbnails.append(small)
        # Retain the opening and newest scene. Compact the least informative
        # interior sample, balancing visual novelty and decoded-frame spacing.
        # A full budget must not turn into an opening-only recording.
        while len(self.samples) > self.limit or self.bytes > 192*1024*1024:
            if len(self.samples) > 2:
                best_idx = 1
                best_score = float('inf')
                for idx in range(1, len(self.samples) - 1):
                    g0 = self.samples[idx]['index'] - self.samples[idx - 1]['index']
                    g1 = self.samples[idx + 1]['index'] - self.samples[idx]['index']
                    score = g0 * g1 * (1.0 + min(self.diffs[idx - 1], self.diffs[idx]) / 255.0)
                    if score < best_score:
                        best_score = score
                        best_idx = idx
                index = best_idx
            else:
                index = 0
            removed = self.samples.pop(index)
            self.bytes -= removed['bytes']
            removed['img'].close()
            self.thumbnails.pop(index).close()
            if len(self.samples) < 2:
                self.diffs.clear()
            elif index == 0:
                self.diffs.pop(0)
            elif index == len(self.samples):
                self.diffs.pop()
            else:
                self.diffs[index - 1] = self._thumb_diff(self.thumbnails[index - 1], self.thumbnails[index])
                self.diffs.pop(index)
            self.dropped += 1

    def storyboards(self, compress_level=1):
        pages = []
        font = ImageFont.load_default(size=22)
        start = 0
        while start < len(self.samples):
            count = min(4, len(self.samples)-start)
            while True:
                group = self.samples[start:start+count]
                images = [s['img'] for s in group]
                width, height = max(i.width for i in images), max(i.height for i in images)
                cols = min(2, len(images))
                page = Image.new('RGB', (width*cols, (height+36)*math.ceil(len(images)/cols)), 'white')
                draw = ImageDraw.Draw(page)
                for index, (image, sample) in enumerate(zip(images, group)):
                    x, y = index % cols*width, index//cols*(height+36)
                    draw.rectangle((x, y, x+width, y+35), fill='black')
                    draw.text((x+8, y+5), '#%02d  ~%.3fs (decoded)' % (start+index+1, sample['offsetMs']/1000), font=font, fill='white')
                    page.paste(image, (x, y+36))
                output = io.BytesIO()
                page.save(output, format='PNG', compress_level=compress_level)
                fits = len(output.getvalue()) <= 12*1024*1024 and page.width*page.height <= 40000000
                page.close()
                if fits:
                    break
                if count == 1:
                    raise ValueError('A video frame exceeds the model image budget; it was not silently resized')
                count = max(1, count//2)
            pages.append({'at': '%s – %s; frames %d–%d; row-major storyboard, original pixels; host decoder receipt times' % (group[0]['at'], group[-1]['at'], start+1, start+len(group)),
                          'screenshot': base64.b64encode(output.getvalue()).decode('ascii'), 'sampleCount': len(group)})
            start += count
        return pages


def _capture_from_timeline(controller, serial, stream, package, params, duration, maximum):
    from android_controller import ControllerError
    lookback_ms = params.get('lookbackMs')
    frame_cap = min(maximum, 20)
    now_mono = time.monotonic()
    wall = time.time()
    if isinstance(lookback_ms, int) and 500 <= lookback_ms <= 30000:
        since_mono = now_mono - (lookback_ms / 1000.0)
        sliced = stream.slice(since_mono, now_mono, max_frames=frame_cap)
        if sliced:
            selected = Keyframes(frame_cap)
            first_mono = sliced[0][1]
            for png, mono, iso, _sha in sliced:
                with Image.open(io.BytesIO(png)) as img:
                    selected.add(img.convert('RGB'), (mono - first_mono) * 1000.0, iso)
            if selected.samples:
                return {
                    'source': 'screen-timeline-slice',
                    'package': package,
                    'startedAt': sliced[0][2],
                    'endedAt': sliced[-1][2],
                    'timeBasis': 'host-timeline-ring-buffer; deduplicated frames',
                    'decodedFrames': len(sliced),
                    'duplicateFrames': selected.duplicates,
                    'droppedFrames': selected.dropped,
                    'encodedBytes': sum(len(s[0]) for s in sliced),
                    'maxDecodeGapMs': round(selected.max_gap, 3),
                    'frames': selected.storyboards(compress_level=1),
                    'samples': [{k: v for k, v in s.items() if k not in {'img', 'bytes'}} | {'text': ''} for s in selected.samples],
                }
    # Live continuous-timeline forward window without tearing down the hardware stream.
    started_mono = now_mono
    print(json.dumps({'event': 'video-ready', 'serial': serial, 'traceId': params.get('traceId'), 'basis': 'live-hardware-timeline'}), flush=True)
    deadline = started_mono + (duration / 1000.0)
    next_check = started_mono + 1.2
    while True:
        now_loop = time.monotonic()
        if now_loop >= deadline or stream.stopped:
            break
        sleep_s = min(0.3, deadline - now_loop)
        if sleep_s > 0:
            time.sleep(sleep_s)
        now_after = time.monotonic()
        if now_after >= next_check and now_after < deadline:
            next_check = now_after + 1.2
            controller.require_unlocked(serial)
            if controller.foreground(serial) != package:
                raise ControllerError('VIDEO_FOREGROUND_CHANGED', 'Foreground changed during video capture; discarded')
    if stream.stopped:
        return None
    ended_mono = time.monotonic()
    ended_wall = time.time()
    sliced = stream.slice(started_mono, ended_mono, max_frames=frame_cap)
    if not sliced and stream.latest is not None:
        png, mono, iso = stream.latest
        sliced = [(png, mono, iso, '')]
    if not sliced:
        return None
    selected = Keyframes(frame_cap)
    for png, mono, iso, _sha in sliced:
        with Image.open(io.BytesIO(png)) as img:
            selected.add(img.convert('RGB'), max(0.0, (mono - started_mono) * 1000.0), iso)
    if not selected.samples:
        return None
    return {
        'source': 'adb-hw-timeline',
        'package': package,
        'startedAt': dt.datetime.fromtimestamp(wall, dt.timezone.utc).isoformat(),
        'endedAt': dt.datetime.fromtimestamp(ended_wall, dt.timezone.utc).isoformat(),
        'timeBasis': 'host-hardware-timeline; live ring buffer without recorder restart',
        'decodedFrames': len(sliced),
        'duplicateFrames': selected.duplicates,
        'droppedFrames': selected.dropped,
        'encodedBytes': sum(len(s[0]) for s in sliced),
        'maxDecodeGapMs': round(selected.max_gap, 3),
        'frames': selected.storyboards(compress_level=1),
        'samples': [{k: v for k, v in s.items() if k not in {'img', 'bytes'}} | {'text': ''} for s in selected.samples],
    }


def capture(controller, serial, params):
    from android_controller import ControllerError
    try:
        import av
    except ImportError:
        raise ControllerError('VIDEO_DECODER_UNAVAILABLE', 'Install controller/video-requirements.txt into the configured private Python') from None
    duration, maximum, bitrate = params.get('duration'), params.get('maxFrames', 48), params.get('bitRate', 4000000)
    if type(duration) is not int or not 5000 <= duration <= 20000 or type(maximum) is not int or not 4 <= maximum <= 96 or type(bitrate) is not int or not 1000000 <= bitrate <= 16000000:
        raise ControllerError('INVALID_PARAMS', 'Invalid video capture duration, frame limit or bitrate')
    if params.get('dataConsent') is not True:
        raise ControllerError('VIDEO_NOT_AUTHORIZED', 'Screen data consent is required')
    controller.ensure(serial)
    controller.require_unlocked(serial)
    package = controller.foreground(serial)
    if params.get('freeRoam') is not True and package in (controller.sensitive | set(params.get('sensitivePackages', [])))-set(params.get('allowedSensitivePackages', [])):
        controller.stop_frames()
        raise ControllerError('SENSITIVE_SCREEN', 'Video capture denied for sensitive foreground')
    active_stream = getattr(controller, '_frame_stream', None)
    if (
        active_stream is not None
        and not getattr(active_stream, 'stopped', True)
        and getattr(active_stream, 'serial', None) == serial
        and (
            getattr(active_stream, 'source_name', None) == 'adb-hw-stream'
            or isinstance(params.get('lookbackMs'), int)
        )
    ):
        timeline_result = _capture_from_timeline(controller, serial, active_stream, package, params, duration, maximum)
        if timeline_result is not None:
            return timeline_result
    controller.stop_frames()
    started = time.monotonic()
    wall = time.time()
    command = ('printf "RECORDER:%s:%s\\n" "$$" "$(cut -d \' \' -f 22 /proc/$$/stat)"; '
               f'exec screenrecord --output-format=h264 --bit-rate {bitrate} --time-limit {math.ceil(duration/1000)} -')
    process = subprocess.Popen([controller.adb.path, '-s', serial, 'exec-out', 'sh', '-c', command],
                               stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    stopped = threading.Event()
    errors = []
    recorder = None

    def stop():
        if process.poll() is None:
            if recorder:
                pid, origin = recorder
                script = 'if [ "$(cut -d \' \' -f 22 /proc/%s/stat 2>/dev/null)" = "%s" ] && [ "$(cat /proc/%s/comm 2>/dev/null)" = screenrecord ]; then kill -INT %s; fi' % (pid, origin, pid, pid)
                try:
                    controller.adb.run(serial, ['shell', script], timeout=2, check=False)
                except ControllerError:
                    pass  # A disconnected phone is still bounded by screenrecord's time limit.
            process.kill()

    def monitor():
        while not stopped.wait(1.5):
            try:
                controller.require_unlocked(serial)
                if controller.foreground(serial) != package:
                    raise ControllerError('VIDEO_FOREGROUND_CHANGED', 'Foreground changed during video capture; discarded')
            except Exception as error:
                errors.append(error)
                stop()
                return
    watcher = threading.Thread(target=monitor, daemon=True)
    watcher.start()
    timer = threading.Timer(duration/1000+4, stop)
    timer.daemon = True
    timer.start()
    selected, encoded_bytes = Keyframes(maximum, min_interval_ms=160), 0
    pending = queue.SimpleQueue()
    read_errors = []
    recording_ended = None
    def read_stream():
        nonlocal recording_ended
        try:
            read_chunks()
        except Exception as error:
            read_errors.append(error)
            stop()
        finally:
            recording_ended = time.time()
            stopped.set()
            timer.cancel()
            pending.put(None)

    def read_chunks():
        nonlocal encoded_bytes, recorder
        import re
        marker = process.stdout.readline(100)
        match = re.fullmatch(rb'RECORDER:([1-9][0-9]*):([0-9]+)\r?\n', marker)
        if not match:
            if errors:
                raise errors[0]
            raise ControllerError('VIDEO_CAPTURE_FAILED', 'Recorder ownership header missing')
        recorder = tuple(v.decode('ascii') for v in match.groups())
        print(json.dumps({'event': 'video-owner', 'serial': serial, 'pid': recorder[0], 'origin': recorder[1]}), flush=True)
        header = bytearray()
        ready = False
        while True:
            data = process.stdout.read1(65536)
            encoded_bytes += len(data)
            if encoded_bytes > 64*1024*1024:
                raise ControllerError('VIDEO_CAPTURE_LIMIT', 'Encoded video exceeded the bounded capture budget')
            if not data:
                break
            if not ready:
                header.extend(data[:64])
                # A static screen may not provide the next access-unit boundary
                # until EOF. Encoded output establishes readiness without waiting
                # for a future frame merely to release the first decoded image.
                if b'\x00\x00\x01' in header:
                    ready = True
                    print(json.dumps({'event': 'video-ready', 'serial': serial, 'traceId': params.get('traceId'), 'basis': 'first-h264-bitstream'}), flush=True)
            pending.put(data)

    def chunks():
        while True:
            data = pending.get()
            if data is None:
                if read_errors:
                    raise read_errors[0]
                return
            yield data

    # Drain the bounded encoded stream independently of expensive PNG/keyframe
    # processing, so decoder backpressure cannot hold the phone recorder open.
    reader = threading.Thread(target=read_stream, daemon=True)
    reader.start()
    try:
        for frame in decode_chunks(chunks()):
            now = time.monotonic()
            selected.add_frame(frame, (now-started)*1000, dt.datetime.fromtimestamp(wall+now-started, dt.timezone.utc).isoformat())
        if errors:
            raise errors[0]
        code = process.wait(timeout=3)
        if code or not selected.samples:
            raise ControllerError('VIDEO_CAPTURE_FAILED', 'screenrecord exit=%s, decoded=%d, bytes=%d, elapsedMs=%d: ' % (code, selected.decoded, encoded_bytes, (time.monotonic()-started)*1000)+process.stderr.read(1000).decode('utf8', errors='replace'))
        ended = recording_ended
        return {'source': 'adb-screenrecord-h264', 'package': package, 'startedAt': dt.datetime.fromtimestamp(wall, dt.timezone.utc).isoformat(),
                'endedAt': dt.datetime.fromtimestamp(ended, dt.timezone.utc).isoformat(), 'timeBasis': 'host-decoded-frame-arrival; phone presentation timestamps unavailable',
                'decodedFrames': selected.decoded, 'duplicateFrames': selected.duplicates, 'droppedFrames': selected.dropped, 'encodedBytes': encoded_bytes,
                'maxDecodeGapMs': round(selected.max_gap, 3), 'frames': selected.storyboards(compress_level=1),
                'samples': [{k: v for k, v in s.items() if k not in {'img', 'bytes'}} | {'text': ''} for s in selected.samples]}
    finally:
        stopped.set()
        timer.cancel()
        stop()
        process.wait(timeout=3)
        reader.join(3)
        process.stdout.close()
        process.stderr.close()
        watcher.join(3)
