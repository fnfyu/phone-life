# 统一屏幕协议

本文件是现有 JSONL / 本地 Socket / Android Provider 的接线合同；交付与验收说明见 [屏幕验收与现行合同](screen-acceptance.md)。不另开控制循环。旧 `observe` / `tap` / `text` / `send_chat` 保留；新观察字段、传输通道与语义 `target` 均为兼容性扩展。

## Android 桥接传输与方法（`uiProtocolVersion = 1`，APK `0.9.0`）

Android 侧同时提供两条受控通道（均为 `SHELL_UID` / `INJECT_EVENTS` 鉴权）：

1. **本地抽象 Unix Socket 长连接（优先）**：Python 控制器先通过 `ui_socket_info` 获取随机抽象 Socket 名与 256-bit 鉴权令牌，建立 `adb forward` JSONL 长连接（`UiLocalSocketServer`），承载 6 个 `ui_*` 请求并接收实时推送的 `ui-change` / `screen-off` 事件；连接失败时自动回退至 Provider `content call`。
2. **ContentProvider 通道（回退与扩展方法）**：`content://com.dsh.phonelife.voice.gesture`，URL-safe Base64 JSON 参数和 `result_b64` JSON 回执。旧 bridge `protocolVersion: 1` 不改。每条方法先通过 `SHELL_UID` / `INJECT_EVENTS` 检查，查询能力不初始化通知 DB、ASR 或 TTS。

`UiBridge` 支持的方法：

- `ui_capabilities {}`：PackageManager 实际安装版本/SDK/build；AccessibilityManager 实际 enabled、连接实例 connected、retrieve-content/interactive-windows/gesture/screenshot 能力；`uiProtocolVersion: 1`。
- `ui_snapshot {observationId,expectedPackage,maxNodes?}`：`status,uiProtocolVersion,observationId,snapshotId,serviceSessionId,generation,eventSequence,capturedAt,capturedElapsedMs,elapsedMs,displayId,width,height,rotation,activeWindowId,foregroundPackage,windowFingerprint,treeStatus,complete,truncated,windows,nodes,transientNotices,diagnostics`。Android rotation 使用 Surface `0..3`，主机统一为 `0/90/180/270` 度。`windows` 含 `windowId/type/layer/bounds/package/active/focused/rootStatus`；`nodes` 含不透明 `nodeRef/parentRef/windowId` 及属性，密码正文必须去掉。最多 600 节点 / 256 KB 总字节上限；只返回目标包窗口节点，其他窗口保留遮挡元数据。`transientNotices` 为 `UiAccessibility` 采集的有界瞬时 toast/announcement（经凭据/令牌正则脱敏，上限 10 条、30 秒 TTL、3 秒去重），并由 Python 侧动作间时间线闪现横幅扫描补齐后经 `computeScreenDelta` 呈现。
- `ui_click {requestId,observationId,snapshotId,serviceSessionId,generation,nodeRef,expectedPackage,windowId,displayId,width,height,rotation,maxAgeMs,deadlineElapsedMs?}`：一条明确节点、一次 `ACTION_CLICK`，不寻祖先、不做坐标兜底、不重试。检查短生命周期 ref、会话/代次/窗口/几何、目标刷新/内容/范围、可见/可用、遮挡、锁屏和屏幕状态。调用前取消/过期证明 `NOT_DISPATCHED`；调用后 `false`/异常/超时只能 `UNKNOWN`。API `true` 只是 ACK，不是业务成功。`requestId` 重复回相同回执，冲突拒绝；队列超时必须取消未开始的主线程任务。与手势/输入/发送共享 mutation gate。
- `ui_cancel {requestId}`：只取消尚未开始的任务；已尝试不能冒称撤销。返回 `attempted/cancelled` 状态，无输入副作用。
- `ui_screenshot {observationId,displayId}` 与 `ui_screenshot_read {captureId,offset,count}`：API 30+ 且辅助功能已连接时的备用截图读取并及时释放；API 30 以下不声称支持，`FLAG_SECURE` 不换通道绕过。
- `ui_socket_info {}`：返回本地 `UiLocalSocketServer` 的抽象套接字地址与 256-bit 会话令牌。
- `device_senses {}`：只读获取媒体音量、输出设备、电量、温度、屏幕方向等设备感知状态。
- `ui_pinch {...}`：双指缩放手势。
- `ui_drag {...}`：按住拖动/滑块手势。
- `ui_multi_gesture {...}`：1–5 指并发自定义多点触控路径（支持独立起始偏移与持续时长）。
- `ui_global_action {name}`：`AccessibilityService.performGlobalAction` 系统全局动作（通知栏、快捷设置、收起通知、分屏、系统截屏、锁屏、电源菜单等）。
- `ui_clipboard_set {text}` / `ui_clipboard_get {}`：系统剪贴板受控写入与有界读取。

`eventSequence` 与 `generation` 只反映当前快照窗口相关事件；窗口/前台/键盘拓扑变化和来源不明事件仍全局失效，已知其他窗口的内容变化（如状态栏时钟）不作当前树变更。`rawEventSequence` 是独立全局计数，`eventSummary` 最多 8 条固定事件类型/窗口 ID/延迟，不包含节点正文。离屏无效范围不导出引用，仍检查子节点与密码标记。

遮挡保持保守：普通弹窗或 IME 与候选区域相交即停止；仅非活动、非焦点 `TYPE_SYSTEM` 且贴屏幕边缘、厚度不超过 `max(16px, 对应屏幕尺寸/10)` 的窄窗口允许在实际命中点不被覆盖时交叠按钮边缘。命中点受遮挡始终拒绝，节点本身须完整处于其应用窗口内。

能力查询和快照不自动开启任何系统权限。节点引用不是资源 ID 或 `ui-N`，手机进程重启后全部失效。日志不包含整棵树/截图/密码；测试界面是无持久数据/网络/ASR/TTS 副作用的 `UiDiagnosticActivity`。

## 截图通道与下采样

控制器获取屏幕图像按以下优先级执行（`ScreenImage.source` 枚举为 `'adb-hw-stream' | 'adb-stream' | 'adb-screencap' | 'accessibility'`）：

1. **`adb-hw-stream`**：通过 `app_process` 运行的 `ScreenStreamDaemon` 硬件 H.264 流（`PLVS` 二进制帧协议，强制 `secure=false` 保留 `FLAG_SECURE`）。
2. **`adb-stream`**：常驻 `screencap -p` 帧流（`controller/frame_stream.py`）。
3. **`adb-screencap`**：单次 `adb exec-out screencap -p`。
4. **`accessibility`**：Android 11+ 无障碍 `ui_screenshot` / `ui_screenshot_read` 备用通道。

生产 ADB 路径下，控制器会将大图下采样至宽度 540px（`_downscale_png_if_large(png, 540)`）；在 `freeRoam` 模式下会按需编码 JPEG（`quality=82`，仅在体积小于 PNG 时采用，`validateScreenshotDataUrl` 严格校验 PNG/JPEG 载荷），并在 `ScreenImage` 中显式记录裁剪/缩放/旋转与设备触控坐标的映射关系。`deviceSenses` 另包含非阻塞缓存探测的 `vpnActive` 状态。

## Python JSONL 扩展

所有屏幕相关方法走 Controller 主通道互斥：

- `observe`：保持原字段，支持附加 `freeRoam`、`dataConsent`、`postAction`、`baselineVisualSha` 及主机可信配置中的感知参数与截图授权；返回 [`screen`](../src/screen-types.ts) 快照（含 `ObservationTiming`、`DeviceSenses`、`ScreenOcr.reusedFrom` 及节点可选 `parentId/windowId/nodeRef`/状态属性）。
- `perception-status {serial}`：纯能力、桥接版本与 OCR/视频依赖实况；不操作手机界面。
- `screen-ocr {serial,observationId,screenshotId,region?}`：只识别控制器短时内存中同一观察的真实 PNG（缓存上限 3 份），不接受任意主机路径或模型提供的图片正文。返回 `ScreenOcr`，含来源/耗时/区域/置信信息与降级原因。
- `execute-target {serial,requestId,target}`：只接收主机验证过的 resolved `TargetResolution`；Python 复核缓存观察/设备/应用/窗口/旋转/TTL 及局部变化后执行一次。候选 point/bounds 须在真实屏幕内，不忽略 ambiguous/stale/unresolved。原生节点优先；只有原生操作在调用前确定不可用且当前区域仍有足够证据时，才允许一次受控坐标点击；实际尝试后不兜底第二点。
- `cancel-target {serial,requestId}`：对应 `ui_cancel`，无手机动作。
- `tap-preview {serial,...}`（`controller/tap_preview.py`）：在当前截图上绘制落点预览标记，供多轮视觉落点复看核对。
- `crop-region {serial,...}`：按区域裁剪当前缓存观察图像用于局部放大（`zoom_region`）。
- `timeline-status {serial}`：只读查询当前硬件帧时间线的画面内容变动计数、连续稳定时长与已解码帧数，供前台聊天连发合并与无缝视频回补使用。
- `stop-frames {serial}`：停止当前设备的常驻帧流/硬件流。

Python 控件树观察优先级为：**自有 Accessibility（`ui_snapshot`）→ Portal（`state_full`）→ 有超时与 15 秒失败冷却的 UIAutomator**；`dump` 返回 0 不证明生成了 XML。读不到树时保留明确安全/采集状态，合法截图仍可返回空树，不把 `unknown` 当成密码阴性。

`screen` 必须包含真实 `observationId`、`windowFingerprint`、`structureFingerprint`、图像/树采样时间、方向、安全区域、各来源状态与 screenshot transform。`ui-N` 仅在该观察内有效；`screen.image` 的 ID 与源观察不可被旧图覆盖。

## TypeScript、配置与 Runtime

[`screen-types.ts`](../src/screen-types.ts) 定义标准快照、`SemanticTarget`、候选、`TargetResolution`、`ScreenOcr`、`ObservationTiming` 与 `PerceptionConfig`。除基础感知参数（`ocrEnabled`、`visionEnabled`、`maxObservationAgeMs=15000`、`maxSkewMs=5000`、`groundingTimeoutMs=30000`、`uiautomatorTimeoutMs=5000`、`uiautomatorCooldownMs=15000`）外，`PerceptionConfig` 另包含媒体自动采集参数（`mediaAutoCaptureEnabled`、`mediaAutoCaptureMs`、`mediaCaptureMaxFrames`、`mediaCaptureBitRate`）和落点预览参数（`tapPreviewEnabled`、`tapPreviewPolicy: 'smart'|'always'`、`tapPreviewFamiliarHits`、`tapPreviewMaxRounds`）。

Runtime 另配合 [`screen-delta.ts`](../src/screen-delta.ts)（画面增量与时序上下文）、[`ui-state-graph.ts`](../src/ui-state-graph.ts)（App 界面状态图）及 [`tap-practice.ts`](../src/tap-practice.ts)（点击熟悉度与预览策略）完成决策与核验。决策动作除 `tap.target`、`tap(x,y)`、`tap(nodeId)` 外，支持 `tap` 附带 `fallback`/`ocrId`/`coordinateSpace`（`device-px`/`image-px`/`normalized-1000`）坐标吸附与快速路径重锚定，以及 `pinch_zoom`、`drag_slider`、`zoom_region`、`tap_and_type`、`scroll_until_text`、`double_tap`、`clear_text`、`replace_text`、`hide_keyboard`、`relaunch`、`voice_message`、`asset_sing`、`voice_convert`、`restore_accessibility`、`recall` 等动作。

视觉定位复用既有模型路由或独立视觉端点，输出上限 `4096` token，超时预算钳制在 `Math.min(groundingTimeoutMs, 8000, remaining)`（剩余 `< 1000ms` 报 `GROUNDING_SOURCE_STALE`）；优先 `normalized` 坐标适配传输缩放。所有模型请求均记账（自由模式下跳过本地每日上限拦截，但上游报额度耗尽仍自动暂停）。

已解析/已定位不是 `VERIFIED`。`ExecutionStage` 严格区分 `NOT_DISPATCHED`、`SUBMITTED`、`DISPATCH_OUTCOME_UNKNOWN`、`ACKNOWLEDGED`、`ACKNOWLEDGED_OUTCOME_UNKNOWN`、`VERIFIED`；业务核验须引用明确包/活动、控件状态、可见文本或专用发送/作品证据并标明范围。未知非幂等请求不在内部自动重试或跨策略重放。
