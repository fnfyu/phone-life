package com.dsh.phonelife.voice;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import org.json.JSONObject;
import java.io.File;
import java.io.RandomAccessFile;
import java.time.Instant;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;

/** Private synthesized WAVs, exported only in bounded shell-only chunks. NOT voice-bubble injection. */
final class PrivateTtsAudio {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final long MAX_BYTES = 8L * 1024 * 1024;
    private static volatile Request active;
    private PrivateTtsAudio() { }
    private static File directory(Context context) throws Exception {
        File dir = new File(context.getFilesDir(), "share-audio");
        if (!dir.isDirectory() && !dir.mkdir()) throw new IllegalStateException();
        if (!dir.getCanonicalFile().getParentFile().equals(context.getFilesDir().getCanonicalFile())) throw new IllegalStateException();
        return dir;
    }
    private static File file(Context context, String id) throws Exception {
        if (id == null || !id.matches("[a-f0-9]{32}\\.wav")) throw new IllegalArgumentException();
        File dir = directory(context), value = new File(dir, id);
        if (!value.getCanonicalFile().getParentFile().equals(dir.getCanonicalFile())) throw new IllegalArgumentException();
        return value;
    }
    private static void prune(File dir) {
        File[] files = dir.listFiles((folder, name) -> name.matches("[a-f0-9]{32}\\.wav"));
        if (files == null) return;
        Arrays.sort(files, Comparator.comparingLong(File::lastModified).reversed());
        // Keep at most seven completed files before creating the eighth (max64MiB).
        for (int i = 7; i < files.length; i++) files[i].delete();
    }
    static void synthesize(Context context, String text, Consumer<JSONObject> callback) {
        MAIN.post(() -> {
            if (active != null) { callback.accept(result("busy")); return; }
            if (text == null || text.trim().isEmpty() || text.length() > 1000) { callback.accept(result("invalid_text")); return; }
            try {
                File dir = directory(context); prune(dir);
                String id = UUID.randomUUID().toString().replace("-", "") + ".wav";
                Request request = new Request(file(context, id), id, text, callback);
                active = request; MAIN.postDelayed(request.timeout, 120000);
                request.engine = new TextToSpeech(context.getApplicationContext(), status -> MAIN.post(() -> request.initialize(status)));
            } catch (Exception e) { if (active != null) active.finish("tts_unavailable"); else callback.accept(result("tts_unavailable")); }
        });
    }
    static JSONObject read(Context context, String id, long offset, int count) throws Exception {
        if (offset < 0 || offset > MAX_BYTES || count < 1 || count > 32768) return result("invalid_request");
        File audio = file(context, id);
        if (!audio.isFile() || audio.length() < 44 || audio.length() > MAX_BYTES || offset > audio.length()) return result("audio_unavailable");
        if (active != null && active.id.equals(id)) return result("busy");
        try (RandomAccessFile input = new RandomAccessFile(audio, "r")) {
            long size = input.length(); input.seek(offset);
            byte[] bytes = new byte[(int)Math.min(count, size - offset)]; input.readFully(bytes);
            return result("completed").put("audioId", id).put("mime", "audio/wav").put("bytes", size).put("offset", offset)
                .put("nextOffset", offset + bytes.length).put("eof", offset + bytes.length == size)
                .put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
        }
    }
    private static JSONObject result(String status) { try { return new JSONObject().put("status", status); } catch (Exception e) { throw new IllegalStateException(e); } }
    private static final class Request {
        final File audio; final String id, text; final Consumer<JSONObject> completion;
        TextToSpeech engine; boolean finished; String voiceName;
        final Runnable timeout = () -> finish("timeout");
        Request(File audio, String id, String text, Consumer<JSONObject> callback) { this.audio = audio; this.id = id; this.text = text; completion = callback; }
        void initialize(int status) {
            if (finished) return;
            try {
                if (status != TextToSpeech.SUCCESS || engine == null) { finish("tts_unavailable"); return; }
                boolean chinese = text.codePoints().anyMatch(c -> Character.UnicodeScript.of(c) == Character.UnicodeScript.HAN);
                Locale preferred = chinese ? Locale.SIMPLIFIED_CHINESE : Locale.getDefault();
                Voice selected = null; Set<Voice> voices = engine.getVoices();
                if (voices != null) for (Voice voice : voices) {
                    if (voice.isNetworkConnectionRequired() || voice.getLocale() == null || voice.getFeatures() != null && voice.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) continue;
                    String language = voice.getLocale().getLanguage();
                    if (!preferred.getLanguage().equalsIgnoreCase(language) && !(chinese && "cmn".equalsIgnoreCase(language))) continue;
                    selected = voice; if (preferred.getCountry().equalsIgnoreCase(voice.getLocale().getCountry())) break;
                }
                if (selected == null || engine.setVoice(selected) != TextToSpeech.SUCCESS) { finish("offline_voice_unavailable"); return; }
                voiceName = selected.getName();
                engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String utterance) { }
                    @Override public void onDone(String utterance) { MAIN.post(() -> finish("completed")); }
                    @Override public void onError(String utterance) { MAIN.post(() -> finish("tts_error")); }
                    @Override public void onError(String utterance, int error) { MAIN.post(() -> finish("tts_error")); }
                    @Override public void onStop(String utterance, boolean interrupted) { MAIN.post(() -> finish("cancelled")); }
                });
                if (engine.synthesizeToFile(text, new android.os.Bundle(), audio, id) != TextToSpeech.SUCCESS) finish("tts_error");
            } catch (RuntimeException e) { finish("tts_error"); }
        }
        void finish(String status) {
            if (finished) return; finished = true; MAIN.removeCallbacks(timeout);
            if (engine != null) { engine.stop(); engine.shutdown(); engine = null; }
            JSONObject result = result(status);
            try {
                if ("completed".equals(status)) {
                    if (!audio.isFile() || audio.length() < 44 || audio.length() > MAX_BYTES) throw new IllegalStateException();
                    try (RandomAccessFile in = new RandomAccessFile(audio, "r")) {
                        byte[] header = new byte[12]; in.readFully(header);
                        if (header[0] != 'R' || header[1] != 'I' || header[2] != 'F' || header[3] != 'F' || header[8] != 'W' || header[9] != 'A' || header[10] != 'V' || header[11] != 'E') throw new IllegalStateException();
                    }
                    result.put("audioId", id).put("bytes", audio.length()).put("mime", "audio/wav").put("source", "android-offline-tts")
                        .put("voice", voiceName).put("createdAt", Instant.now().toString()).put("privateFile", true).put("voiceBubble", false);
                } else audio.delete();
            } catch (Exception e) { audio.delete(); result = result("audio_export_failed"); }
            if (active == this) active = null;
            completion.accept(result);
        }
    }
}
