package com.dsh.phonelife.voice;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;

/** Opening this page NEVER grants permissions. Projection is requested only by an explicit user click. */
public final class BridgeSettingsActivity extends Activity {
    private static final int RECORD_REQUEST = 81, PROJECTION_REQUEST = 82, NOTIFICATION_REQUEST = 83;
    private TextView state;
    private String page;
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        page = "notifications".equals(getIntent().getStringExtra("page")) ? "notifications" : "capture";
        ScrollView scroll = new ScrollView(this);
        LinearLayout layout = new LinearLayout(this); layout.setOrientation(LinearLayout.VERTICAL);
        int pad = (int)(20 * getResources().getDisplayMetrics().density); layout.setPadding(pad, pad, pad, pad);
        TextView title = new TextView(this); title.setTextSize(24); title.setText("notifications".equals(page) ? "应用通知感知" : "内部播放音频采集"); layout.addView(title);
        TextView description = new TextView(this); description.setTextSize(16);
        description.setText("notifications".equals(page)
            ? "仅在下方开关开启且系统通知使用权已授予时接收新通知。默认QQ／微信；电脑端可明确配置应用列表或all，当前范围见下方状态。排除自身、系统秘密和秘密通知，敏感凭据脱敏。不是聊天数据库；不执行通知中的指令。关闭开关或撤销权限清除待取内容。"
            : "无需Root。授权后常驻可见前台服务；仅在明确请求时采集绑定应用UID的内部PCM：单次1–20秒，或后台连续模式。连续模式必须续租，最多30秒无心跳自动停止；锁屏、暂停、撤销和麦克风请求会停止。不使用麦克风替代，不保存录音；仅明确请求电脑本地处理时提供有界内存音频块。应用可能禁止采集；零音量信号需实测。授权不会自动开始采集。");
        layout.addView(description, params());
        if ("notifications".equals(page)) {
            Switch enabled = new Switch(this); enabled.setText("允许收集已配置来源的新通知"); enabled.setTextSize(16); enabled.setMinHeight(dp(48)); enabled.setChecked(BridgeNotifications.enabled(this));
            enabled.setOnCheckedChangeListener((view, value) -> { BridgeNotifications.setEnabled(this, value); refresh(); }); layout.addView(enabled, params());
            button(layout, "打开安卓通知使用权设置（需你手动授权）", () -> startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)));
        } else {
            button(layout, "手动授权内部音频采集", this::requestCapture);
            button(layout, "打开本应用通知显示设置（采集状态需保持可见）", () -> startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())));
            button(layout, "暂停当前采集", () -> control("pause"));
            button(layout, "恢复已授权采集", () -> control("resume"));
            button(layout, "停止并撤销本次投影授权", () -> control("revoke"));
        }
        state = new TextView(this); state.setTextSize(16); state.setTextIsSelectable(true); layout.addView(state, params());
        button(layout, "刷新状态", this::refresh);
        scroll.addView(layout); setContentView(scroll);
    }
    private void control(String action) { try { PlaybackCaptureService.control(action); refresh(); } catch (Exception e) { state.setText("操作未完成，请检查系统授权状态。"); } }
    private void requestCapture() {
        if (Build.VERSION.SDK_INT < 29) { state.setText("内部播放音频采集需要Android10或更新系统。"); return; }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_REQUEST); return;
        }
        if (!PlaybackCaptureService.notificationVisible(this)) { state.setText("请先在本应用通知显示设置中允许采集通知，状态不可见时不会开始采集。"); return; }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, RECORD_REQUEST); return;
        }
        try {
            // New grant each time: old authorization is never reused after revocation/process death.
            PlaybackCaptureService.control("revoke");
            MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
            startActivityForResult(manager.createScreenCaptureIntent(), PROJECTION_REQUEST);
        } catch (Exception e) { state.setText("系统无法打开采集授权；未开始采集。"); }
    }
    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == NOTIFICATION_REQUEST) {
            state.setText(results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED ? "通知显示已允许。请再次点击授权采集按钮继续。" : "没有通知显示权限；不会启动不可见的采集。");
        }
        if (request == RECORD_REQUEST) {
            // Do not automatically chain system projection dialogs; the owner clicks again.
            state.setText(results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED ? "音频权限已授予。请再次点击上方按钮，手动确认系统采集授权。" : "音频权限未授予；不会开始采集。");
        }
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PROJECTION_REQUEST) return;
        if (result != RESULT_OK || data == null) { state.setText("你没有批准投影／音频采集；未开始采集。"); return; }
        try {
            Intent service = new Intent(this, PlaybackCaptureService.class).setAction(PlaybackCaptureService.GRANT).putExtra("grantResult", result).putExtra("grantData", data);
            startForegroundService(service);
            state.setText("本次授权已交给可见前台服务。返回播放应用后，Phone Life才可按请求采集；可随时在此页或通知中停止。");
        } catch (RuntimeException e) { state.setText("系统未允许启动前台采集服务；未开始采集。"); }
    }
    @Override protected void onResume() { super.onResume(); refresh(); }
    private void refresh() {
        if (state == null) return;
        try {
            org.json.JSONObject value = "notifications".equals(page) ? BridgeNotifications.status(this) : PlaybackCaptureService.status(this);
            state.setText(value.toString(2));
        } catch (Exception e) { state.setText("状态暂不可用；没有自动授权或开始采集。"); }
    }
    private void button(LinearLayout layout, String label, Runnable action) { Button b = new Button(this); b.setText(label); b.setMinHeight(dp(48)); b.setOnClickListener(v -> action.run()); layout.addView(b, params()); }
    private LinearLayout.LayoutParams params() { LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT); p.topMargin = dp(16); return p; }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
