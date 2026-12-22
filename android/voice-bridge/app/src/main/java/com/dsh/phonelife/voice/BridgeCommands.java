package com.dsh.phonelife.voice;

import android.content.Context;
import android.os.Bundle;
import android.util.Base64;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Internal seam reached only AFTER the provider's shell UID check. No notification content is executable. */
final class BridgeCommands {
    private BridgeCommands() { }
    static boolean handles(String method) {
        return "app_labels".equals(method) || "bridge_status".equals(method) || "bridge_notifications".equals(method) || "bridge_config".equals(method)
            || "capture_audio".equals(method) || "capture_control".equals(method) || "tts_export".equals(method) || "tts_read".equals(method)
            || "hearing_start".equals(method) || "hearing_renew".equals(method) || "hearing_poll".equals(method) || "hearing_stop".equals(method)
            || "ime_probe".equals(method) || "ime_compose".equals(method) || "play_audio".equals(method);
    }
    static Bundle call(Context context, String method, String arg) {
        try {
            if (arg == null || arg.length() > 32768) return failure(method, "invalid_request");
            JSONObject input = new JSONObject(new String(Base64.decode(arg, Base64.URL_SAFE | Base64.NO_WRAP), StandardCharsets.UTF_8));
            JSONObject output;
            switch (method) {
                case "app_labels": output = AppCatalog.labels(context, input); break;
                case "bridge_status":
                    output = new JSONObject().put("status", "completed").put("protocolVersion", 1)
                        .put("notifications", BridgeNotifications.status(context)).put("capture", PlaybackCaptureService.status(context))
                        .put("ttsExport", new JSONObject().put("supported", true).put("maxTextChars", 1000).put("maxBytes", 8 * 1024 * 1024).put("maxChunkBytes", 32768).put("voiceBubble", false))
                        .put("audioPlayback", new JSONObject().put("supported", true).put("voiceMessage", true).put("maxHoldMs", 58500));
                    break;
                case "bridge_config":
                    Object enabled = input.opt("notificationsEnabled");
                    if (enabled != null && !(enabled instanceof Boolean)) throw new IllegalArgumentException();
                    if (enabled == null && !input.has("notificationsPackages")) throw new IllegalArgumentException();
                    if (input.has("notificationsPackages")) BridgeNotifications.configureSources(context, input.get("notificationsPackages"));
                    if (enabled != null) BridgeNotifications.setEnabled(context, (Boolean)enabled);
                    output = new JSONObject().put("status", "completed").put("notifications", BridgeNotifications.status(context));
                    break;
                case "bridge_notifications":
                    output = BridgeNotifications.readAfter(context, whole(input.get("after"), 0, Long.MAX_VALUE), (int)whole(input.opt("limit") == null ? 50 : input.get("limit"), 1, 100));
                    break;
                case "ime_probe":
                    output = PhoneLifeInputMethodService.probe(input.optString("package", ""));
                    break;
                case "ime_compose":
                    output = PhoneLifeInputMethodService.compose(input.getString("package"), input.getString("snapshotId"), input.getString("requestId"), input.getString("text"));
                    break;
                case "capture_audio":
                    String target = input.getString("package");
                    if (!target.matches("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z0-9_]+)+") || target.equals(context.getPackageName())) throw new IllegalArgumentException();
                    output = PlaybackCaptureService.capture(context, (int)whole(input.get("duration"), 1000, 20000), target);
                    break;
                case "capture_control": output = PlaybackCaptureService.control(input.getString("action")); break;
                case "hearing_start":
                    String hearingTarget = input.getString("package");
                    if (!hearingTarget.matches("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z0-9_]+)+") || hearingTarget.equals(context.getPackageName())) throw new IllegalArgumentException();
                    output = PlaybackCaptureService.hearingStart(context, hearingTarget, (int)whole(input.has("leaseMs") ? input.get("leaseMs") : 20000, 1000, 30000), bool(input, "hostProcessing"));
                    break;
                case "hearing_renew":
                case "hearing_poll":
                case "hearing_stop":
                    String session = input.getString("sessionId");
                    if (!session.matches("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")) throw new IllegalArgumentException();
                    output = PlaybackCaptureService.hearingCommand(method.substring("hearing_".length()), session,
                        (int)whole(input.has("leaseMs") ? input.get("leaseMs") : 20000, 1000, 30000),
                        whole(input.has("after") ? input.get("after") : 0, 0, 9007199254740991L),
                        (int)whole(input.has("limit") ? input.get("limit") : 50, 1, 100), bool(input, "hostProcessing"),
                        whole(input.has("chunkAfter") ? input.get("chunkAfter") : 0, 0, 9007199254740991L),
                        (int)whole(input.has("chunkLimit") ? input.get("chunkLimit") : 8, 1, 8));
                    break;
                case "tts_read":
                    output = PrivateTtsAudio.read(context, input.getString("audioId"), whole(input.get("offset"), 0, 8 * 1024 * 1024), (int)whole(input.opt("count") == null ? 32768 : input.get("count"), 1, 32768));
                    break;
                case "tts_export":
                    String text = input.getString("text");
                    CountDownLatch ready = new CountDownLatch(1);
                    AtomicReference<JSONObject> result = new AtomicReference<>();
                    PrivateTtsAudio.synthesize(context, text, value -> { result.set(value); ready.countDown(); });
                    output = ready.await(123000, TimeUnit.MILLISECONDS) ? result.get() : new JSONObject().put("status", "uncertain");
                    break;
                case "play_audio":
                    String audioFile = input.getString("filename");
                    Integer holdX = input.has("holdX") && !input.isNull("holdX") ? (int)whole(input.get("holdX"), 0, 20000) : null;
                    Integer holdY = input.has("holdY") && !input.isNull("holdY") ? (int)whole(input.get("holdY"), 0, 20000) : null;
                    if ((holdX == null) != (holdY == null)) throw new IllegalArgumentException();
                    int offsetMs = (int)whole(input.has("offsetMs") ? input.get("offsetMs") : 0, 0, 600000);
                    int maxDurationMs = (int)whole(input.has("maxDurationMs") ? input.get("maxDurationMs") : (holdX != null ? 55000 : 115000), 1000, 115000);
                    output = BridgeAudioPlayer.play(context, audioFile, holdX, holdY, offsetMs, maxDurationMs);
                    break;
                default: output = new JSONObject().put("status", "unsupported");
            }
            return encode(output);
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); return failure(method, "uncertain"); }
        catch (Exception | LinkageError e) { return failure(method, "invalid_request"); }
    }
    private static boolean bool(JSONObject input, String key) throws Exception {
        if (!input.has(key)) return false;
        Object value = input.get(key);
        if (!(value instanceof Boolean)) throw new IllegalArgumentException();
        return (Boolean)value;
    }
    private static long whole(Object value, long minimum, long maximum) {
        if (!(value instanceof Number)) throw new IllegalArgumentException();
        double number = ((Number)value).doubleValue(); long integer = ((Number)value).longValue();
        if (!Double.isFinite(number) || number != (double)integer || integer < minimum || integer > maximum) throw new IllegalArgumentException();
        return integer;
    }
    private static Bundle failure(String method, String status) {
        try {
            JSONObject output = new JSONObject().put("status", status);
            if (method != null && method.startsWith("hearing_")) output.put("source", PlaybackCaptureService.SOURCE).put("microphoneUsed", false)
                .put("rawAudioSaved", false).put("state", "stopped").put("active", false).put("reason", status);
            return encode(output);
        } catch (Exception e) { throw new IllegalStateException(e); }
    }
    private static Bundle encode(JSONObject data) {
        Bundle bundle = new Bundle(); bundle.putString("result_b64", Base64.encodeToString(data.toString().getBytes(StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP)); return bundle;
    }
}
