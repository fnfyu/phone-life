package com.dsh.phonelife.voice;

import android.content.Context;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.SystemClock;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;

/**
 * Local abstract Unix domain socket for low-latency UI RPC and accessibility event push.
 * Bound only to a random abstract socket name with a 256-bit per-session token disclosed
 * exclusively through GestureContentProvider (SHELL_UID). Never opens TCP/network ports.
 */
final class UiLocalSocketServer {
    private static final int MAX_REQUEST_CHARS = 32 * 1024;
    private static final long EVENT_COALESCE_MS = 35L;
    private static final Object LOCK = new Object();
    private static volatile UiLocalSocketServer active;

    private final Context appContext;
    private final String socketName;
    private final String token;
    private volatile LocalServerSocket serverSocket;
    private volatile Thread acceptThread;
    private volatile boolean closed;
    private final Object writerLock = new Object();
    private volatile BufferedWriter clientWriter;
    private volatile LocalSocket clientSocket;
    private long lastEventSentAt;

    private UiLocalSocketServer(Context context) throws IOException {
        this.appContext = context.getApplicationContext();
        SecureRandom rng = new SecureRandom();
        this.socketName = "phonelife-ui-" + randomHex(rng, 12);
        this.token = randomHex(rng, 32);
        this.serverSocket = new LocalServerSocket(this.socketName);
        this.acceptThread = new Thread(this::acceptLoop, "phonelife-ui-socket");
        this.acceptThread.setDaemon(true);
        this.acceptThread.start();
    }

    private static String randomHex(SecureRandom rng, int bytes) {
        byte[] buf = new byte[bytes];
        rng.nextBytes(buf);
        StringBuilder sb = new StringBuilder(bytes * 2);
        for (byte b : buf) {
            sb.append(Character.forDigit((b >> 4) & 0xF, 16));
            sb.append(Character.forDigit(b & 0xF, 16));
        }
        return sb.toString();
    }

    static JSONObject ensureStarted(Context context) throws IOException, JSONException {
        synchronized (LOCK) {
            if (active == null || active.closed || active.serverSocket == null) {
                active = new UiLocalSocketServer(context);
            }
            return UiBridge.status("completed")
                .put("socketName", active.socketName)
                .put("token", active.token)
                .put("protocol", 1);
        }
    }

    static void publishUiEvent(
        String pkg,
        int windowId,
        int eventType,
        boolean topology,
        long eventSequence,
        long generation
    ) {
        UiLocalSocketServer instance = active;
        if (instance == null || instance.closed) return;
        long now = SystemClock.elapsedRealtime();
        if (!topology && now - instance.lastEventSentAt < EVENT_COALESCE_MS) return;
        instance.lastEventSentAt = now;
        try {
            JSONObject evt = new JSONObject()
                .put("event", "ui-change")
                .put("package", pkg == null ? "" : pkg)
                .put("windowId", windowId)
                .put("eventType", eventType)
                .put("topology", topology)
                .put("eventSequence", eventSequence)
                .put("generation", generation)
                .put("elapsedMs", now);
            instance.writeLine(evt.toString());
        } catch (JSONException ignored) {}
    }

    static void publishScreenOff() {
        UiLocalSocketServer instance = active;
        if (instance == null || instance.closed) return;
        try {
            JSONObject evt = new JSONObject()
                .put("event", "screen-off")
                .put("elapsedMs", SystemClock.elapsedRealtime());
            instance.writeLine(evt.toString());
        } catch (JSONException ignored) {}
    }

    static void shutdown() {
        UiLocalSocketServer instance;
        synchronized (LOCK) {
            instance = active;
            active = null;
        }
        if (instance != null) instance.close();
    }

    private void acceptLoop() {
        while (!closed) {
            LocalSocket socket;
            try {
                LocalServerSocket server = serverSocket;
                if (server == null) break;
                socket = server.accept();
            } catch (IOException e) {
                if (closed) break;
                continue;
            }
            handleClient(socket);
        }
    }

    private void handleClient(LocalSocket socket) {
        closeClient();
        try {
            socket.setSoTimeout(3000);
            BufferedReader reader = new BufferedReader(
                new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8)
            );
            BufferedWriter writer = new BufferedWriter(
                new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8)
            );
            String authLine = readBoundedLine(reader);
            if (authLine == null) {
                socket.close();
                return;
            }
            JSONObject auth = new JSONObject(authLine);
            if (!constantTimeEquals(token, auth.optString("auth", ""))) {
                writer.write("{\"ok\":false,\"error\":\"unauthorized\"}\n");
                writer.flush();
                socket.close();
                return;
            }
            socket.setSoTimeout(0);
            synchronized (writerLock) {
                this.clientSocket = socket;
                this.clientWriter = writer;
            }
            writeLine("{\"ok\":true,\"protocol\":1}");

            while (!closed) {
                String line = readBoundedLine(reader);
                if (line == null) break;
                if (line.isEmpty()) continue;
                JSONObject req;
                Object reqId = JSONObject.NULL;
                try {
                    req = new JSONObject(line);
                    reqId = req.has("id") ? req.get("id") : JSONObject.NULL;
                    String method = req.optString("method", "");
                    JSONObject params = req.optJSONObject("params");
                    if (params == null) params = new JSONObject();
                    if ("ping".equals(method)) {
                        writeLine(new JSONObject().put("id", reqId).put("ok", true)
                            .put("result", new JSONObject().put("pong", true).put("elapsedMs", SystemClock.elapsedRealtime())).toString());
                        continue;
                    }
                    if (!UiBridge.handles(method) || "ui_socket_info".equals(method)) {
                        writeLine(new JSONObject().put("id", reqId).put("ok", false).put("error", "unsupported_method").toString());
                        continue;
                    }
                    JSONObject result = UiBridge.callJson(appContext, method, params);
                    writeLine(new JSONObject().put("id", reqId).put("ok", true).put("result", result).toString());
                } catch (Exception e) {
                    try {
                        writeLine(new JSONObject().put("id", reqId).put("ok", false).put("error", "invalid_request").toString());
                    } catch (JSONException ignored) {}
                }
            }
        } catch (Exception ignored) {
        } finally {
            closeClient();
            try { socket.close(); } catch (IOException ignored) {}
        }
    }

    private static String readBoundedLine(BufferedReader reader) throws IOException {
        StringBuilder sb = new StringBuilder(256);
        while (true) {
            int ch = reader.read();
            if (ch == -1) return sb.length() == 0 ? null : sb.toString();
            if (ch == '\n') return sb.toString();
            if (ch == '\r') continue;
            if (sb.length() >= MAX_REQUEST_CHARS) throw new IOException("line_too_long");
            sb.append((char) ch);
        }
    }

    private static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null || a.length() != b.length()) return false;
        int diff = 0;
        for (int i = 0; i < a.length(); i++) diff |= a.charAt(i) ^ b.charAt(i);
        return diff == 0;
    }

    private void writeLine(String line) {
        synchronized (writerLock) {
            BufferedWriter w = clientWriter;
            if (w == null) return;
            try {
                w.write(line);
                w.write('\n');
                w.flush();
            } catch (IOException e) {
                closeClientLocked();
            }
        }
    }

    private void closeClient() {
        synchronized (writerLock) {
            closeClientLocked();
        }
    }

    private void closeClientLocked() {
        BufferedWriter w = clientWriter;
        clientWriter = null;
        LocalSocket s = clientSocket;
        clientSocket = null;
        if (w != null) try { w.close(); } catch (IOException ignored) {}
        if (s != null) try { s.close(); } catch (IOException ignored) {}
    }

    private void close() {
        closed = true;
        closeClient();
        LocalServerSocket server = serverSocket;
        serverSocket = null;
        if (server != null) try { server.close(); } catch (IOException ignored) {}
    }
}
