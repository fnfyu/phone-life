package com.dsh.phonelife.voice;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;

import java.util.Locale;
import java.util.Set;
import java.util.function.Consumer;

/** One bounded system TTS request; never selects a voice requiring a network. */
final class DeviceSpeech {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static DeviceSpeech active;
    private final Consumer<String> completion;
    private TextToSpeech engine;
    private boolean finished;
    private final Runnable timeout = () -> finish("timeout");

    private DeviceSpeech(Consumer<String> completion) { this.completion = completion; }

    static void speak(Context context, String text, Consumer<String> completion) {
        MAIN.post(() -> {
            if (active != null) { completion.accept("busy"); return; }
            DeviceSpeech request = new DeviceSpeech(completion);
            active = request;
            MAIN.postDelayed(request.timeout, 120000);
            try {
                request.engine = new TextToSpeech(context.getApplicationContext(), status ->
                        MAIN.post(() -> request.initialized(status, text)));
            } catch (RuntimeException exception) {
                request.finish("tts_unavailable");
            }
        });
    }

    private void initialized(int status, String text) {
        if (finished) return;
        if (status != TextToSpeech.SUCCESS || engine == null) { finish("tts_unavailable"); return; }
        try {
            boolean chinese = text.codePoints().anyMatch(code -> Character.UnicodeScript.of(code) == Character.UnicodeScript.HAN);
            Locale preferred = chinese ? Locale.SIMPLIFIED_CHINESE : Locale.getDefault();
            Voice selected = null;
            Set<Voice> voices = engine.getVoices();
            if (voices != null) for (Voice voice : voices) {
                if (voice.isNetworkConnectionRequired() || voice.getLocale() == null
                        || (voice.getFeatures() != null && voice.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))) continue;
                String language = voice.getLocale().getLanguage();
                if (!preferred.getLanguage().equalsIgnoreCase(language)
                        && !(chinese && "cmn".equalsIgnoreCase(language))) continue;
                if (selected == null) selected = voice;
                if (preferred.getCountry().equalsIgnoreCase(voice.getLocale().getCountry())) { selected = voice; break; }
            }
            if (selected == null || engine.setVoice(selected) != TextToSpeech.SUCCESS) { finish("offline_voice_unavailable"); return; }
            engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { }
                @Override public void onDone(String id) { MAIN.post(() -> finish("completed")); }
                @Override public void onError(String id) { MAIN.post(() -> finish("tts_error")); }
                @Override public void onError(String id, int code) { MAIN.post(() -> finish("tts_error")); }
                @Override public void onStop(String id, boolean interrupted) { MAIN.post(() -> finish("cancelled")); }
            });
            if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "phone-life-request") != TextToSpeech.SUCCESS) finish("tts_error");
        } catch (RuntimeException exception) {
            finish("tts_error");
        }
    }

    private void finish(String status) {
        if (finished) return;
        finished = true;
        MAIN.removeCallbacks(timeout);
        if (engine != null) {
            engine.stop();
            engine.shutdown();
            engine = null;
        }
        if (active == this) active = null;
        completion.accept(status);
    }
}
