# phone-mcp 与 Android “听 / 说”能力核实（2026-10-15 历史调研归档）

> **历史调研归档提示**：本文为 2026-10-15（Round 63）早期调研快照，文中对 Controller 仅暴露 5 个方法、`android/voice-bridge` 仅支持单次 `SpeechRecognizer` 且无连续听觉的描述及对应源码行号均已过时。现行 `0.8.0` 系统（Android 桥接 `0.9.0`）已内置 Vosk 离线中文识别、连续内部音轨租约采集（`ContinuousHearingSession` / `PlaybackCaptureService`）及本机 ASR（`local_asr_worker.py`），最新说明请见 [android/voice-bridge/README.md](../../android/voice-bridge/README.md) 与 [controller/README.md](../../controller/README.md)。

**核实日期：2026-10-15。** 初始结论来自官方源码与 Android 官方文档。Round 63 已据此实现前台语音桥接与 DSH 设置/安装入口，并在隔离 SDK 上成功编译 APK；未连接、操作或安装到手机，真实识别和朗读效果仍未验证。

## 高信号结论

| 项目 | 结论（截至 2026-10-15） | 边界 |
|---|---|---|
| ai-companion-kit `phone-mcp` | 没有 Android 麦克风录音、ASR（语音识别）或 TTS（语音合成）工具。`phone_record_screen` 用 ADB `screenrecord` 录屏到 MP4，再用 FFmpeg 抽图；`video_frames` 只把已有视频抽成图片。`ncm_room_say` 是向聊天框输入并发送文字，不是发声。 | 核对的是官方仓库可变的 `main`，未固定提交；结论只覆盖 `packages/phone-mcp`，不代表其他 app/桥接仓库。[源码](https://raw.githubusercontent.com/pinganbbOvO/ai-companion-kit/main/packages/phone-mcp/src/phone-mcp.js) · [工具说明](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/phone-mcp/README.md) |
| 本仓库 Controller / Portal | 当前 Controller 暴露 `devices/status/apps/observe/execute`；观察用 `uiautomator dump` 和 `screencap`，Portal HTTP 路径只调用 `/keyboard/input`。没有音频 API、录音命令或语音结果通道。 | 由当前源码确认，不代表外部 Mobilerun Portal 的全部产品能力；本次未审计 Portal app 内部。[RPC](../../controller/android_controller.py#L332-L355) · [观察](../../controller/android_controller.py#L191-L234) · [Portal 输入](../../controller/android_controller.py#L236-L276) · [TS 包装](../../src/controller.ts#L25-L29) |
| ADB 录屏与 Android 录音 | Android 官方 `screenrecord` 记录屏幕为 MP4；AOSP 实现是显示面与视频编码路径，不是麦克风录音。Android 麦克风采集由 app 使用 `AudioRecord` / `MediaRecorder` 等 API，且需要 `RECORD_AUDIO`；ADB 连接本身不提供 app 的录音实现或结果通道。 | “ADB 不能录音”仅指当前仓库所用的 ADB screenrecord/UI 命令；可由 ADB 启动另一个已有 app，不等于 ADB 自己完成录音。[ADB screenrecord](https://developer.android.com/tools/adb#screenrecord) · [AOSP screenrecord](https://android.googlesource.com/platform/frameworks/av/+/refs/heads/main/cmds/screenrecord/screenrecord.cpp) · [AudioRecord](https://developer.android.com/reference/android/media/AudioRecord) · [MediaRecorder](https://developer.android.com/media/platform/mediarecorder) · [权限分类](https://developer.android.com/guide/topics/permissions/overview) |
| ASR | `SpeechRecognizer` 需要 `RECORD_AUDIO`。Android 文档提示默认实现**可能**把音频流送往远端，且不适合持续识别。API 31+ 有 `createOnDeviceSpeechRecognizer()`，但须先检查 `isOnDeviceRecognitionAvailable()`；设备或语言服务不可用时不能假定离线可识别。 | 这不是对某一手机、语言包、识别服务的可用性验证；严格离线也可另选随 app 提供的本地 ASR。[SpeechRecognizer](https://developer.android.com/reference/android/speech/SpeechRecognizer) |
| TTS | Android `TextToSpeech.speak()` 可让设备语音输出，不需 `RECORD_AUDIO`。要保证本地合成，应选择并检查 `Voice.isNetworkConnectionRequired() == false` 的已安装语音；否则引擎/语音可能依赖网络或先下载。发声会产生真实扬声器/耳机音频，并可能与其他媒体争用音频焦点。 | 未验证本机是否安装中文离线语音、音量/耳机/蓝牙路由、勿扰或 OEM 音频行为。[TextToSpeech](https://developer.android.com/reference/android/speech/tts/TextToSpeech) · [Voice 网络要求](https://developer.android.com/reference/android/speech/tts/Voice#isNetworkConnectionRequired()) · [音频焦点](https://developer.android.com/media/optimize/audio-focus) |

## 当前实现的本地路径与边界

当前工程在 `android/voice-bridge` 已实现纯 Java 前台 sidecar：Android 12/API 31+ 只在可用时用 `createOnDeviceSpeechRecognizer()` 做一次识别，不回退联网识别；UI 显示文字，离开前台取消，音频不保存。DSH 原生设置增加 `allowVoice` 开关与固定 APK 安装按钮，安装器只接受随插件打包的 `com.dsh.phonelife.voice`。模型仍通过普通可访问 UI 读转写文字和触发 TTS；没有音频 RPC/ADB 音频流、唤醒词或后台持续监听。

“说”可由同一设备侧组件调用 `TextToSpeech` 播放 DSH 提供的文字，选择已安装的离线 voice；这条路径不要求麦克风权限。若只做一次前台听写，可不做持续录音服务；若要求应用退后台仍持续听，则 Android 14+ 需声明 `FOREGROUND_SERVICE_MICROPHONE`、`FOREGROUND_SERVICE` 与 `android:foregroundServiceType="microphone"`；`RECORD_AUDIO` 受 while-in-use 限制，通常不能从后台直接启动该服务，并会有持续通知/耗电等副作用。[麦克风前台服务类型](https://developer.android.com/develop/background-work/services/fgs/service-types#microphone) · [后台启动限制](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start)

## 明确未验证项

截至 **2026-10-15**，编译仅证明 Android 工程可构建。仍未验证真机 Android/OEM、首次麦克风授权、系统麦克风开关、设备是否提供中文 on-device ASR 模型、是否安装离线中文 TTS voice、音频路由与实际听说效果。单次真机验收保留；这不是已验证的可用结论，也不支持后台持续听。