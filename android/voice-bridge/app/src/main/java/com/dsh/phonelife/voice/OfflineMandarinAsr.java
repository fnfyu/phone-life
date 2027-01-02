package com.dsh.phonelife.voice;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import org.json.JSONException;
import org.json.JSONObject;
import org.vosk.LibVosk;
import org.vosk.LogLevel;
import org.vosk.Model;
import org.vosk.Recognizer;
import org.vosk.android.SpeechService;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** Offline, single-utterance Mandarin recognition backed by the bundled Vosk model. */
final class OfflineMandarinAsr {
    static final int MIN_UTTERANCE_MS = 1000;
    static final int MAX_UTTERANCE_MS = 20000;

    private static final String ASSET_ARCHIVE = "vosk-model-small-cn-0.22.zip";
    private static final String MODEL_DIRECTORY = "vosk-model-small-cn-0.22";
    private static final String READY_MARKER = ".phone-life-model-ready";
    private static final String READY_MARKER_CONTENT = "vosk-model-small-cn-0.22";
    private static final long MODEL_LOAD_TIMEOUT_MS = 55000L;
    private static final long MAX_UNPACKED_BYTES = 256L * 1024L * 1024L;
    private static final int MAX_ZIP_ENTRIES = 20000;
    private static final int MAX_ENTRY_NAME_LENGTH = 2048;
    private static final int MAX_TRANSCRIPT_CHARS = 4096;
    private static final int SAMPLE_RATE = 16000;
    private static final long FINAL_RESULT_TIMEOUT_MS = 5000L;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Object INSTANCE_LOCK = new Object();
    private static OfflineMandarinAsr instance;

    enum ModelState { NOT_STARTED, LOADING, READY, ERROR }

    interface ModelStateListener {
        void onModelStateChanged(ModelState state);
    }

    interface ResultListener {
        void onResult(String status, String transcript);
    }

    private final Context appContext;
    private final ExecutorService modelExecutor = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "phone-life-vosk-model");
        thread.setDaemon(true);
        return thread;
    });
    private volatile Model model;
    private volatile ModelState modelState = ModelState.NOT_STARTED;
    private volatile String modelFailureStatus = "asr_model_unavailable";
    private ModelStateListener modelStateListener;
    private Runnable modelLoadWatchdog;
    private long modelLoadGeneration;
    private volatile Session activeSession;
    private final java.util.concurrent.atomic.AtomicBoolean playbackBusy = new java.util.concurrent.atomic.AtomicBoolean();

    private OfflineMandarinAsr(Context context) {
        appContext = context.getApplicationContext();
    }

    static OfflineMandarinAsr get(Context context) {
        synchronized (INSTANCE_LOCK) {
            if (instance == null) {
                instance = new OfflineMandarinAsr(context);
            }
            return instance;
        }
    }

    ModelState getModelState() {
        return modelState;
    }

    String getModelFailureStatus() {
        return modelFailureStatus;
    }

    boolean isBusy() {
        return activeSession != null || playbackBusy.get();
    }

    /** PCM adapter: never constructs SpeechService or opens a microphone. */
    synchronized PlaybackRecognition openPlaybackRecognition() throws IOException {
        if (modelState != ModelState.READY || model == null) throw new IllegalStateException("asr_model_not_ready");
        if (activeSession != null || !playbackBusy.compareAndSet(false, true)) throw new IllegalStateException("busy");
        try { return new PlaybackRecognition(new Recognizer(model, (float) SAMPLE_RATE)); }
        catch (IOException | RuntimeException | LinkageError e) { playbackBusy.set(false); throw e; }
    }
    /** Unloads the native Vosk model when no capture/recognition session is active so Android keeps the service alive. */
    synchronized boolean releaseModelIfIdle() {
        if (activeSession != null || playbackBusy.get() || modelState == ModelState.LOADING) {
            return false;
        }
        Model old = model;
        model = null;
        if (old == null && modelState == ModelState.NOT_STARTED) {
            return false;
        }
        modelState = ModelState.NOT_STARTED;
        closeModel(old);
        notifyModelState(ModelState.NOT_STARTED);
        return true;
    }

    /** Reserves the shared mic/PCM gate without starting on-device Vosk when host ASR is enabled. */
    synchronized AutoCloseable acquirePlaybackGate() {
        if (activeSession != null || !playbackBusy.compareAndSet(false, true)) throw new IllegalStateException("busy");
        final java.util.concurrent.atomic.AtomicBoolean released = new java.util.concurrent.atomic.AtomicBoolean();
        return () -> { if (released.compareAndSet(false, true)) playbackBusy.set(false); };
    }
    final class PlaybackRecognition implements AutoCloseable {
        private final Recognizer recognizer;
        private final StringBuilder text = new StringBuilder();
        private boolean closed;
        PlaybackRecognition(Recognizer value) { recognizer = value; }
        void accept(byte[] pcm, int length) { if (recognizer.acceptWaveForm(pcm, length)) append(recognizer.getResult()); }
        PlaybackUpdate acceptContinuous(byte[] pcm, int length) {
            boolean endpoint = recognizer.acceptWaveForm(pcm, length);
            String json = endpoint ? recognizer.getResult() : recognizer.getPartialResult();
            String value = "";
            try { value = new JSONObject(json).optString(endpoint ? "text" : "partial", "").trim(); }
            catch (JSONException ignored) { }
            return new PlaybackUpdate(endpoint, value);
        }
        String finish() { append(recognizer.getFinalResult()); return text.toString().trim(); }
        private void append(String json) {
            try {
                String value = new JSONObject(json).optString("text", "").trim();
                if (!value.isEmpty() && text.length() < MAX_TRANSCRIPT_CHARS) {
                    if (text.length() > 0) text.append(' ');
                    text.append(value, 0, Math.min(value.length(), MAX_TRANSCRIPT_CHARS - text.length()));
                }
            } catch (JSONException ignored) { }
        }
        @Override public void close() { if (!closed) { closed = true; try { recognizer.close(); } finally { playbackBusy.set(false); } } }
    }

    static final class PlaybackUpdate {
        final boolean endpoint;
        final String text;
        PlaybackUpdate(boolean complete, String value) { endpoint = complete; text = value; }
    }

    void initialize(ModelStateListener listener) {
        modelStateListener = listener;
        ModelState state = modelState;
        if (state == ModelState.NOT_STARTED) {
            modelState = ModelState.LOADING;
            long generation = ++modelLoadGeneration;
            long deadline = SystemClock.elapsedRealtime() + MODEL_LOAD_TIMEOUT_MS;
            modelFailureStatus = "asr_model_unavailable";
            notifyModelState(ModelState.LOADING);
            modelLoadWatchdog = () -> failModelLoad(generation, "asr_model_timeout");
            MAIN.postDelayed(modelLoadWatchdog, MODEL_LOAD_TIMEOUT_MS);
            modelExecutor.execute(() -> loadModel(generation, deadline));
        } else {
            notifyModelState(state);
        }
    }

    void clearStateListener(ModelStateListener listener) {
        if (modelStateListener == listener) {
            modelStateListener = null;
        }
    }

    private void notifyModelState(ModelState state) {
        ModelStateListener listener = modelStateListener;
        if (listener != null) {
            try {
                listener.onModelStateChanged(state);
            } catch (RuntimeException ignored) {
                // UI callback failures must not affect the background model lifecycle.
            }
        }
    }

    private void loadModel(long generation, long deadline) {
        Model loadedModel = null;
        String failureStatus = "asr_model_unavailable";
        try {
            File modelDirectory = prepareModelDirectory(deadline);
            LibVosk.setLogLevel(LogLevel.WARNINGS);
            if (SystemClock.elapsedRealtime() >= deadline) {
                failureStatus = "asr_model_timeout";
            } else {
                loadedModel = new Model(modelDirectory.getAbsolutePath());
                if (SystemClock.elapsedRealtime() >= deadline) {
                    closeModel(loadedModel);
                    loadedModel = null;
                    failureStatus = "asr_model_timeout";
                }
            }
        } catch (IOException exception) {
            if (SystemClock.elapsedRealtime() >= deadline) {
                failureStatus = "asr_model_timeout";
            }
        } catch (RuntimeException | LinkageError exception) {
            if (SystemClock.elapsedRealtime() >= deadline) {
                failureStatus = "asr_model_timeout";
            }
        }

        Model result = loadedModel;
        String failure = failureStatus;
        MAIN.post(() -> completeModelLoad(generation, result, failure));
    }

    private void completeModelLoad(long generation, Model loadedModel, String failureStatus) {
        if (generation != modelLoadGeneration || modelState != ModelState.LOADING) {
            closeModel(loadedModel);
            return;
        }
        if (modelLoadWatchdog != null) {
            MAIN.removeCallbacks(modelLoadWatchdog);
            modelLoadWatchdog = null;
        }
        if (loadedModel == null) {
            failModelLoad(generation, failureStatus);
            return;
        }
        model = loadedModel;
        modelState = ModelState.READY;
        notifyModelState(ModelState.READY);
    }

    private void failModelLoad(long generation, String failureStatus) {
        if (generation != modelLoadGeneration || modelState != ModelState.LOADING) {
            return;
        }
        if (modelLoadWatchdog != null) {
            MAIN.removeCallbacks(modelLoadWatchdog);
            modelLoadWatchdog = null;
        }
        modelFailureStatus = failureStatus;
        modelState = ModelState.ERROR;
        notifyModelState(ModelState.ERROR);
    }

    synchronized void startListening(int durationMs, ResultListener listener) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            MAIN.post(() -> startListening(durationMs, listener));
            return;
        }
        if (listener == null) {
            return;
        }
        if (durationMs < MIN_UTTERANCE_MS || durationMs > MAX_UTTERANCE_MS) {
            listener.onResult("invalid_duration", "");
            return;
        }
        if (modelState != ModelState.READY || model == null) {
            listener.onResult(modelState == ModelState.LOADING ? "asr_model_loading" : modelFailureStatus, "");
            return;
        }
        // Mic requests revoke the leased playback generation and release its hardware first.
        // If native playback cleanup is still running, fail busy rather than overlap or steal its gate.
        PlaybackCaptureService.stopContinuousForMicrophone();
        if (isBusy()) {
            listener.onResult("busy", "");
            return;
        }

        Recognizer recognizer = null;
        SpeechService speechService = null;
        Session session = null;
        try {
            recognizer = new Recognizer(model, (float) SAMPLE_RATE);
            speechService = new SpeechService(recognizer, (float) SAMPLE_RATE);
            session = new Session(recognizer, speechService, listener);
            activeSession = session;
            boolean started = speechService.startListening(createRecognitionListener(session));
            if (!started) {
                finishSession(session, "recognition_error", "", true);
                return;
            }
            Session currentSession = session;
            currentSession.durationWatchdog = () -> stopAndFinalize(currentSession);
            MAIN.postDelayed(currentSession.durationWatchdog, durationMs);
        } catch (IOException | RuntimeException | LinkageError exception) {
            if (session != null) {
                finishSession(session, "recognition_error", "", true);
                return;
            }
            if (speechService != null) {
                try {
                    speechService.cancel();
                } catch (RuntimeException ignored) {
                    // Continue releasing native/audio resources.
                }
                try {
                    speechService.shutdown();
                } catch (RuntimeException ignored) {
                    // The recorder may not have reached an initialized state.
                }
            }
            closeRecognizer(recognizer);
            try {
                listener.onResult("recognition_error", "");
            } catch (RuntimeException ignored) {
                // Caller failures must not affect resource cleanup.
            }
        }
    }

    private org.vosk.android.RecognitionListener createRecognitionListener(final Session session) {
        return new org.vosk.android.RecognitionListener() {
            @Override public void onPartialResult(String hypothesis) { }

            @Override public void onResult(String hypothesis) {
                if (activeSession != session || session.finished || session.stopRequested) return;
                appendTranscript(session.completedSegments, extractText(hypothesis));
                stopAndFinalize(session);
            }

            @Override public void onFinalResult(String hypothesis) {
                if (activeSession != session || session.finished) return;
                String finalSegment = extractText(hypothesis);
                String transcript = combineTranscript(session.completedSegments, finalSegment);
                finishSession(session, transcript.isEmpty() ? "no_match" : "completed", transcript, false);
            }

            @Override public void onError(Exception exception) {
                if (activeSession == session && !session.finished) {
                    finishSession(session, "recognition_error", "", true);
                }
            }

            @Override public void onTimeout() {
                if (activeSession == session && !session.finished) {
                    stopAndFinalize(session);
                }
            }
        };
    }

    private void stopAndFinalize(Session session) {
        if (activeSession != session || session.finished || session.stopRequested) {
            return;
        }
        session.stopRequested = true;
        if (session.durationWatchdog != null) {
            MAIN.removeCallbacks(session.durationWatchdog);
            session.durationWatchdog = null;
        }
        session.finalResultWatchdog = () -> {
            if (activeSession == session && !session.finished) {
                finishSession(session, "recognition_error", "", true);
            }
        };
        MAIN.postDelayed(session.finalResultWatchdog, FINAL_RESULT_TIMEOUT_MS);
        try {
            session.speechService.stop();
        } catch (RuntimeException exception) {
            finishSession(session, "recognition_error", "", true);
        }
    }

    void cancel() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            MAIN.post(this::cancel);
            return;
        }
        Session session = activeSession;
        if (session != null) {
            finishSession(session, "cancelled", "", true);
        }
    }

    private synchronized void finishSession(Session session, String status, String transcript, boolean cancelService) {
        if (session.finished) {
            return;
        }
        session.finished = true;
        if (session.durationWatchdog != null) {
            MAIN.removeCallbacks(session.durationWatchdog);
        }
        if (session.finalResultWatchdog != null) {
            MAIN.removeCallbacks(session.finalResultWatchdog);
        }
        // Keep the shared mic/PCM gate reserved until the recognizer thread,
        // AudioRecord and native recognizer have all completed cleanup.
        try {
            if (cancelService) session.speechService.cancel();
            else session.speechService.stop();
        } catch (RuntimeException ignored) {
            // Release below even if AudioRecord cancellation reports a runtime failure.
        }
        try {
            session.speechService.shutdown();
        } catch (RuntimeException ignored) {
            // The AudioRecord may already have been released by the platform.
        }
        closeRecognizer(session.recognizer);
        if (activeSession == session) {
            activeSession = null;
        }
        try {
            session.listener.onResult(status, transcript);
        } catch (RuntimeException ignored) {
            // Do not let a binder/UI callback failure retain the audio session.
        }
    }

    private static void appendTranscript(StringBuilder target, String text) {
        String normalized = text == null ? "" : text.trim().replaceAll("\\s+", " ");
        if (normalized.isEmpty() || target.length() >= MAX_TRANSCRIPT_CHARS) {
            return;
        }
        if (target.length() > 0) {
            target.append(' ');
        }
        int remaining = MAX_TRANSCRIPT_CHARS - target.length();
        target.append(normalized, 0, Math.min(normalized.length(), remaining));
    }

    private static String combineTranscript(StringBuilder completedSegments, String finalSegment) {
        String completed = completedSegments.toString().trim();
        String finalText = finalSegment == null ? "" : finalSegment.trim().replaceAll("\\s+", " ");
        if (finalText.isEmpty()) {
            return completed;
        }
        if (completed.endsWith(finalText)) {
            return completed;
        }
        StringBuilder combined = new StringBuilder(completed);
        appendTranscript(combined, finalText);
        return combined.toString().trim();
    }

    private static String extractText(String hypothesis) {
        if (hypothesis == null || hypothesis.isEmpty()) {
            return "";
        }
        try {
            return new JSONObject(hypothesis).optString("text", "").trim();
        } catch (JSONException exception) {
            return "";
        }
    }

    private File prepareModelDirectory(long deadline) throws IOException {
        File filesDirectory = appContext.getFilesDir();
        if (filesDirectory == null) {
            throw new IOException("private files directory unavailable");
        }
        File target = new File(filesDirectory, MODEL_DIRECTORY);
        if (isReadyModelDirectory(target)) {
            return target;
        }

        File staging = new File(filesDirectory, MODEL_DIRECTORY + ".installing");
        if (staging.exists() && !deleteRecursively(staging)) {
            throw new IOException("cannot clear previous model extraction");
        }
        if (target.exists() && !deleteRecursively(target)) {
            throw new IOException("cannot remove incomplete model");
        }
        if (!staging.mkdirs() && !staging.isDirectory()) {
            throw new IOException("cannot create private model directory");
        }

        boolean installed = false;
        try (InputStream input = appContext.getAssets().open(ASSET_ARCHIVE)) {
            extractZip(input, staging, deadline);
            File nestedModel = new File(staging, MODEL_DIRECTORY);
            File source = containsModelFiles(nestedModel) ? nestedModel : staging;
            if (!containsModelFiles(source)) {
                throw new IOException("model files missing from bundled archive");
            }
            if (SystemClock.elapsedRealtime() >= deadline) {
                throw new ModelLoadTimeoutException();
            }
            if (!source.renameTo(target)) {
                throw new IOException("cannot install private model directory");
            }
            if (source != staging && staging.exists() && !deleteRecursively(staging)) {
                throw new IOException("cannot remove temporary extraction directory");
            }
            writeReadyMarker(target);
            installed = true;
            return target;
        } finally {
            if (!installed && staging.exists()) {
                deleteRecursively(staging);
            }
        }
    }

    private static boolean isReadyModelDirectory(File directory) {
        if (!containsModelFiles(directory)) {
            return false;
        }
        File marker = new File(directory, READY_MARKER);
        if (!marker.isFile()) {
            return false;
        }
        try (InputStream input = new java.io.FileInputStream(marker)) {
            byte[] expected = READY_MARKER_CONTENT.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            byte[] actual = new byte[expected.length];
            int offset = 0;
            while (offset < actual.length) {
                int read = input.read(actual, offset, actual.length - offset);
                if (read < 0) return false;
                offset += read;
            }
            for (int i = 0; i < expected.length; i++) {
                if (actual[i] != expected[i]) return false;
            }
            return input.read() == -1;
        } catch (IOException exception) {
            return false;
        }
    }

    private static boolean containsModelFiles(File directory) {
        File acousticModel = new File(directory, "am/final.mdl");
        File modelConfig = new File(directory, "conf/model.conf");
        return acousticModel.isFile() && acousticModel.length() > 0
                && modelConfig.isFile() && modelConfig.length() > 0;
    }

    private static void writeReadyMarker(File directory) throws IOException {
        File marker = new File(directory, READY_MARKER);
        try (FileOutputStream output = new FileOutputStream(marker, false)) {
            output.write(READY_MARKER_CONTENT.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            output.getFD().sync();
        }
    }

    private static void extractZip(InputStream input, File destination, long deadline) throws IOException {
        String canonicalRoot = destination.getCanonicalPath() + File.separator;
        Set<String> extractedPaths = new HashSet<>();
        byte[] buffer = new byte[32768];
        long totalBytes = 0;
        int entryCount = 0;
        try (ZipInputStream zip = new ZipInputStream(new BufferedInputStream(input))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (SystemClock.elapsedRealtime() >= deadline) {
                    throw new ModelLoadTimeoutException();
                }
                if (++entryCount > MAX_ZIP_ENTRIES) {
                    throw new IOException("too many model archive entries");
                }
                String entryName = entry.getName();
                if (entryName == null || entryName.isEmpty() || entryName.length() > MAX_ENTRY_NAME_LENGTH
                        || entryName.startsWith("/") || entryName.indexOf('\\') >= 0) {
                    throw new IOException("invalid model archive path");
                }
                String normalizedName = entryName.endsWith("/")
                        ? entryName.substring(0, entryName.length() - 1) : entryName;
                if (normalizedName.isEmpty()) {
                    throw new IOException("invalid model archive path");
                }
                for (String segment : normalizedName.split("/", -1)) {
                    if (segment.isEmpty() || ".".equals(segment) || "..".equals(segment) || segment.indexOf(':') >= 0) {
                        throw new IOException("unsafe model archive path");
                    }
                }

                File output = new File(destination, normalizedName).getCanonicalFile();
                String canonicalOutput = output.getCanonicalPath();
                if (!canonicalOutput.startsWith(canonicalRoot)) {
                    throw new IOException("model archive path escapes private directory");
                }
                if (!extractedPaths.add(canonicalOutput)) {
                    throw new IOException("duplicate model archive path");
                }

                if (entry.isDirectory()) {
                    if (!output.mkdirs() && !output.isDirectory()) {
                        throw new IOException("cannot create model directory");
                    }
                } else {
                    File parent = output.getParentFile();
                    if (parent == null || (!parent.mkdirs() && !parent.isDirectory())) {
                        throw new IOException("cannot create model parent directory");
                    }
                    try (BufferedOutputStream fileOutput = new BufferedOutputStream(new FileOutputStream(output))) {
                        int read;
                        while ((read = zip.read(buffer)) != -1) {
                            totalBytes += read;
                            if (totalBytes > MAX_UNPACKED_BYTES) {
                                throw new IOException("model archive exceeds extraction limit");
                            }
                            if (SystemClock.elapsedRealtime() >= deadline) {
                                throw new ModelLoadTimeoutException();
                            }
                            fileOutput.write(buffer, 0, read);
                        }
                    }
                }
                zip.closeEntry();
            }
        }
    }

    private static boolean deleteRecursively(File file) {
        if (!file.exists()) {
            return true;
        }
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children == null) {
                return false;
            }
            for (File child : children) {
                if (!deleteRecursively(child)) {
                    return false;
                }
            }
        }
        return file.delete();
    }

    private static void closeModel(Model model) {
        if (model != null) {
            try {
                model.close();
            } catch (RuntimeException ignored) {
                // Ignore cleanup failures; model loading status is reported separately.
            }
        }
    }

    private static void closeRecognizer(Recognizer recognizer) {
        if (recognizer != null) {
            try {
                recognizer.close();
            } catch (RuntimeException ignored) {
                // Ignore native cleanup failures.
            }
        }
    }

    private static final class Session {
        final Recognizer recognizer;
        final SpeechService speechService;
        final ResultListener listener;
        final StringBuilder completedSegments = new StringBuilder();
        Runnable durationWatchdog;
        Runnable finalResultWatchdog;
        boolean stopRequested;
        boolean finished;

        Session(Recognizer recognizer, SpeechService speechService, ResultListener listener) {
            this.recognizer = recognizer;
            this.speechService = speechService;
            this.listener = listener;
        }
    }

    private static final class ModelLoadTimeoutException extends IOException {
        ModelLoadTimeoutException() {
            super("bundled model load deadline exceeded");
        }
    }
}
