package com.dsh.phonelife.voice;

import android.accessibilityservice.GestureDescription;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;

import org.json.JSONObject;

import java.io.File;
import java.util.Arrays;
import java.util.Comparator;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/** Plays shell-staged personal audio on speaker, optionally synchronized with an accessibility hold gesture for QQ/WeChat voice messages. */
final class BridgeAudioPlayer {
    private static final long MAX_BYTES = 16L * 1024L * 1024L;
    private static final int PRE_ROLL_MS = 350;
    private static final int TAIL_HOLD_MS = 500;
    private static final int MAX_VOICE_PLAY_MS = 57000;
    private static final int MAX_SPEAKER_PLAY_MS = 115000;
    private static final AtomicBoolean ACTIVE = new AtomicBoolean(false);

    private BridgeAudioPlayer() { }

    private static File directory(Context context) throws Exception {
        File dir = new File(context.getCacheDir(), "staged-audio");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("staged dir unavailable");
        if (!dir.getCanonicalFile().getParentFile().equals(context.getCacheDir().getCanonicalFile()))
            throw new IllegalStateException("invalid staged dir");
        return dir;
    }

    static File stagedFile(Context context, String filename) throws Exception {
        if (filename == null || !filename.matches("[0-9a-f-]{36}\\.(?:mp3|wav|m4a)"))
            throw new IllegalArgumentException("invalid staged filename");
        File dir = directory(context);
        File file = new File(dir, filename);
        if (!file.getCanonicalFile().getParentFile().equals(dir.getCanonicalFile()))
            throw new IllegalArgumentException("path escape");
        return file;
    }

    private static void prune(File dir) {
        File[] files = dir.listFiles((folder, name) -> name.matches("[0-9a-f-]{36}\\.(?:mp3|wav|m4a)"));
        if (files == null || files.length < 4) return;
        Arrays.sort(files, Comparator.comparingLong(File::lastModified).reversed());
        for (int i = 3; i < files.length; i++) files[i].delete();
    }

    static ParcelFileDescriptor openForWrite(Context context, String filename) throws Exception {
        File dir = directory(context);
        prune(dir);
        File target = stagedFile(context, filename);
        return ParcelFileDescriptor.open(
            target,
            ParcelFileDescriptor.MODE_WRITE_ONLY
                | ParcelFileDescriptor.MODE_CREATE
                | ParcelFileDescriptor.MODE_TRUNCATE
        );
    }

    static JSONObject play(
        Context context,
        String filename,
        Integer holdX,
        Integer holdY,
        int offsetMs,
        int maxDurationMs
    ) throws Exception {
        if (!ACTIVE.compareAndSet(false, true)) return statusJson("busy");
        File file = null;
        MediaPlayer player = null;
        AudioManager audioManager = context.getSystemService(AudioManager.class);
        int volumeBefore = -1;
        int volumeUsed = -1;
        boolean volumeChanged = false;
        try {
            file = stagedFile(context, filename);
            if (!file.isFile() || file.length() <= 0 || file.length() > MAX_BYTES)
                return statusJson("audio_unavailable");

            boolean holdMode = holdX != null && holdY != null;
            if (holdMode && PhoneLifeAccessibilityService.connected() == null)
                return statusJson("accessibility_disabled");

            player = new MediaPlayer();
            player.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
            );
            player.setDataSource(file.getAbsolutePath());
            player.prepare();

            int audioDurationMs = Math.max(0, player.getDuration());
            int safeOffset = Math.max(0, Math.min(offsetMs, Math.max(0, audioDurationMs - 500)));
            int remaining = audioDurationMs > 0 ? Math.max(500, audioDurationMs - safeOffset) : 10000;
            int playLimit = holdMode
                ? Math.min(MAX_VOICE_PLAY_MS, Math.max(1000, maxDurationMs))
                : Math.min(MAX_SPEAKER_PLAY_MS, Math.max(1000, maxDurationMs));
            int playMs = Math.min(remaining, playLimit);

            if (audioManager != null) {
                volumeBefore = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC);
                int maxVol = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                int desired = Math.max(1, Math.round(maxVol * 0.78f));
                volumeUsed = volumeBefore;
                if (maxVol > 0 && volumeBefore < Math.round(maxVol * 0.70f)) {
                    try {
                        audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, desired, 0);
                        volumeUsed = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC);
                        volumeChanged = volumeUsed != volumeBefore;
                    } catch (SecurityException ignored) {
                        // 勿扰策略限制改音量时保持原音量继续播放并如实回报
                    }
                }
            }

            CountDownLatch playbackLatch = new CountDownLatch(1);
            AtomicReference<String> playbackStatus = new AtomicReference<>("completed");
            player.setOnCompletionListener(mp -> {
                playbackStatus.compareAndSet("playing", "completed");
                playbackLatch.countDown();
            });
            player.setOnErrorListener((mp, what, extra) -> {
                playbackStatus.set("playback_error");
                playbackLatch.countDown();
                return true;
            });

            if (holdMode) {
                long osMax = GestureDescription.getMaxGestureDuration();
                int maxHold = (int) Math.max(3000L, Math.min(59000L, osMax - 500L));
                int holdMs = Math.min(maxHold, Math.max(1200, playMs + PRE_ROLL_MS + TAIL_HOLD_MS));
                int effectivePlayMs = Math.max(500, holdMs - PRE_ROLL_MS - TAIL_HOLD_MS);

                CountDownLatch acceptedLatch = new CountDownLatch(1);
                CountDownLatch gestureLatch = new CountDownLatch(1);
                AtomicBoolean gestureAccepted = new AtomicBoolean(false);
                AtomicReference<String> gestureStatus = new AtomicReference<>("uncertain");

                boolean queued = PhoneLifeAccessibilityService.dispatchHold(
                    holdX,
                    holdY,
                    holdMs,
                    () -> {
                        gestureAccepted.set(true);
                        acceptedLatch.countDown();
                    },
                    value -> {
                        gestureStatus.set(value);
                        acceptedLatch.countDown();
                        gestureLatch.countDown();
                    }
                );
                if (!queued) return statusJson("accessibility_disabled");
                acceptedLatch.await(4000L, TimeUnit.MILLISECONDS);
                if (!gestureAccepted.get()) {
                    return new JSONObject()
                        .put("status", gestureStatus.get())
                        .put("gestureStatus", gestureStatus.get())
                        .put("playbackStatus", "not_started")
                        .put("dispatched", false);
                }

                Thread.sleep(PRE_ROLL_MS);
                if (safeOffset > 0) player.seekTo(safeOffset);
                playbackStatus.set("playing");
                long startedAt = SystemClock.elapsedRealtime();
                player.start();
                boolean finishedNaturally = playbackLatch.await(effectivePlayMs, TimeUnit.MILLISECONDS);
                long playedDurationMs = Math.max(0L, SystemClock.elapsedRealtime() - startedAt);
                if (!finishedNaturally) {
                    playbackStatus.compareAndSet("playing", "completed");
                }
                stopQuietly(player);
                player = null;

                if (!gestureLatch.await(Math.max(5000L, holdMs + 3000L), TimeUnit.MILLISECONDS)) {
                    gestureStatus.compareAndSet("uncertain", "timeout");
                }
                String gStatus = gestureStatus.get();
                String pStatus = playbackStatus.get();
                String overall = "completed".equals(gStatus) && "completed".equals(pStatus)
                    ? "completed"
                    : (!"completed".equals(gStatus) ? gStatus : pStatus);
                return new JSONObject()
                    .put("status", overall)
                    .put("mode", "voice_message")
                    .put("dispatched", true)
                    .put("gestureStatus", gStatus)
                    .put("playbackStatus", pStatus)
                    .put("audioDurationMs", audioDurationMs)
                    .put("offsetMs", safeOffset)
                    .put("playedDurationMs", playedDurationMs)
                    .put("holdDurationMs", holdMs)
                    .put("volumeBefore", volumeBefore)
                    .put("volumeUsed", volumeUsed)
                    .put("volumeRestored", volumeChanged);
            } else {
                if (safeOffset > 0) player.seekTo(safeOffset);
                playbackStatus.set("playing");
                long startedAt = SystemClock.elapsedRealtime();
                player.start();
                boolean finishedNaturally = playbackLatch.await(playMs + 500L, TimeUnit.MILLISECONDS);
                long playedDurationMs = Math.max(0L, SystemClock.elapsedRealtime() - startedAt);
                if (!finishedNaturally) playbackStatus.compareAndSet("playing", "completed");
                stopQuietly(player);
                player = null;
                String pStatus = playbackStatus.get();
                return new JSONObject()
                    .put("status", "completed".equals(pStatus) ? "completed" : pStatus)
                    .put("mode", "speaker")
                    .put("dispatched", true)
                    .put("playbackStatus", pStatus)
                    .put("audioDurationMs", audioDurationMs)
                    .put("offsetMs", safeOffset)
                    .put("playedDurationMs", playedDurationMs)
                    .put("volumeBefore", volumeBefore)
                    .put("volumeUsed", volumeUsed)
                    .put("volumeRestored", volumeChanged);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return statusJson("cancelled");
        } catch (Exception e) {
            return new JSONObject()
                .put("status", "playback_error")
                .put("error", e.getClass().getSimpleName());
        } finally {
            stopQuietly(player);
            if (volumeChanged && audioManager != null && volumeBefore >= 0) {
                try {
                    audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, volumeBefore, 0);
                } catch (SecurityException ignored) { }
            }
            if (file != null) file.delete();
            ACTIVE.set(false);
        }
    }

    private static void stopQuietly(MediaPlayer player) {
        if (player == null) return;
        try { if (player.isPlaying()) player.stop(); } catch (Exception ignored) { }
        try { player.release(); } catch (Exception ignored) { }
    }

    private static JSONObject statusJson(String status) {
        try { return new JSONObject().put("status", status); }
        catch (Exception e) { throw new IllegalStateException(e); }
    }
}
