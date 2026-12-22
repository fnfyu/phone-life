package com.dsh.phonelife.voice;

import android.app.KeyguardManager;
import android.content.Context;
import android.inputmethodservice.InputMethodService;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.ExtractedText;
import android.view.inputmethod.ExtractedTextRequest;
import android.view.inputmethod.InputConnection;

import org.json.JSONObject;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * The optional native editor transport. It is deliberately a blank IME: it does
 * not render a keyboard, record keys, retain text, or send messages. The shell
 * bridge can only ask for a bounded proof of the currently focused ordinary
 * QQ/WeChat editor and commit one explicitly supplied draft after that proof.
 */
public final class PhoneLifeInputMethodService extends InputMethodService {
    public static final String SOURCE = VerifiedInputSession.SOURCE;
    private static final long TICKET_MS = 2200L;
    private static final long WAIT_MS = 2700L;
    private static volatile PhoneLifeInputMethodService activeService;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final VerifiedInputSession session = new VerifiedInputSession(new InputPort(), System::currentTimeMillis);
    private EditorInfo currentEditor;
    private InputConnection currentConnection;
    private boolean inputStarted;

    @Override
    public void onCreate() {
        super.onCreate();
        activeService = this;
    }

    @Override
    public void onStartInput(EditorInfo attribute, boolean restarting) {
        super.onStartInput(attribute, restarting);
        currentEditor = attribute;
        currentConnection = getCurrentInputConnection();
        inputStarted = true;
        session.invalidate();
    }

    @Override
    public void onStartInputView(EditorInfo attribute, boolean restarting) {
        super.onStartInputView(attribute, restarting);
        currentEditor = attribute;
        currentConnection = getCurrentInputConnection();
        inputStarted = true;
        session.invalidate();
    }

    @Override
    public void onFinishInput() {
        session.invalidate();
        inputStarted = false;
        currentConnection = null;
        currentEditor = null;
        super.onFinishInput();
    }

    @Override
    public void onUnbindInput() {
        session.invalidate();
        inputStarted = false;
        currentConnection = null;
        currentEditor = null;
        super.onUnbindInput();
    }

    @Override
    public void onDestroy() {
        session.invalidate();
        inputStarted = false;
        currentConnection = null;
        currentEditor = null;
        if (activeService == this) activeService = null;
        super.onDestroy();
    }

    /** No keyboard UI: selecting this IME is an explicit advanced setup action. */
    @Override
    public View onCreateInputView() {
        View view = new View(this);
        view.setFocusable(false);
        view.setClickable(false);
        return view;
    }

    static JSONObject probe(String packageName) {
        PhoneLifeInputMethodService service = activeService;
        if (service == null) return failure("ime-not-selected");
        VerifiedInputSession.Ticket ticket = new VerifiedInputSession.Ticket(System.currentTimeMillis() + TICKET_MS);
        return service.onMain(() -> reply(service.session.probe(packageName, ticket)), failure("ime-probe-unavailable"), ticket);
    }

    static JSONObject compose(String packageName, String snapshotId, String requestId, String text) {
        PhoneLifeInputMethodService service = activeService;
        if (service == null) return failure("ime-not-selected");
        VerifiedInputSession.Ticket ticket = new VerifiedInputSession.Ticket(System.currentTimeMillis() + TICKET_MS);
        JSONObject timeout = failure("input-outcome-unverified");
        try {
            timeout.put("execution", execution("outcome-unverified", false, false, false, false, true));
        } catch (Exception ignored) {
            return failure("invalid-result");
        }
        return service.onMain(() -> {
            UiActionSession.MutationGate mutations = PhoneLifeAccessibilityService.mutationGate();
            if (!mutations.acquire(ticket)) return failure("input-busy");
            try { return reply(service.session.compose(packageName, snapshotId, requestId, text, ticket)); }
            finally { mutations.release(ticket); }
        }, timeout, ticket);
    }

    private JSONObject onMain(Work work, JSONObject timeout, VerifiedInputSession.Ticket ticket) {
        if (Looper.myLooper() == Looper.getMainLooper()) return safeRun(work, timeout);
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<JSONObject> result = new AtomicReference<>(timeout);
        boolean posted = mainHandler.post(() -> {
            try {
                result.set(safeRun(work, timeout));
            } finally {
                done.countDown();
            }
        });
        if (!posted) { ticket.timeout(); return timeout; }
        try {
            if (!done.await(WAIT_MS, TimeUnit.MILLISECONDS)) { ticket.timeout(); return timeout; }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            ticket.timeout();
            return timeout;
        }
        return result.get();
    }

    private static JSONObject safeRun(Work work, JSONObject timeout) {
        try {
            return work.run();
        } catch (RuntimeException failure) {
            return timeout;
        }
    }

    private interface Work { JSONObject run(); }

    private static JSONObject reply(VerifiedInputSession.Reply value) {
        try {
            JSONObject output = new JSONObject()
                    .put("status", value.status)
                    .put("source", value.source)
                    .put("complete", value.complete)
                    .put("selectionStart", value.selectionStart)
                    .put("selectionEnd", value.selectionEnd)
                    .put("execution", execution(value.phase, value.inputAcknowledged,
                            value.postObservationAvailable, value.verified, false, value.textAttempted));
            if (!TextUtils.isEmpty(value.snapshotId)) output.put("snapshotId", value.snapshotId);
            if (!TextUtils.isEmpty(value.sessionId)) output.put("sessionId", value.sessionId);
            if (!TextUtils.isEmpty(value.packageName)) output.put("package", value.packageName);
            if (value.draft != null) output.put("draft", value.draft);
            return output;
        } catch (Exception failure) {
            return failure("invalid-result");
        }
    }

    private static JSONObject execution(String phase, boolean acknowledged, boolean observed,
                                        boolean verified, boolean focusAttempted, boolean textAttempted) {
        try {
            return new JSONObject()
                    .put("phase", phase)
                    .put("inputAcknowledged", acknowledged)
                    .put("postObservationAvailable", observed)
                    .put("verified", verified)
                    .put("focusAttempted", focusAttempted)
                    .put("textAttempted", textAttempted);
        } catch (Exception failure) {
            throw new IllegalStateException(failure);
        }
    }

    private static JSONObject failure(String status) {
        try {
            return new JSONObject().put("status", status).put("source", SOURCE);
        } catch (Exception failure) {
            throw new IllegalStateException(failure);
        }
    }

    private final class InputPort implements VerifiedInputSession.Port {
        @Override
        public VerifiedInputSession.State state() {
            InputConnection connection = currentConnection;
            EditorInfo editor = currentEditor;
            String packageName = editor == null || editor.packageName == null ? "" : editor.packageName;
            String hints = editor == null ? "" : String.valueOf(editor.hintText) + " " + String.valueOf(editor.label) + " " + String.valueOf(editor.privateImeOptions);
            int inputType = editor == null ? 0 : editor.inputType;
            return new VerifiedInputSession.State(inputStarted, connection != null, inputStarted,
                    isUnlocked(), packageName, inputType, hints, connection);
        }

        @Override
        public VerifiedInputSession.Extract extract() {
            InputConnection connection = currentConnection;
            if (connection == null) return null;
            ExtractedTextRequest request = new ExtractedTextRequest();
            request.token = 1;
            ExtractedText extracted = connection.getExtractedText(request, 0);
            if (extracted == null || extracted.text == null) return null;
            String text = extracted.text.toString();
            return new VerifiedInputSession.Extract(text, extracted.startOffset,
                    extracted.partialStartOffset, extracted.partialEndOffset,
                    extracted.selectionStart, extracted.selectionEnd);
        }

        @Override
        public String before(int max) {
            InputConnection connection = currentConnection;
            if (connection == null) return null;
            CharSequence value = connection.getTextBeforeCursor(max, 0);
            return value == null ? "" : value.toString();
        }

        @Override
        public String after(int max) {
            InputConnection connection = currentConnection;
            if (connection == null) return null;
            CharSequence value = connection.getTextAfterCursor(max, 0);
            return value == null ? "" : value.toString();
        }

        @Override
        public String selectedText() {
            InputConnection connection = currentConnection;
            if (connection == null) return null;
            CharSequence value = connection.getSelectedText(0);
            return value == null ? "" : value.toString();
        }

        @Override
        public boolean commit(String text) {
            InputConnection connection = currentConnection;
            return connection != null && connection.commitText(text, 1);
        }

        private boolean isUnlocked() {
            KeyguardManager keyguard = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            return keyguard == null || (!keyguard.isKeyguardLocked() && !keyguard.isDeviceLocked());
        }
    }
}
