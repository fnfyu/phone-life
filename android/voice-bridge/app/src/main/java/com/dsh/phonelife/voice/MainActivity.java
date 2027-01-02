package com.dsh.phonelife.voice;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.Voice;
import android.text.InputType;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.Locale;
import java.util.Set;
import java.util.function.BiConsumer;

public final class MainActivity extends Activity {
    private static final int RECORD_AUDIO_REQUEST = 41;
    private static volatile MainActivity resumedActivity;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private TextView statusView;
    private TextView asrStatusView;
    private TextView transcriptView;
    private EditText speechTextView;
    private TextToSpeech textToSpeech;
    private Voice offlineChineseVoice;
    private boolean textToSpeechReady;
    private OfflineMandarinAsr offlineAsr;
    private OfflineMandarinAsr.ModelStateListener modelStateListener;
    private BiConsumer<String, String> recognitionCompletion;
    private int recognitionDuration = OfflineMandarinAsr.MAX_UTTERANCE_MS;
    private boolean recognitionStarted;

    // Only the shell-scoped ContentProvider calls this. Exported Activity intents
    // carry no recording commands or transcript data.
    static void listen(int duration, BiConsumer<String, String> completion) {
        if (completion == null) return;
        MAIN.post(() -> {
            MainActivity activity = resumedActivity;
            if (activity == null) { completeCallback(completion, "foreground_required", ""); return; }
            if (duration < OfflineMandarinAsr.MIN_UTTERANCE_MS
                    || duration > OfflineMandarinAsr.MAX_UTTERANCE_MS) {
                completeCallback(completion, "invalid_duration", "");
                return;
            }
            PlaybackCaptureService.stopContinuousForMicrophone();
            if (activity.recognitionCompletion != null || activity.offlineAsr.isBusy()) {
                completeCallback(completion, "busy", "");
                return;
            }
            if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                completeCallback(completion, "microphone_permission_required", "");
                return;
            }
            activity.requestRecognition(duration, completion);
        });
    }

    @Override protected void onResume() {
        super.onResume();
        resumedActivity = this;
    }

    @Override protected void onPause() {
        if (resumedActivity == this) resumedActivity = null;
        if (recognitionCompletion != null || (offlineAsr != null && offlineAsr.isBusy())) {
            if (offlineAsr != null) offlineAsr.cancel();
            finishRecognition("cancelled", "");
            setStatus("应用离开前台，单次识别已取消；录音未保存。");
        }
        super.onPause();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(createContentView());
        offlineAsr = OfflineMandarinAsr.get(getApplicationContext());
        modelStateListener = this::onModelStateChanged;
        onModelStateChanged(offlineAsr.getModelState());
        initializeTextToSpeech();
    }

    private ScrollView createContentView() {
        ScrollView scrollView = new ScrollView(this);
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(20), dp(24), dp(20), dp(24));

        TextView title = new TextView(this);
        title.setText("Phone Life 语音桥");
        title.setTextSize(24);
        page.addView(title, matchWrap());

        TextView description = new TextView(this);
        description.setText("使用随应用内置的 Vosk 中文模型进行前台单次离线语音识别与离线中文朗读。Phone Life 可通过已授权 ADB 获取识别文字；音频仅在识别期间处理，不保存录音，也不联网。离开前台即停止。可选辅助功能服务执行连续手势，并读取当前焦点输入框以输入中文，不保存窗口内容。");
        description.setTextSize(16);
        page.addView(description, spaced());

        Button gestureSettingsButton = new Button(this);
        gestureSettingsButton.setText("开启手势与焦点文字输入（Android 辅助功能设置）");
        gestureSettingsButton.setOnClickListener(view -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        page.addView(gestureSettingsButton, spaced());

        Button notificationSettings = new Button(this);
        notificationSettings.setText("QQ／微信通知感知（默认关闭，需手动授权）");
        notificationSettings.setOnClickListener(view -> startActivity(new Intent(this, BridgeSettingsActivity.class).putExtra("page", "notifications")));
        page.addView(notificationSettings, spaced());
        Button captureSettings = new Button(this);
        captureSettings.setText("内部音频采集授权与停止（不使用麦克风回录）");
        captureSettings.setOnClickListener(view -> startActivity(new Intent(this, BridgeSettingsActivity.class).putExtra("page", "capture")));
        page.addView(captureSettings, spaced());

        asrStatusView = new TextView(this);
        asrStatusView.setText("离线中文识别模型：正在检查……");
        asrStatusView.setTextSize(15);
        asrStatusView.setTextIsSelectable(true);
        page.addView(asrStatusView, spaced());

        Button listenButton = new Button(this);
        listenButton.setText("开始一次离线中文识别");
        listenButton.setOnClickListener(view -> startRecognitionFromUi());
        page.addView(listenButton, spaced());

        transcriptView = new TextView(this);
        transcriptView.setText("识别结果会显示在这里。");
        transcriptView.setTextSize(18);
        transcriptView.setTextIsSelectable(true);
        transcriptView.setSaveEnabled(false);
        transcriptView.setMinHeight(dp(72));
        page.addView(transcriptView, spaced());

        speechTextView = new EditText(this);
        speechTextView.setHint("输入要朗读的文字，也可使用上面的识别结果");
        speechTextView.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        speechTextView.setMinLines(2);
        speechTextView.setMaxLines(5);
        speechTextView.setSaveEnabled(false);
        page.addView(speechTextView, spaced());

        Button speakButton = new Button(this);
        speakButton.setText("用已安装的离线中文语音朗读");
        speakButton.setOnClickListener(view -> speakOfflineChinese());
        page.addView(speakButton, spaced());

        statusView = new TextView(this);
        statusView.setText("正在检查已安装的离线中文朗读语音……首次开始识别时才请求麦克风权限。");
        statusView.setTextSize(15);
        statusView.setTextIsSelectable(true);
        page.addView(statusView, spaced());

        scrollView.addView(page, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));
        return scrollView;
    }

    private void initializeTextToSpeech() {
        textToSpeech = new TextToSpeech(getApplicationContext(), result -> runOnUiThread(() -> {
            if (result != TextToSpeech.SUCCESS) {
                setStatus("系统文字转语音引擎不可用；没有尝试联网语音。");
                return;
            }

            textToSpeechReady = true;
            offlineChineseVoice = findOfflineChineseVoice();
            if (offlineChineseVoice == null) {
                setStatus("未找到已安装的离线中文语音，因此不会朗读。可在系统语音设置中安装离线中文语音后重试。");
                return;
            }

            int voiceResult = textToSpeech.setVoice(offlineChineseVoice);
            if (voiceResult != TextToSpeech.SUCCESS) {
                offlineChineseVoice = null;
                setStatus("离线中文语音无法启用，因此不会朗读。");
                return;
            }
            setStatus("已选择离线中文语音：" + offlineChineseVoice.getName());
        }));
    }

    private Voice findOfflineChineseVoice() {
        if (textToSpeech == null) {
            return null;
        }
        Set<Voice> voices = textToSpeech.getVoices();
        if (voices == null) {
            return null;
        }

        Voice fallback = null;
        for (Voice voice : voices) {
            Locale locale = voice.getLocale();
            if (locale == null || voice.isNetworkConnectionRequired()) {
                continue;
            }
            String language = locale.getLanguage();
            if (!"zh".equalsIgnoreCase(language) && !"cmn".equalsIgnoreCase(language)) {
                continue;
            }
            if ("CN".equalsIgnoreCase(locale.getCountry())) {
                return voice;
            }
            if (fallback == null) {
                fallback = voice;
            }
        }
        return fallback;
    }

    private void speakOfflineChinese() {
        if (!textToSpeechReady) {
            setStatus("系统语音引擎仍在初始化，请稍后再试。");
            return;
        }
        if (offlineChineseVoice == null) {
            setStatus("没有已安装的离线中文语音；未朗读，也不会回退到联网语音。");
            return;
        }

        String text = speechTextView.getText().toString().trim();
        if (text.isEmpty()) {
            setStatus("请先输入要朗读的文字，或使用识别结果填入文字框。");
            return;
        }

        if (textToSpeech.setVoice(offlineChineseVoice) != TextToSpeech.SUCCESS) {
            setStatus("离线中文语音不可用；未朗读。");
            return;
        }
        int result = textToSpeech.speak(text, TextToSpeech.QUEUE_FLUSH, null, "phone-life-offline-chinese");
        setStatus(result == TextToSpeech.SUCCESS
                ? "正在使用已安装的离线中文语音朗读。"
                : "离线中文朗读启动失败；未回退到联网语音。");
    }

    private void startRecognitionFromUi() {
        PlaybackCaptureService.stopContinuousForMicrophone();
        if (recognitionCompletion != null || (offlineAsr != null && offlineAsr.isBusy())) {
            setStatus("一次识别正在进行中。");
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, RECORD_AUDIO_REQUEST);
            return;
        }
        requestRecognition(OfflineMandarinAsr.MAX_UTTERANCE_MS, (status, transcript) -> { });
    }

    private void requestRecognition(int duration, BiConsumer<String, String> completion) {
        if (completion == null) return;
        if (duration < OfflineMandarinAsr.MIN_UTTERANCE_MS || duration > OfflineMandarinAsr.MAX_UTTERANCE_MS) {
            completeCallback(completion, "invalid_duration", "");
            return;
        }
        if (resumedActivity != this) {
            completeCallback(completion, "foreground_required", "");
            return;
        }
        PlaybackCaptureService.stopContinuousForMicrophone();
        if (recognitionCompletion != null || offlineAsr.isBusy()) {
            completeCallback(completion, "busy", "");
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            completeCallback(completion, "microphone_permission_required", "");
            return;
        }

        recognitionDuration = duration;
        recognitionCompletion = completion;
        recognitionStarted = false;
        startPendingRecognition();
    }

    private void onModelStateChanged(OfflineMandarinAsr.ModelState state) {
        if (asrStatusView != null) {
            switch (state) {
                case LOADING:
                    asrStatusView.setText("离线中文识别模型：正在首次解压并加载（最多约 55 秒，仅在设备本地处理）……");
                    break;
                case READY:
                    asrStatusView.setText("离线中文识别模型：已就绪（Vosk 中文小模型；不使用网络）。");
                    break;
                case ERROR:
                    asrStatusView.setText("离线中文识别模型：加载失败。请确认安装包内含模型 ZIP，并重新启动应用后重试。");
                    break;
                default:
                    asrStatusView.setText("离线中文识别模型：按需加载（仅使用手机端离线语音识别时载入，平时不占内存）。");
                    break;
            }
        }
        if (recognitionCompletion != null && !recognitionStarted) {
            startPendingRecognition();
        }
    }

    private void startPendingRecognition() {
        if (recognitionCompletion == null || recognitionStarted) return;
        if (resumedActivity != this) {
            finishRecognition("foreground_required", "");
            return;
        }
        OfflineMandarinAsr.ModelState state = offlineAsr.getModelState();
        if (state == OfflineMandarinAsr.ModelState.NOT_STARTED) {
            offlineAsr.initialize(modelStateListener);
            setStatus("正在按需加载离线中文识别模型；不会连接网络。");
            return;
        }
        if (state == OfflineMandarinAsr.ModelState.LOADING) {
            setStatus("正在等待离线中文识别模型就绪；不会连接网络。");
            return;
        }
        if (state == OfflineMandarinAsr.ModelState.ERROR) {
            String failure = offlineAsr.getModelFailureStatus();
            setStatus("离线中文识别模型无法加载；未开始录音，也不会连接网络。");
            finishRecognition(failure, "");
            return;
        }

        recognitionStarted = true;
        setStatus("请说一次中文；正在使用设备内 Vosk 模型离线识别，录音不会保存。");
        offlineAsr.startListening(recognitionDuration, this::onRecognitionResult);
    }

    private void onRecognitionResult(String status, String transcript) {
        if (recognitionCompletion == null) return;
        if ("completed".equals(status) && transcript != null && !transcript.isEmpty()) {
            transcriptView.setText(transcript);
            speechTextView.setText(transcript);
            setStatus("已显示 Vosk 离线识别结果；录音未保存。");
        } else if ("no_match".equals(status)) {
            setStatus("本次离线识别没有返回文字；未连接网络。");
        } else if ("cancelled".equals(status)) {
            setStatus("单次离线识别已取消；录音未保存。");
        } else {
            setStatus("离线识别未能完成；未连接网络。请检查麦克风权限并重试。");
        }
        finishRecognition(status, transcript == null ? "" : transcript);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != RECORD_AUDIO_REQUEST) {
            return;
        }
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            requestRecognition(OfflineMandarinAsr.MAX_UTTERANCE_MS, (status, transcript) -> { });
        } else {
            setStatus("未授予麦克风权限；没有开始录音。");
        }
    }

    private void finishRecognition(String status, String transcript) {
        BiConsumer<String, String> completion = recognitionCompletion;
        recognitionCompletion = null;
        recognitionStarted = false;
        recognitionDuration = OfflineMandarinAsr.MAX_UTTERANCE_MS;
        if (completion != null) completeCallback(completion, status, transcript);
    }

    private static void completeCallback(BiConsumer<String, String> completion, String status, String transcript) {
        try {
            completion.accept(status, transcript);
        } catch (RuntimeException ignored) {
            // Caller failures must not crash the foreground activity or ASR callback thread.
        }
    }

    @Override
    protected void onDestroy() {
        if (recognitionCompletion != null) {
            if (offlineAsr != null) offlineAsr.cancel();
            finishRecognition("cancelled", "");
        }
        if (offlineAsr != null && modelStateListener != null) {
            offlineAsr.clearStateListener(modelStateListener);
        }
        if (textToSpeech != null) {
            textToSpeech.stop();
            textToSpeech.shutdown();
            textToSpeech = null;
        }
        super.onDestroy();
    }

    private void setStatus(String text) {
        if (statusView != null) {
            statusView.setText(text);
        }
    }

    private LinearLayout.LayoutParams matchWrap() {
        return new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private LinearLayout.LayoutParams spaced() {
        LinearLayout.LayoutParams params = matchWrap();
        params.topMargin = dp(12);
        return params;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
