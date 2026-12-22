package com.dsh.phonelife.voice;

import android.app.KeyguardManager;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.graphics.Point;
import android.graphics.Rect;
import android.speech.tts.TextToSpeech;
import android.net.Uri;
import android.os.Binder;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.os.Process;
import android.os.PowerManager;
import android.os.UserManager;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** ADB-only command surface; Android restricts callers to INJECT_EVENTS holders. */
public final class GestureContentProvider extends ContentProvider {
    @Override public boolean onCreate() { return true; }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) { return null; }
    @Override public String getType(Uri uri) { return null; }
    @Override public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override public int delete(Uri uri, String selection, String[] selectionArgs) { return 0; }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) { return 0; }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws java.io.FileNotFoundException {
        if (Binder.getCallingUid() != Process.SHELL_UID) throw new SecurityException("caller_denied");
        if (uri == null || mode == null || !("w".equals(mode) || "wt".equals(mode)))
            throw new java.io.FileNotFoundException("unsupported_mode");
        List<String> segments = uri.getPathSegments();
        if (segments == null || segments.size() != 2 || !"staged".equals(segments.get(0)))
            throw new java.io.FileNotFoundException("invalid_uri");
        long identity = Binder.clearCallingIdentity();
        try {
            return BridgeAudioPlayer.openForWrite(getContext(), segments.get(1));
        } catch (Exception e) {
            throw new java.io.FileNotFoundException(e.getMessage());
        } finally {
            Binder.restoreCallingIdentity(identity);
        }
    }

    @Override
    public Bundle call(String method, String arg, Bundle extras) {
        if (Binder.getCallingUid() != Process.SHELL_UID) return result("caller_denied");
        if (UiBridge.handles(method)) {
            long identity = Binder.clearCallingIdentity();
            try { return UiBridge.call(getContext(), method, arg); }
            finally { Binder.restoreCallingIdentity(identity); }
        }
        if (BridgeCommands.handles(method)) {
            long identity = Binder.clearCallingIdentity();
            try { return BridgeCommands.call(getContext(), method, arg); }
            finally { Binder.restoreCallingIdentity(identity); }
        }
        if ("keyguard_state".equals(method)) return keyguardState();
        if (!"dispatch".equals(method)) return deviceCall(method, arg);
        UiActionSession.Ticket ticket = new UiActionSession.Ticket(android.os.SystemClock.elapsedRealtime() + 8000);
        try {
            byte[] decoded = Base64.decode(arg == null ? "" : arg, Base64.URL_SAFE | Base64.NO_WRAP);
            JSONObject request = new JSONObject(new String(decoded, java.nio.charset.StandardCharsets.UTF_8));
            JSONArray rawPoints = request.getJSONArray("points");
            if (rawPoints.length() < 2 || rawPoints.length() > 12) return result("invalid_path");
            List<Point> points = new ArrayList<>(rawPoints.length());
            for (int i = 0; i < rawPoints.length(); i++) {
                JSONObject raw = rawPoints.getJSONObject(i);
                int x = integer(raw.get("x"));
                int y = integer(raw.get("y"));
                if (x < 0 || y < 0 || x > 20000 || y > 20000) return result("invalid_path");
                points.add(new Point(x, y));
            }
            int duration = integer(request.get("duration"));
            if (duration < 100 || duration > 3000) return result("invalid_duration");

            CountDownLatch finished = new CountDownLatch(1);
            AtomicReference<String> status = new AtomicReference<>("uncertain");
            boolean queued = PhoneLifeAccessibilityService.dispatchPath(points, duration, ticket, value -> {
                status.set(value);
                finished.countDown();
            });
            if (!queued) return result("accessibility_disabled");
            if (!finished.await(duration + 5000L, TimeUnit.MILLISECONDS)) { ticket.timeout(); return result("uncertain"); }
            return result(status.get());
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt(); ticket.timeout(); return result("uncertain");
        } catch (Exception exception) {
            ticket.timeout(); return result("invalid_request");
        }
    }

    /** Read-only, owner-user evidence. Never disables a lock or changes settings. */
    private Bundle keyguardState() {
        try {
            UserManager users = getContext().getSystemService(UserManager.class);
            KeyguardManager keyguard = getContext().getSystemService(KeyguardManager.class);
            PowerManager power = getContext().getSystemService(PowerManager.class);
            if (users == null || !users.isSystemUser() || keyguard == null || power == null) {
                return deviceResult("keyguard_unavailable", "");
            }
            JSONObject data = new JSONObject();
            data.put("status", "completed");
            data.put("ownerUser", true);
            data.put("deviceSecure", keyguard.isDeviceSecure());
            data.put("keyguardSecure", keyguard.isKeyguardSecure());
            data.put("keyguardLocked", keyguard.isKeyguardLocked());
            data.put("interactive", power.isInteractive());
            Bundle result = new Bundle();
            result.putString("result_b64", Base64.encodeToString(data.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP));
            return result;
        } catch (Exception exception) {
            return deviceResult("keyguard_unavailable", "");
        }
    }

    private Bundle deviceCall(String method, String arg) {
        UiActionSession.Ticket ticket = new UiActionSession.Ticket(android.os.SystemClock.elapsedRealtime() + 5000);
        try {
            byte[] decoded = Base64.decode(arg == null ? "" : arg, Base64.URL_SAFE | Base64.NO_WRAP);
            JSONObject request = new JSONObject(new String(decoded, java.nio.charset.StandardCharsets.UTF_8));
            CountDownLatch finished = new CountDownLatch(1);
            AtomicReference<String> status = new AtomicReference<>("uncertain");
            AtomicReference<String> transcript = new AtomicReference<>("");
            java.util.function.Consumer<String> completion = value -> { status.set(value); finished.countDown(); };
            long timeout;
            if ("speak".equals(method)) {
                String text = request.getString("text");
                if (text.trim().isEmpty() || text.length() > TextToSpeech.getMaxSpeechInputLength()) return deviceResult("invalid_text", "");
                DeviceSpeech.speak(getContext(), text, completion);
                timeout = 123000;
            } else if ("listen".equals(method)) {
                int duration = integer(request.get("duration"));
                if (duration < 1000 || duration > 20000) return deviceResult("invalid_duration", "");
                MainActivity.listen(duration, (value, text) -> {
                    transcript.set(text);
                    completion.accept(value);
                });
                timeout = 65000L + duration + 8000L;
            } else if ("set_text".equals(method)) {
                String text = request.getString("text");
                if (text.isEmpty() || text.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 16384) return deviceResult("invalid_text", "");
                JSONArray bounds = request.getJSONArray("bounds");
                if (bounds.length() != 4) return deviceResult("invalid_request", "");
                PhoneLifeAccessibilityService.inputText(text, request.getString("package"), request.getString("resourceId"),
                        new Rect(integer(bounds.get(0)), integer(bounds.get(1)), integer(bounds.get(2)), integer(bounds.get(3))), ticket, completion);
                timeout = 5000;
            } else if ("send_visible".equals(method)) {
                PhoneLifeAccessibilityService.sendVisible(request.getString("package"), ticket, completion);
                timeout = 5000;
            } else {
                return deviceResult("unsupported", "");
            }
            if (!finished.await(timeout, TimeUnit.MILLISECONDS)) { ticket.timeout(); return deviceResult("uncertain", ""); }
            return deviceResult(status.get(), transcript.get());
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt(); ticket.timeout();
            return deviceResult("uncertain", "");
        } catch (Exception exception) {
            ticket.timeout(); return deviceResult("invalid_request", "");
        }
    }

    private static Bundle deviceResult(String status, String transcript) {
        JSONObject data = new JSONObject();
        try {
            data.put("status", status);
            if (!transcript.isEmpty()) data.put("transcript", transcript);
        } catch (org.json.JSONException exception) {
            throw new IllegalStateException(exception);
        }
        Bundle result = new Bundle();
        result.putString("result_b64", Base64.encodeToString(data.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP));
        return result;
    }

    private static int integer(Object value) {
        if (!(value instanceof Number)) throw new IllegalArgumentException("integer required");
        double number = ((Number) value).doubleValue();
        if (number != Math.rint(number) || number < Integer.MIN_VALUE || number > Integer.MAX_VALUE) {
            throw new IllegalArgumentException("integer required");
        }
        return (int) number;
    }

    private static Bundle result(String status) {
        Bundle bundle = new Bundle();
        bundle.putString("gesture_status", status);
        return bundle;
    }
}
