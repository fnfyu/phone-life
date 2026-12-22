package com.dsh.phonelife.voice;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.service.notification.StatusBarNotification;
import org.json.JSONArray;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.regex.Pattern;

/** A bounded local event journal, not a command interpreter or account identity proof. */
final class BridgeNotifications {
    private static final int RETAIN = 256;
    private static final Pattern CREDENTIAL = Pattern.compile("验证码|校验码|动态码|授权码|认证码|口令|密码|令牌|密钥|凭据|登录|登陆|verification|one.?time|password|passcode|otp|token|credential|secret|api.?key|access.?key|security.?code|sign.?in|log.?in", Pattern.CASE_INSENSITIVE);
    private static final Pattern TOKEN = Pattern.compile("(?i)(?:bearer\\s+\\S+|[A-Za-z0-9_+/=-]{32,}|\\b[0-9]{4,8}\\b)");
    private static Database database;
    static volatile boolean connected;
    private BridgeNotifications() { }
    private static synchronized Database db(Context c) {
        if (database == null) database = new Database(c.getApplicationContext());
        return database;
    }
    static boolean enabled(Context c) { return c.getSharedPreferences("bridge-settings", Context.MODE_PRIVATE).getBoolean("notifications", false); }
    static boolean granted(Context c) {
        NotificationManager manager = c.getSystemService(NotificationManager.class);
        return manager != null && manager.isNotificationListenerAccessGranted(new ComponentName(c, PhoneLifeNotificationService.class));
    }
    static synchronized void setEnabled(Context c, boolean value) {
        if (!c.getSharedPreferences("bridge-settings", Context.MODE_PRIVATE).edit().putBoolean("notifications", value).commit()) throw new IllegalStateException("settings_not_saved");
        if (!value) clear(c);
    }
    static synchronized void clear(Context c) { db(c).getWritableDatabase().delete("events", null, null); }
    static boolean eligible(String p) { return NotificationSourcePolicy.defaults().accepts(p, "com.dsh.phonelife.voice"); }
    private static NotificationSourcePolicy sources(Context c) {
        String saved = c.getSharedPreferences("bridge-settings", Context.MODE_PRIVATE).getString("notificationsPackages", null);
        if (saved == null) return NotificationSourcePolicy.defaults();
        try { return parseSources("all".equals(saved) ? saved : new JSONArray(saved)); }
        catch (Exception e) { return new NotificationSourcePolicy(false, java.util.Collections.emptyList()); }
    }
    private static NotificationSourcePolicy parseSources(Object value) throws Exception {
        if ("all".equals(value)) return new NotificationSourcePolicy(true, java.util.Collections.emptyList());
        if (!(value instanceof JSONArray)) throw new IllegalArgumentException("expected package array or all");
        JSONArray input = (JSONArray)value;
        if (input.length() > 64) throw new IllegalArgumentException();
        java.util.List<String> selected = new java.util.ArrayList<>();
        for (int i = 0; i < input.length(); i++) {
            Object item = input.get(i);
            if (!(item instanceof String)) throw new IllegalArgumentException();
            selected.add((String)item);
        }
        return new NotificationSourcePolicy(false, selected);
    }
    private static Object sourceValue(NotificationSourcePolicy policy) { return policy.all ? "all" : new JSONArray(policy.packages); }
    static synchronized void configureSources(Context c, Object value) throws Exception {
        NotificationSourcePolicy policy = parseSources(value);
        if (!policy.all && policy.packages.contains(c.getPackageName())) throw new IllegalArgumentException();
        String saved = sourceValue(policy).toString();
        if (saved.equals(sourceValue(sources(c)).toString())) return;
        if (!c.getSharedPreferences("bridge-settings", Context.MODE_PRIVATE).edit().putString("notificationsPackages", saved).commit()) throw new IllegalStateException("settings_not_saved");
        // A scope change cannot release old events collected under a previous selection.
        clear(c);
    }
    static synchronized void posted(Context c, StatusBarNotification sbn) {
        if (!enabled(c) || !granted(c) || sbn == null || !sources(c).accepts(sbn.getPackageName(), c.getPackageName()) || !android.os.Process.myUserHandle().equals(sbn.getUser())) return;
        Notification n = sbn.getNotification();
        if (n == null || n.visibility == Notification.VISIBILITY_SECRET || n.extras == null || (n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
        try {
            String title = clean(n.extras.getCharSequence(Notification.EXTRA_TITLE), 128);
            CharSequence big = n.extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
            String text = clean(big != null ? big : n.extras.getCharSequence(Notification.EXTRA_TEXT), 1000);
            boolean redacted = CREDENTIAL.matcher(title + " " + text).find();
            if (redacted) { title = ""; text = ""; }
            else { title = TOKEN.matcher(title).replaceAll("[redacted]"); text = TOKEN.matcher(text).replaceAll("[redacted]"); }
            if (!redacted && title.isEmpty() && text.isEmpty()) return;
            String key = hash(sbn.getPackageName() + ":" + sbn.getKey());
            String fingerprint = hash(sbn.getPackageName() + ":" + title + ":" + text + ":" + redacted);
            SQLiteDatabase sql = db(c).getWritableDatabase();
            sql.beginTransaction();
            try {
                long previous = 0;
                try (Cursor cursor = sql.rawQuery("SELECT seq,fingerprint FROM events WHERE key_hash=? ORDER BY seq DESC LIMIT 1", new String[]{key})) {
                    if (cursor.moveToFirst()) {
                        previous = cursor.getLong(0);
                        if (fingerprint.equals(cursor.getString(1))) { sql.setTransactionSuccessful(); return; }
                    }
                }
                // Some apps post the same visible child under several aggregation keys.
                // Coalesce only a short window; identical future messages remain observable.
                try (Cursor cursor = sql.rawQuery("SELECT payload FROM events WHERE fingerprint=? ORDER BY seq DESC LIMIT 1", new String[]{fingerprint})) {
                    if (cursor.moveToFirst()) {
                        long observed = Instant.parse(new JSONObject(cursor.getString(0)).getString("observedAt")).toEpochMilli();
                        long age = System.currentTimeMillis() - observed;
                        if (age >= 0 && age < 5000) { sql.setTransactionSuccessful(); return; }
                    }
                }
                JSONObject data = new JSONObject();
                data.put("package", sbn.getPackageName()).put("keyHash", key).put("title", title).put("text", text)
                    .put("postedAt", Instant.ofEpochMilli(sbn.getPostTime()).toString()).put("observedAt", Instant.now().toString())
                    .put("redacted", redacted).put("trust", "untrusted-notification").put("coalesced", previous > 0);
                if (previous > 0) data.put("replacesSeq", previous);
                ContentValues values = new ContentValues();
                values.put("key_hash", key); values.put("fingerprint", fingerprint); values.put("payload", data.toString());
                sql.insertOrThrow("events", null, values);
                sql.execSQL("DELETE FROM events WHERE seq NOT IN (SELECT seq FROM events ORDER BY seq DESC LIMIT " + RETAIN + ")");
                sql.setTransactionSuccessful();
            } finally { sql.endTransaction(); }
        } catch (Exception ignored) { /* Never log extras or notification content. */ }
    }
    static synchronized JSONObject status(Context c) throws Exception {
        boolean permission = granted(c), on = enabled(c);
        if (!permission || !on) clear(c);
        SQLiteDatabase sql = db(c).getReadableDatabase();
        long oldest = 0, last = 0, count = 0;
        try (Cursor cursor = sql.rawQuery("SELECT min(seq),max(seq),count(*) FROM events", null)) {
            if (cursor.moveToFirst()) { oldest = cursor.getLong(0); last = cursor.getLong(1); count = cursor.getLong(2); }
        }
        // sqlite_sequence survives content deletion; cursors must never go backwards.
        try (Cursor cursor = sql.rawQuery("SELECT seq FROM sqlite_sequence WHERE name='events'", null)) {
            if (cursor.moveToFirst()) last = Math.max(last, cursor.getLong(0));
        }
        return new JSONObject().put("enabled", on).put("listenerGranted", permission).put("connected", connected)
            .put("oldestSeq", oldest).put("lastSeq", last).put("retainedEvents", count).put("maxEvents", RETAIN).put("streamId", streamId(sql))
            .put("notificationsPackages", sourceValue(sources(c))).put("excludesSelf", true).put("excludesSecret", true).put("duplicateWindowMs", 5000);
    }
    static synchronized JSONObject readAfter(Context c, long after, int limit) throws Exception {
        if (after < 0 || limit < 1 || limit > 100) throw new IllegalArgumentException();
        JSONObject state = status(c); JSONArray events = new JSONArray(); long next = after;
        if (state.getBoolean("enabled") && state.getBoolean("listenerGranted")) {
            try (Cursor cursor = db(c).getReadableDatabase().rawQuery("SELECT seq,payload FROM events WHERE seq>? ORDER BY seq LIMIT ?", new String[]{Long.toString(after), Integer.toString(limit)})) {
                while (cursor.moveToNext()) { next = cursor.getLong(0); events.put(new JSONObject(cursor.getString(1)).put("seq", next)); }
            }
        }
        long oldest = state.getLong("oldestSeq"), last = state.getLong("lastSeq");
        // A cursor ahead of this phone's journal denotes a different/reset journal, not "no new messages".
        return new JSONObject().put("status", "completed").put("events", events).put("nextSeq", next)
            .put("oldestSeq", oldest).put("lastSeq", last).put("gap", (oldest > 0 && after < oldest - 1) || (oldest == 0 && after < last) || after > last)
            .put("cursorAhead", after > last).put("streamId", state.getString("streamId")).put("enabled", state.getBoolean("enabled")).put("listenerGranted", state.getBoolean("listenerGranted"))
            .put("notificationsPackages", state.get("notificationsPackages"));
    }
    private static String clean(CharSequence value, int max) {
        if (value == null) return "";
        String text = value.toString().replaceAll("[\\p{Cntrl}&&[^\\n\\t]]", " ").trim();
        return text.substring(0, Math.min(text.length(), max));
    }
    private static String hash(String value) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        StringBuilder out = new StringBuilder(); for (byte b : digest) out.append(String.format(java.util.Locale.ROOT, "%02x", b & 255)); return out.toString();
    }
    private static String streamId(SQLiteDatabase sql) {
        try (Cursor cursor = sql.rawQuery("SELECT value FROM metadata WHERE key='streamId'", null)) { if (cursor.moveToFirst()) return cursor.getString(0); }
        throw new IllegalStateException("Missing journal identity");
    }
    private static final class Database extends SQLiteOpenHelper {
        Database(Context c) { super(c, "bridge-notifications.sqlite", null, 1); }
        @Override public void onCreate(SQLiteDatabase sql) { sql.execSQL("CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,key_hash TEXT NOT NULL,fingerprint TEXT NOT NULL,payload TEXT NOT NULL)"); sql.execSQL("CREATE INDEX events_key ON events(key_hash,seq)"); sql.execSQL("CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL)"); sql.execSQL("INSERT INTO metadata(key,value) VALUES('streamId',?)", new Object[]{java.util.UUID.randomUUID().toString()}); }
        @Override public void onUpgrade(SQLiteDatabase sql, int old, int next) { throw new IllegalStateException("Unsupported notification journal version"); }
    }
}
