package com.dsh.phonelife.voice;

import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;

/** Hardware-free leased generation. The timer must run independently of the PCM/Vosk worker. */
final class ContinuousHearingSession {
    interface Clock { long now(); }
    interface Scheduler { Runnable schedule(Runnable action, int milliseconds); }
    interface Guard { String failure(); }
    static final int MAX_EVENTS = 256, MAX_CHUNKS = 10, CHUNK_BYTES = 32000, CONTEXT_MS = 120000, PCM_MS = 10000;
    final String id = UUID.randomUUID().toString(), targetPackage;
    final int uid;
    final boolean hostProcessing;
    private long wallStartedAt = System.currentTimeMillis();
    private final Clock clock;
    private final Scheduler scheduler;
    private final ArrayDeque<Event> events = new ArrayDeque<>();
    private final ArrayDeque<Chunk> pcm = new ArrayDeque<>();
    private final ArrayDeque<AudioFrame> decoder = new ArrayDeque<>();
    private long leaseUntil, sequence, chunkSequence;
    private final byte[] pendingPcm = new byte[CHUNK_BYTES];
    private int pendingLength, pendingVolume;
    private long pendingStartSample;
    private boolean pendingMuted;
    private boolean active = true, running, startingHardware;
    private String reason = "";
    private Runnable stopHardware, cancelTimer;
    private Guard guard;

    ContinuousHearingSession(String target, int targetUid, int leaseMs, boolean host, Clock time, Scheduler timer) {
        if (leaseMs < 1000 || leaseMs > 30000 || targetUid < 0) throw new IllegalArgumentException("invalid hearing lease or UID");
        targetPackage = target; uid = targetUid; hostProcessing = host; clock = time; scheduler = timer;
        leaseUntil = clock.now() + leaseMs;
        arm();
    }
    synchronized void guard(Guard value) { guard = value; }
    private void arm() { cancelTimer = scheduler.schedule(this::watchdog, (int)Math.max(1, Math.min(250, leaseUntil - clock.now()))); }
    private synchronized void watchdog() {
        if (!active) return;
        if (clock.now() >= leaseUntil) { stop("lease_expired"); return; }
        if (guard != null) {
            String failure;
            try { failure = guard.failure(); } catch (RuntimeException e) { failure = "safety_check_failed"; }
            if (failure != null) { stop(failure); return; }
        }
        prune(); arm();
    }
    synchronized boolean active() {
        if (active && clock.now() >= leaseUntil) stop("lease_expired");
        return active;
    }
    synchronized String state() { return active() ? (running ? "running" : "starting") : "stopped"; }
    synchronized String reason() { return reason; }
    synchronized long leaseRemainingMs() { return active ? Math.max(0, leaseUntil - clock.now()) : 0; }
    synchronized boolean renew(int leaseMs) {
        if (leaseMs < 1000 || leaseMs > 30000) throw new IllegalArgumentException("invalid lease");
        if (!active) return false;
        if (clock.now() >= leaseUntil) { stop("lease_expired"); return false; }
        leaseUntil = clock.now() + leaseMs;
        return true;
    }
    synchronized boolean bindHardware(Runnable stop) {
        if (!active) { stop.run(); return false; }
        if (stopHardware != null) throw new IllegalStateException("hardware already bound");
        stopHardware = stop; return true;
    }
    boolean startHardware(Runnable start) {
        synchronized (this) {
            if (!active()) return false;
            if (running || startingHardware) throw new IllegalStateException("hardware already started");
            startingHardware = true;
            wallStartedAt = System.currentTimeMillis();
        }
        // Native startup may never return. Never hold the lease/revoke monitor across it.
        try {
            start.run();
            synchronized (this) {
                if (!active()) return false; // A late success cannot revive a stopped generation.
                running = true; return true;
            }
        } finally { synchronized (this) { startingHardware = false; } }
    }
    synchronized void stop(String why) {
        if (!active) return;
        active = false; reason = why;
        if (cancelTimer != null) { cancelTimer.run(); cancelTimer = null; }
        events.clear();
        Arrays.fill(pendingPcm, (byte)0); pendingLength = 0;
        while (!pcm.isEmpty()) erase(pcm.removeFirst());
        while (!decoder.isEmpty()) decoder.removeFirst().erase();
        notifyAll();
        if (stopHardware != null) {
            Runnable release = stopHardware; stopHardware = null;
            try { release.run(); } catch (RuntimeException ignored) { }
        }
    }
    synchronized boolean publish(String kind, String text, long startMs, long endMs) {
        if (!active) return false;
        if (clock.now() >= leaseUntil) { stop("lease_expired"); return false; }
        if (!("partial".equals(kind) || "final".equals(kind) || "gap".equals(kind)) || startMs < 0 || endMs < startMs) throw new IllegalArgumentException();
        if (text == null || text.isEmpty()) return false;
        prune();
        events.addLast(new Event(++sequence, kind, text.substring(0, Math.min(2048, text.length())), startMs, endMs, clock.now()));
        while (events.size() > MAX_EVENTS) events.removeFirst();
        return true;
    }
    synchronized void offerDecode(byte[] buffer, int length, long startMs, long endMs) {
        if (!active()) return;
        if (length < 2 || length > 3200 || length % 2 != 0 || length > buffer.length) throw new IllegalArgumentException("invalid decoder PCM");
        if (decoder.size() >= 20) {
            AudioFrame lost = decoder.removeFirst();
            publish("gap", "asr_backpressure_dropped_pcm", lost.startMs, lost.endMs); lost.erase();
        }
        decoder.addLast(new AudioFrame(Arrays.copyOf(buffer, length), startMs, endMs));
        notifyAll();
    }
    synchronized AudioFrame takeDecode() throws InterruptedException {
        while (active() && decoder.isEmpty()) wait(250);
        return active() ? decoder.removeFirst() : null;
    }
    static final class AudioFrame {
        final byte[] data; final long startMs, endMs;
        AudioFrame(byte[] value, long start, long end) { data = value; startMs = start; endMs = end; }
        void erase() { Arrays.fill(data, (byte)0); }
    }
    synchronized void audioGap(long startMs, long endMs) {
        if (!active()) return;
        publish("gap", "audio_read_delay_possible_loss", startMs, endMs);
        // Do not coalesce bytes on opposite sides of a possible recorder overrun.
        Arrays.fill(pendingPcm, (byte)0); pendingLength = 0;
        if (hostProcessing) ++chunkSequence; // missing sequence is an explicit PCM discontinuity
    }
    synchronized void pcm(byte[] buffer, int length, long startSample, int volumeStart, boolean mutedStart, int volumeEnd, boolean mutedEnd) {
        if (!active() || !hostProcessing) return;
        if (length < 2 || length > 3200 || length % 2 != 0 || length > buffer.length) throw new IllegalArgumentException("invalid PCM");
        prune();
        int offset = 0;
        while (offset < length) {
            if (pendingLength == 0) { pendingStartSample = startSample + offset / 2; pendingVolume = volumeStart; pendingMuted = mutedStart; }
            int copied = Math.min(length - offset, CHUNK_BYTES - pendingLength);
            System.arraycopy(buffer, offset, pendingPcm, pendingLength, copied);
            pendingLength += copied; offset += copied;
            if (pendingLength == CHUNK_BYTES) {
                pcm.addLast(new Chunk(++chunkSequence, Arrays.copyOf(pendingPcm, pendingLength), pendingStartSample, clock.now(), pendingVolume, pendingMuted, volumeEnd, mutedEnd));
                Arrays.fill(pendingPcm, (byte)0); pendingLength = 0;
                while (pcm.size() > MAX_CHUNKS) erase(pcm.removeFirst());
            }
        }
    }
    private void prune() {
        long now = clock.now();
        while (!events.isEmpty() && now - events.peekFirst().observedMs > CONTEXT_MS) events.removeFirst();
        while (!pcm.isEmpty() && now - pcm.peekFirst().observedMs > PCM_MS) erase(pcm.removeFirst());
    }
    private static void erase(Chunk chunk) { Arrays.fill(chunk.data, (byte)0); }
    synchronized Page poll(long after, int limit) {
        if (after < 0 || limit < 1 || limit > 100) throw new IllegalArgumentException();
        prune();
        long oldest = events.isEmpty() ? sequence + 1 : events.peekFirst().seq;
        List<Event> selected = new ArrayList<>(); long next = after; int characters = 0;
        if (active()) for (Event event : events) if (event.seq > after && selected.size() < limit) {
            // Fixed text budget plus 8 x 32KiB PCM keeps encoded bridge responses below 1MiB.
            if (characters + event.text.length() > 16384) break;
            selected.add(event); next = event.seq; characters += event.text.length();
        }
        return new Page(selected, next, oldest, sequence, after < oldest - 1 || after > sequence);
    }
    synchronized ChunkPage chunks(long after, int limit) {
        if (after < 0 || limit < 1 || limit > 8) throw new IllegalArgumentException();
        prune();
        long oldest = pcm.isEmpty() ? chunkSequence + 1 : pcm.peekFirst().seq;
        List<Chunk> selected = new ArrayList<>(); long next = after;
        boolean gap = after < oldest - 1 || after > chunkSequence;
        if (active() && hostProcessing) for (Chunk chunk : pcm) if (chunk.seq > after && selected.size() < limit) {
            if (chunk.seq > next + 1) gap = true;
            selected.add(chunk); next = chunk.seq;
        }
        return new ChunkPage(selected, next, oldest, chunkSequence, gap);
    }
    String stamp(long offsetMs) { return Instant.ofEpochMilli(wallStartedAt + offsetMs).toString(); }
    static final class Event {
        final long seq, startMs, endMs, observedMs;
        final String kind, text;
        Event(long seq, String kind, String text, long start, long end, long observed) {
            this.seq = seq; this.kind = kind; this.text = text; startMs = start; endMs = end; observedMs = observed;
        }
    }
    static final class Chunk {
        final long seq, startSample, endSample, observedMs;
        final byte[] data;
        final int volumeStart, volumeEnd, peak, nonzero;
        final boolean mutedStart, mutedEnd;
        final double rms;
        Chunk(long seq, byte[] data, long start, long observed, int v0, boolean m0, int v1, boolean m1) {
            this.seq = seq; this.data = data; startSample = start; endSample = start + data.length / 2; observedMs = observed;
            volumeStart = v0; mutedStart = m0; volumeEnd = v1; mutedEnd = m1;
            long squares = 0; int peakValue = 0, nonzeroCount = 0;
            for (int i = 0; i < data.length; i += 2) {
                int value = (short)((data[i] & 255) | (data[i + 1] << 8));
                squares += (long)value * value; peakValue = Math.max(peakValue, Math.abs(value)); if (value != 0) nonzeroCount++;
            }
            rms = Math.sqrt((double)squares / (data.length / 2)) / 32768.0; peak = peakValue; nonzero = nonzeroCount;
        }
    }
    static final class Page {
        final List<Event> items; final long nextSeq, oldestSeq, lastSeq; final boolean gap;
        Page(List<Event> value, long next, long oldest, long last, boolean gap) { items = value; nextSeq = next; oldestSeq = oldest; lastSeq = last; this.gap = gap; }
    }
    static final class ChunkPage {
        final List<Chunk> items; final long nextSeq, oldestSeq, lastSeq; final boolean gap;
        ChunkPage(List<Chunk> value, long next, long oldest, long last, boolean gap) { items = value; nextSeq = next; oldestSeq = oldest; lastSeq = last; this.gap = gap; }
    }
}
