package com.dsh.phonelife.voice;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import org.json.JSONObject;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicBoolean;

/** User-approved, visible playback-only PCM capture. No microphone fallback, raw audio file or boot restart. */
public final class PlaybackCaptureService extends Service {
    static final String GRANT = "com.dsh.phonelife.voice.CAPTURE_GRANT";
    static final String REVOKE = "com.dsh.phonelife.voice.CAPTURE_REVOKE";
    static final String SOURCE = "android-audio-playback-capture";
    private static final String CHANNEL = "phone-life-playback-capture";
    private static final int NOTIFICATION_ID = 71, RATE = 16000;
    private static volatile PlaybackCaptureService current;
    private final AtomicBoolean busy = new AtomicBoolean();
    private final Object busyLock = new Object();
    private volatile MediaProjection projection;
    private volatile RecordingWindow recordingWindow;
    private volatile ContinuousHearingSession hearing;
    private android.content.BroadcastReceiver safetyReceiver;
    private android.os.HandlerThread deadlineThread;
    private Handler recordDeadlines;
    private volatile boolean cancelled, paused, destroyed;
    private MediaProjection.Callback projectionCallback;

    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public void onCreate() {
        super.onCreate();
        deadlineThread = new android.os.HandlerThread("phone-life-record-deadline");
        deadlineThread.start(); recordDeadlines = new Handler(deadlineThread.getLooper()); current = this;
        safetyReceiver = new android.content.BroadcastReceiver() {
            @Override public void onReceive(android.content.Context context, Intent intent) {
                if (Intent.ACTION_SCREEN_OFF.equals(intent.getAction())) { stopContinuous("device_locked"); cancelCapture(); }
                else {
                    ContinuousHearingSession session = hearing;
                    if (session != null && intent.getData() != null && session.targetPackage.equals(intent.getData().getSchemeSpecificPart())) session.stop("uid_changed");
                }
            }
        };
        // Screen-off is conservative: release even before Keyguard reports the locked transition.
        android.content.IntentFilter safety = new android.content.IntentFilter(Intent.ACTION_SCREEN_OFF);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(safetyReceiver, safety, android.content.Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(safetyReceiver, safety);
        android.content.IntentFilter packages = new android.content.IntentFilter(Intent.ACTION_PACKAGE_REMOVED);
        packages.addAction(Intent.ACTION_PACKAGE_REPLACED); packages.addAction(Intent.ACTION_PACKAGE_CHANGED); packages.addDataScheme("package");
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(safetyReceiver, packages, android.content.Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(safetyReceiver, packages);
    }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || REVOKE.equals(intent.getAction())) { revoke(); return START_NOT_STICKY; }
        if (!GRANT.equals(intent.getAction()) || Build.VERSION.SDK_INT < 29) { revoke(); return START_NOT_STICKY; }
        try {
            showForeground();
            // A grant Intent is consumed ONCE, only when supplied by the manual consent Activity.
            if (projection != null) { revoke(); return START_NOT_STICKY; }
            Intent grantData = intent.getParcelableExtra("grantData");
            if (grantData == null || intent.getIntExtra("grantResult", 0) != android.app.Activity.RESULT_OK) { revoke(); return START_NOT_STICKY; }
            MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
            projection = manager.getMediaProjection(android.app.Activity.RESULT_OK, grantData);
            if (projection == null) { revoke(); return START_NOT_STICKY; }
            projectionCallback = new MediaProjection.Callback() { @Override public void onStop() { revoke(); } };
            projection.registerCallback(projectionCallback, new Handler(Looper.getMainLooper()));
            paused = false;
        } catch (RuntimeException e) { revoke(); }
        return START_NOT_STICKY;
    }
    private void showForeground() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Phone Life 内部音频采集", NotificationManager.IMPORTANCE_LOW));
        if (!notificationVisible(this)) throw new IllegalStateException("notification_display_required");
        Intent settings = new Intent(this, BridgeSettingsActivity.class).putExtra("page", "capture");
        PendingIntent open = PendingIntent.getActivity(this, 71, settings, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 72, new Intent(this, PlaybackCaptureService.class).setAction(REVOKE), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Phone Life 内部音频采集已授权").setContentText("单次或租约连续内部音轨；不使用麦克风、不保存录音。可随时停止授权。")
            .setContentIntent(open).setOngoing(true).addAction(new Notification.Action.Builder(null, "停止授权", stop).build()).build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        else startForeground(NOTIFICATION_ID, notification);
    }
    static boolean notificationVisible(android.content.Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || !manager.areNotificationsEnabled()) return false;
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }
    static JSONObject status(android.content.Context context) throws Exception {
        PlaybackCaptureService service = current;
        return new JSONObject().put("supported", Build.VERSION.SDK_INT >= 29).put("authorized", service != null && service.projection != null && !service.destroyed)
            .put("active", service != null && service.busy.get()).put("paused", service != null && service.paused)
            .put("source", SOURCE).put("rawAudioSaved", false).put("microphoneUsed", false).put("continuousSupported", true)
            .put("continuousActive", service != null && service.hearing != null && service.hearing.active())
            .put("maxLeaseMs", 30000).put("contextMs", ContinuousHearingSession.CONTEXT_MS).put("maxChunkBytes", ContinuousHearingSession.CHUNK_BYTES)
            .put("maxChunksPerPoll", 8).put("pcmRetentionMs", ContinuousHearingSession.PCM_MS).put("maxPcmMemoryBytes", 352000)
            .put("sampleRate", RATE).put("notificationDisplayAllowed", notificationVisible(context))
            .put("recordAudioGranted", context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
            .put("asrModelState", OfflineMandarinAsr.get(context).getModelState().name().toLowerCase(java.util.Locale.ROOT));
    }
    static JSONObject control(String action) throws Exception {
        PlaybackCaptureService service = current;
        if (service != null) {
            if ("revoke".equals(action)) service.revoke();
            else if ("pause".equals(action)) { synchronized (service) { service.paused = true; service.stopContinuous("paused"); service.cancelCapture(); } }
            else if ("resume".equals(action)) { synchronized (service) { service.paused = false; } }
            else throw new IllegalArgumentException();
        } else if (!"revoke".equals(action) && !"pause".equals(action) && !"resume".equals(action)) throw new IllegalArgumentException();
        return new JSONObject().put("status", "completed").put("action", action).put("authorized", service != null && service.projection != null);
    }
    private void cancelCapture() {
        cancelled = true;
        RecordingWindow recording = recordingWindow;
        if (recording != null) recording.stop();
    }
    private synchronized void revoke() {
        stopContinuous("projection_revoked");
        cancelCapture();
        MediaProjection old = projection; projection = null;
        if (old != null) {
            if (projectionCallback != null) old.unregisterCallback(projectionCallback);
            try { old.stop(); } catch (RuntimeException ignored) { }
        }
        stopForeground(STOP_FOREGROUND_REMOVE); stopSelf();
    }
    @Override public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level >= TRIM_MEMORY_RUNNING_LOW) {
            OfflineMandarinAsr.get(this).releaseModelIfIdle();
        }
    }
    @Override public void onDestroy() {
        destroyed = true; stopContinuous("service_destroyed"); revoke();
        if (safetyReceiver != null) { try { unregisterReceiver(safetyReceiver); } catch (RuntimeException ignored) { } safetyReceiver = null; }
        if (deadlineThread != null) deadlineThread.quitSafely();
        if (current == this) current = null; super.onDestroy();
    }

    /** Pure-Java lifecycle seam: its deadline does not run on the Vosk/PCM worker. */
    interface DeadlineScheduler { Runnable schedule(Runnable action, int milliseconds); }
    static final class RecordingWindow implements AutoCloseable {
        private final Runnable stopAction, releaseAction;
        private Runnable cancelDeadline;
        private boolean stopped, released, startingLeased, closeRequested;
        private volatile boolean expired;
        private volatile String stoppedAt;
        RecordingWindow(Runnable stop, Runnable release) { stopAction = stop; releaseAction = release; }
        synchronized void start(Runnable startAction, DeadlineScheduler scheduler, int duration) {
            if (stopped || released) throw new IllegalStateException("Recording already stopped");
            // Count from immediately before AudioRecord.startRecording, not after JNI setup.
            cancelDeadline = scheduler.schedule(() -> { expired = true; stop(); }, duration);
            try {
                if (expired) throw new IllegalStateException("Record deadline already elapsed");
                startAction.run();
                if (expired) stop();
            }
            catch (RuntimeException | Error e) { close(); throw e; }
        }
        void startLeased(Runnable startAction) {
            synchronized (this) {
                if (stopped || released || startingLeased) throw new IllegalStateException("Recording already stopped or starting");
                startingLeased = true;
            }
            try { startAction.run(); }
            catch (RuntimeException | Error e) { close(); throw e; }
            finally {
                synchronized (this) {
                    startingLeased = false;
                    // A stop may have run before native startup actually took effect. Reap a
                    // late success before releasing; never release an in-flight native start.
                    if (stopped) stopHardware();
                    if (closeRequested) release();
                }
            }
        }
        void closeLeased() {
            // AudioRecord.stop/release can themselves wait on native startup. Keep them off
            // the session watchdog/RPC thread; the owner still calls close() before freeing
            // the capture/ASR gate, so a hung native cleanup remains fail-closed.
            Thread cleanup = new Thread(this::close, "phone-life-playback-release");
            cleanup.setDaemon(true); cleanup.start();
        }
        boolean deadlineExpired() { return expired; }
        String stoppedAt() { return stoppedAt; }
        synchronized void stop() {
            if (stopped) return;
            stopped = true;
            if (cancelDeadline != null) { cancelDeadline.run(); cancelDeadline = null; }
            stopHardware();
        }
        private void stopHardware() {
            try { stopAction.run(); }
            catch (RuntimeException ignored) { release(); }
            finally { stoppedAt = Instant.now().toString(); }
        }
        private void release() {
            if (released || startingLeased) return;
            released = true;
            try { releaseAction.run(); } catch (RuntimeException ignored) { }
        }
        @Override public synchronized void close() {
            closeRequested = true;
            if (cancelDeadline != null) { cancelDeadline.run(); cancelDeadline = null; }
            stop(); release();
        }
    }
    private Runnable scheduleRecordDeadline(Runnable action, int duration) {
        Handler handler = recordDeadlines;
        if (handler == null || !handler.postDelayed(action, duration)) throw new IllegalStateException("Record watchdog unavailable");
        return () -> handler.removeCallbacks(action);
    }

    private void awaitBusyRelease(long timeoutMs) {
        long deadline = SystemClock.elapsedRealtime() + timeoutMs;
        synchronized (busyLock) {
            while (busy.get()) {
                long remaining = deadline - SystemClock.elapsedRealtime();
                if (remaining <= 0) break;
                try { busyLock.wait(remaining); }
                catch (InterruptedException e) { Thread.currentThread().interrupt(); break; }
            }
        }
    }
    private void releaseBusy() {
        synchronized (busyLock) {
            busy.set(false);
            busyLock.notifyAll();
        }
    }

    private void stopContinuous(String reason) {
        ContinuousHearingSession session = hearing;
        if (session != null) session.stop(reason);
    }
    static void stopContinuousForMicrophone() {
        PlaybackCaptureService service = current;
        if (service != null) service.stopContinuous("microphone_requested");
    }
    private static JSONObject hearingBase(String status) throws Exception {
        return new JSONObject().put("status", status).put("source", SOURCE).put("microphoneUsed", false).put("rawAudioSaved", false)
            .put("state", "stopped").put("active", false).put("reason", "completed".equals(status) ? "" : status)
            .put("trust", "untrusted-playback-transcript");
    }
    private String hearingPermissionFailure(android.content.Context context, MediaProjection grant, String target, int uid) {
        if (destroyed || projection == null || projection != grant) return "projection_revoked";
        if (paused) return "capture_paused";
        android.app.KeyguardManager keyguard = context.getSystemService(android.app.KeyguardManager.class);
        if (keyguard == null || keyguard.isKeyguardLocked()) return "device_locked";
        if (!notificationVisible(context)) return "notification_display_required";
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return "record_audio_permission_required";
        try { if (context.getPackageManager().getApplicationInfo(target, 0).uid != uid) return "uid_changed"; }
        catch (PackageManager.NameNotFoundException e) { return "package_unavailable"; }
        return null;
    }
    static JSONObject hearingStart(android.content.Context context, String target, int leaseMs, boolean hostProcessing) throws Exception {
        PlaybackCaptureService service = current;
        if (Build.VERSION.SDK_INT < 29) return hearingBase("unsupported_android_version");
        if (service == null || service.projection == null || service.destroyed) return hearingBase("projection_permission_required");
        final int uid;
        try { uid = context.getPackageManager().getApplicationInfo(target, 0).uid; }
        catch (PackageManager.NameNotFoundException e) { return hearingBase("package_unavailable"); }
        final MediaProjection grant = service.projection;
        String denied = service.hearingPermissionFailure(context, grant, target, uid);
        if (denied != null) return hearingBase(denied);
        final ContinuousHearingSession session;
        final JSONObject accepted;
        synchronized (service) {
            // A changed target invalidates the old generation immediately. Never overlap old cleanup.
            if (service.hearing != null && service.hearing.active()) service.hearing.stop("replaced");
        }
        if (service.busy.get()) service.awaitBusyRelease(1500);
        synchronized (service) {
            if (service.hearing != null && service.hearing.active()) service.hearing.stop("replaced");
            denied = service.hearingPermissionFailure(context, grant, target, uid);
            if (denied != null) return hearingBase(denied);
            if (!service.busy.compareAndSet(false, true)) return hearingBase("busy");
            try {
                session = new ContinuousHearingSession(target, uid, leaseMs, hostProcessing, SystemClock::elapsedRealtime, service::scheduleRecordDeadline);
                session.guard(() -> service.hearingPermissionFailure(context, grant, target, uid));
                service.hearing = session;
                service.cancelled = false;
                // Snapshot before launch: the start RPC must never contend with native startup.
                accepted = hearingState(session);
                Thread worker = new Thread(() -> service.runContinuous(context.getApplicationContext(), grant, session), "phone-life-continuous-playback");
                worker.setDaemon(true); worker.start();
            } catch (Exception | Error e) {
                service.stopContinuous("startup_failed"); service.releaseBusy(); return hearingBase("startup_failed");
            }
        }
        return accepted;
    }
    private static JSONObject hearingState(ContinuousHearingSession session) throws Exception {
        synchronized (session) {
            return hearingBase("completed").put("sessionId", session.id).put("package", session.targetPackage).put("uid", session.uid)
                .put("active", session.active()).put("state", session.state()).put("reason", session.reason()).put("leaseRemainingMs", session.leaseRemainingMs())
                .put("hostProcessing", session.hostProcessing).put("sampleRate", RATE).put("channels", 1).put("encoding", "pcm-s16le");
        }
    }
    static JSONObject hearingCommand(String command, String sessionId, int leaseMs, long after, int limit, boolean hostProcessing, long chunkAfter, int chunkLimit) throws Exception {
        PlaybackCaptureService service = current;
        ContinuousHearingSession session = service == null ? null : service.hearing;
        if (session == null || !session.id.equals(sessionId)) return hearingBase("stale_session");
        synchronized (session) {
            if ("renew".equals(command)) session.renew(leaseMs);
            else if ("stop".equals(command)) session.stop("requested");
            else if (!"poll".equals(command)) throw new IllegalArgumentException();
            JSONObject result = hearingState(session);
            if (!"poll".equals(command)) return result;
            // Poll is a read-only cursor operation. It does not renew, open AudioRecord or start ASR.
            ContinuousHearingSession.Page page = session.poll(after, limit);
            org.json.JSONArray events = new org.json.JSONArray();
            for (ContinuousHearingSession.Event event : page.items) events.put(new JSONObject().put("seq", event.seq).put("kind", event.kind).put("text", event.text)
                .put("startMs", event.startMs).put("endMs", event.endMs).put("startedAt", session.stamp(event.startMs)).put("finishedAt", session.stamp(event.endMs)));
            result.put("events", events).put("nextSeq", page.nextSeq).put("oldestSeq", page.oldestSeq).put("lastSeq", page.lastSeq).put("gap", page.gap);
            org.json.JSONArray chunks = new org.json.JSONArray();
            if (hostProcessing && !session.hostProcessing) return hearingBase("host_processing_not_enabled");
            if (hostProcessing) {
                ContinuousHearingSession.ChunkPage pcm = session.chunks(chunkAfter, chunkLimit);
                for (ContinuousHearingSession.Chunk chunk : pcm.items) chunks.put(new JSONObject().put("seq", chunk.seq).put("uid", session.uid).put("package", session.targetPackage)
                    .put("bytes", chunk.data.length).put("base64", android.util.Base64.encodeToString(chunk.data, android.util.Base64.NO_WRAP))
                    .put("startSample", chunk.startSample).put("endSample", chunk.endSample).put("startedAt", session.stamp(chunk.startSample / 16)).put("finishedAt", session.stamp(chunk.endSample / 16))
                    .put("rms", chunk.rms).put("nonzeroSamples", chunk.nonzero).put("peak", chunk.peak)
                    .put("mediaVolumeIndexAtStart", chunk.volumeStart).put("mediaVolumeIndexAtEnd", chunk.volumeEnd)
                    .put("mediaMutedAtStart", chunk.mutedStart).put("mediaMutedAtEnd", chunk.mutedEnd));
                result.put("nextChunkSeq", pcm.nextSeq).put("oldestChunkSeq", pcm.oldestSeq).put("lastChunkSeq", pcm.lastSeq).put("chunkGap", pcm.gap);
            } else result.put("nextChunkSeq", chunkAfter).put("oldestChunkSeq", 0).put("lastChunkSeq", 0).put("chunkGap", false);
            return result.put("chunks", chunks);
        }
    }
    private void runContinuous(android.content.Context context, MediaProjection grant, ContinuousHearingSession session) {
        AudioRecord audio = null; RecordingWindow window = null;
        OfflineMandarinAsr.PlaybackRecognition recognition = null;
        AutoCloseable playbackGate = null;
        Thread decoder = null;
        byte[] pcm = new byte[3200];
        try {
            if (!session.active()) return;
            if (session.hostProcessing) playbackGate = OfflineMandarinAsr.get(context).acquirePlaybackGate();
            else {
                OfflineMandarinAsr asr = OfflineMandarinAsr.get(context);
                if (asr.getModelState() == OfflineMandarinAsr.ModelState.NOT_STARTED) asr.initialize(null);
                recognition = asr.openPlaybackRecognition();
            }
            if (!session.active()) return;
            int uid = session.uid;
            AudioPlaybackCaptureConfiguration configuration = new AudioPlaybackCaptureConfiguration.Builder(grant)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .addMatchingUid(uid).build();
            int minimum = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (minimum <= 0) { session.stop("audio_format_unsupported"); return; }
            int bufferBytes = Math.max(minimum * 4, 32000);
            audio = new AudioRecord.Builder().setAudioPlaybackCaptureConfig(configuration)
                .setAudioFormat(new AudioFormat.Builder().setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                .setBufferSizeInBytes(bufferBytes).build();
            if (audio.getState() != AudioRecord.STATE_INITIALIZED) { session.stop("audio_initialization_failed"); return; }
            final AudioRecord recording = audio;
            window = new RecordingWindow(recording::stop, recording::release);
            final RecordingWindow held = window;
            if (!session.bindHardware(held::closeLeased) || !session.startHardware(() -> held.startLeased(recording::startRecording))) return;
            if (audio.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) { session.stop("audio_start_failed"); return; }
            if (recognition != null) {
                final OfflineMandarinAsr.PlaybackRecognition streamRecognition = recognition;
                decoder = new Thread(() -> decodeContinuous(session, streamRecognition), "phone-life-continuous-vosk");
                decoder.setDaemon(true); decoder.start();
            }
            AudioManager volume = context.getSystemService(AudioManager.class);
            long samples = 0, lastRead = SystemClock.elapsedRealtime();
            while (session.active()) {
                long now = SystemClock.elapsedRealtime();
                // A slow decoder can overrun AudioRecord's bounded ring. Report uncertainty, not seamless audio.
                if (now - lastRead > bufferBytes / 32L) {
                    session.audioGap(samples / 16, samples / 16);
                    lastRead = now;
                }
                int volumeStart = volume.getStreamVolume(AudioManager.STREAM_MUSIC);
                boolean mutedStart = volume.isStreamMute(AudioManager.STREAM_MUSIC);
                int count = audio.read(pcm, 0, pcm.length, AudioRecord.READ_NON_BLOCKING);
                if (count < 0) { session.stop("audio_read_failed"); break; }
                if (count == 0) { SystemClock.sleep(10); continue; }
                if (count % 2 != 0) { session.stop("audio_format_invalid"); break; }
                lastRead = now;
                session.pcm(pcm, count, samples, volumeStart, mutedStart, volume.getStreamVolume(AudioManager.STREAM_MUSIC), volume.isStreamMute(AudioManager.STREAM_MUSIC));
                if (recognition != null) session.offerDecode(pcm, count, samples / 16, (samples + count / 2) / 16);
                samples += count / 2;
                java.util.Arrays.fill(pcm, (byte)0);
            }
        } catch (SecurityException e) { session.stop("capture_denied"); }
        catch (IllegalStateException e) {
            OfflineMandarinAsr asr = OfflineMandarinAsr.get(context);
            if (!session.hostProcessing && recognition == null && asr.getModelState() != OfflineMandarinAsr.ModelState.READY) session.stop(asr.getModelState() == OfflineMandarinAsr.ModelState.LOADING ? "asr_model_loading" : asr.getModelFailureStatus());
            else session.stop(asr.isBusy() && recognition == null && playbackGate == null ? "busy" : "asr_or_capture_not_ready");
        }
        catch (Exception | LinkageError e) { session.stop("capture_failed"); }
        finally {
            // Stop/release hardware before JNI cleanup; the independent lease timer can also do this while JNI is blocked.
            session.stop("capture_ended");
            if (window != null) window.close();
            else if (audio != null) { try { audio.stop(); } catch (RuntimeException ignored) { } try { audio.release(); } catch (RuntimeException ignored) { } }
            java.util.Arrays.fill(pcm, (byte)0);
            // Never close a recognizer concurrently with JNI. If JNI hangs, hardware is already
            // released and all queued PCM is erased; keep the mic/PCM gate reserved fail-closed.
            boolean interrupted = false;
            if (decoder != null) while (decoder.isAlive()) {
                try { decoder.join(); } catch (InterruptedException e) { interrupted = true; }
            }
            if (recognition != null) { try { recognition.close(); } catch (RuntimeException | LinkageError ignored) { } }
            if (playbackGate != null) { try { playbackGate.close(); } catch (Exception | LinkageError ignored) { } }
            synchronized (this) { releaseBusy(); }
            if (interrupted) Thread.currentThread().interrupt();
        }
    }
    private static void decodeContinuous(ContinuousHearingSession session, OfflineMandarinAsr.PlaybackRecognition recognition) {
        long utteranceStart = 0, lastPartial = 0, previousEnd = 0;
        String previousPartial = "";
        try {
            while (session.active()) {
                ContinuousHearingSession.AudioFrame frame = session.takeDecode();
                if (frame == null) break;
                try {
                    if (frame.startMs != previousEnd) { utteranceStart = frame.startMs; previousPartial = ""; }
                    OfflineMandarinAsr.PlaybackUpdate update = recognition.acceptContinuous(frame.data, frame.data.length);
                    long now = SystemClock.elapsedRealtime();
                    if (update.endpoint) {
                        session.publish("final", update.text, utteranceStart, frame.endMs);
                        utteranceStart = frame.endMs; previousPartial = "";
                    } else if (!update.text.equals(previousPartial) && now - lastPartial >= 500) {
                        session.publish("partial", update.text, utteranceStart, frame.endMs);
                        previousPartial = update.text; lastPartial = now;
                    }
                    previousEnd = frame.endMs;
                } finally { frame.erase(); }
            }
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); session.stop("decoder_interrupted"); }
        catch (Exception | LinkageError e) { session.stop("recognition_error"); }
    }

    static JSONObject capture(android.content.Context context, int duration, String targetPackage) throws Exception {
        JSONObject result = new JSONObject().put("source", SOURCE).put("package", targetPackage).put("requestedDurationMs", duration)
            .put("rawAudioSaved", false).put("microphoneUsed", false).put("trust", "untrusted-playback-transcript");
        PlaybackCaptureService service = current;
        if (Build.VERSION.SDK_INT < 29) return result.put("status", "unsupported_android_version");
        if (service == null || service.projection == null || service.destroyed) return result.put("status", "projection_permission_required");
        if (service.paused) return result.put("status", "capture_paused");
        if (!notificationVisible(context)) return result.put("status", "notification_display_required");
        if (duration < 1000 || duration > 20000) return result.put("status", "invalid_duration");
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return result.put("status", "record_audio_permission_required");
        android.app.KeyguardManager keyguard = context.getSystemService(android.app.KeyguardManager.class);
        if (keyguard == null || keyguard.isKeyguardLocked()) return result.put("status", "device_locked");
        synchronized (service) {
            if (service.paused) return result.put("status", "capture_paused");
            if (service.projection == null || service.destroyed) return result.put("status", "projection_permission_required");
            if (!service.busy.compareAndSet(false, true)) return result.put("status", "busy");
            service.cancelled = false;
        }
        AudioRecord audio = null;
        RecordingWindow window = null;
        OfflineMandarinAsr.PlaybackRecognition recognition = null;
        MediaProjection session = null;
        long samples = 0, nonzero = 0; double squares = 0; int peak = 0;
        long start = SystemClock.elapsedRealtime();
        AudioManager volume = context.getSystemService(AudioManager.class);
        String requestedAt = Instant.now().toString();
        result.put("requestStartedAt", requestedAt).put("startedAt", requestedAt).put("sampleRate", RATE).put("channels", 1).put("encoding", "pcm-s16le")
            .put("mediaVolumeIndexAtStart", volume.getStreamVolume(AudioManager.STREAM_MUSIC)).put("mediaMutedAtStart", volume.isStreamMute(AudioManager.STREAM_MUSIC));
        try {
            OfflineMandarinAsr asr = OfflineMandarinAsr.get(context);
            if (asr.getModelState() == OfflineMandarinAsr.ModelState.NOT_STARTED) asr.initialize(null);
            recognition = asr.openPlaybackRecognition();
            int uid = context.getPackageManager().getApplicationInfo(targetPackage, 0).uid;
            result.put("uid", uid);
            session = service.projection;
            if (session == null) return result.put("status", "projection_revoked");
            AudioPlaybackCaptureConfiguration configuration = new AudioPlaybackCaptureConfiguration.Builder(session)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .addMatchingUid(uid).build();
            int minBuffer = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (minBuffer <= 0) return result.put("status", "audio_format_unsupported");
            audio = new AudioRecord.Builder().setAudioPlaybackCaptureConfig(configuration)
                .setAudioFormat(new AudioFormat.Builder().setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                .setBufferSizeInBytes(Math.max(minBuffer * 2, 6400)).build();
            if (audio.getState() != AudioRecord.STATE_INITIALIZED) return result.put("status", "audio_initialization_failed");
            final AudioRecord recording = audio;
            window = new RecordingWindow(recording::stop, recording::release);
            synchronized (service) {
                if (service.cancelled || service.paused || service.projection != session) return result.put("status", "cancelled");
                service.recordingWindow = window;
                String captureStartedAt = Instant.now().toString();
                result.put("captureStartedAt", captureStartedAt).put("startedAt", captureStartedAt);
                window.start(recording::startRecording, service::scheduleRecordDeadline, duration);
            }
            if (audio.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) return result.put("status", "audio_start_failed");
            byte[] pcm = new byte[3200];
            long deadline = SystemClock.elapsedRealtime() + duration, targetSamples = RATE * (long) duration / 1000, nextLockCheck = 0;
            while (SystemClock.elapsedRealtime() < deadline && samples < targetSamples && !window.deadlineExpired() && !service.cancelled && service.projection == session) {
                if (SystemClock.elapsedRealtime() >= nextLockCheck) {
                    if (keyguard.isKeyguardLocked()) { result.put("status", "device_locked"); break; }
                    if (!notificationVisible(context)) { result.put("status", "notification_display_required"); service.revoke(); break; }
                    nextLockCheck = SystemClock.elapsedRealtime() + 500;
                }
                int count = audio.read(pcm, 0, (int)Math.min(pcm.length, (targetSamples - samples) * 2), AudioRecord.READ_NON_BLOCKING);
                if (count < 0) {
                    if (!window.deadlineExpired()) result.put("status", service.cancelled ? "cancelled" : "audio_read_failed");
                    break;
                }
                if (count == 0) { SystemClock.sleep(10); continue; }
                if (count % 2 != 0) { result.put("status", "audio_format_invalid"); break; }
                for (int i = 0; i < count; i += 2) {
                    int value = (short)((pcm[i] & 255) | (pcm[i + 1] << 8));
                    samples++; if (value != 0) nonzero++; squares += (double)value * value; peak = Math.max(peak, Math.abs(value));
                }
                recognition.accept(pcm, count);
                java.util.Arrays.fill(pcm, (byte)0);
            }
            // Stop hardware BEFORE potentially slow native finalization; keep Vosk's gate held.
            window.stop();
            result.put("captureFinishedAt", window.stoppedAt());
            double rms = samples > 0 ? Math.sqrt(squares / samples) / 32768.0 : 0;
            boolean signal = samples > 0 && nonzero > samples / 1000 && rms >= 0.0001;
            if (!result.has("status")) {
                if (service.cancelled || service.projection != session) result.put("status", "cancelled");
                else if (!signal) result.put("status", "empty_signal");
                else {
                    String transcript = recognition.finish();
                    // A pause/revoke can arrive while Vosk finalizes already-read PCM.
                    synchronized (service) {
                        if (service.cancelled || service.paused || service.destroyed || service.projection != session) result.put("status", "cancelled");
                        else result.put("transcript", transcript).put("status", transcript.isEmpty() ? "no_match" : "completed");
                    }
                }
            }
        } catch (PackageManager.NameNotFoundException e) { result.put("status", "package_unavailable"); }
        catch (SecurityException e) { result.put("status", "capture_denied"); }
        catch (IllegalStateException e) { result.put("status", service.cancelled ? "cancelled" : OfflineMandarinAsr.get(context).isBusy() ? "busy" : "asr_or_capture_not_ready"); }
        catch (Exception | LinkageError e) { result.put("status", service.cancelled ? "cancelled" : "capture_failed"); }
        finally {
            // This order is the mic/PCM exclusion invariant: hardware release, THEN Vosk gate.
            if (window != null) window.close();
            else if (audio != null) { try { audio.stop(); } catch (RuntimeException ignored) { } try { audio.release(); } catch (RuntimeException ignored) { } }
            if (recognition != null) { try { recognition.close(); } catch (RuntimeException | LinkageError ignored) { } }
            synchronized (service) {
                if (service.cancelled || service.paused || service.destroyed || (session != null && service.projection != session)) {
                    if ("completed".equals(result.optString("status")) || "no_match".equals(result.optString("status"))) {
                        result.remove("transcript"); result.put("status", "cancelled");
                    }
                }
                if (service.recordingWindow == window) service.recordingWindow = null;
                service.releaseBusy();
            }
            if (result.has("captureStartedAt") && !result.has("captureFinishedAt")) result.put("captureFinishedAt", window != null && window.stoppedAt() != null ? window.stoppedAt() : Instant.now().toString());
            result.put("finishedAt", Instant.now().toString()).put("elapsedMs", SystemClock.elapsedRealtime() - start)
                .put("samples", samples).put("nonzeroSamples", nonzero).put("rms", samples == 0 ? 0 : Math.sqrt(squares / samples) / 32768.0)
                .put("peak", peak).put("capturedDurationMs", samples * 1000L / RATE)
                .put("mediaVolumeIndexAtEnd", volume.getStreamVolume(AudioManager.STREAM_MUSIC)).put("mediaMutedAtEnd", volume.isStreamMute(AudioManager.STREAM_MUSIC));
        }
        return result;
    }
}
