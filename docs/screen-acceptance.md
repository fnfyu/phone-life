# Phone Life 重点

> 说明：本文记录 Phone Life 统一屏幕感知、语义定位与可信执行系统的**现行实现合同**（独立应用 `0.8.0` + Android 桥接 `0.9.0`）；文末保留 0.7.0 实机闭环验收基线记录（其中测试总数与 DSH 宿主安装记录为当时历史快照）。

## 统一屏幕感知、语义定位与可信执行

仍是单个 Runtime、同一个决策角色和 TypeScript → Python JSONL → ADB/自有 Android 组件链路。语义目标只是动作准备；每轮最多一次经过审查的手机动作。认知记忆、人物、笔记、音频、通知和素材沿用同一服务。

### 使用入口与动作形态

- 后端 RPC 保留完整屏幕诊断与定位接口（原未挂载的旧版 `src/screen-panel.tsx` 已移除），当前独立应用主导航维持 6 个核心页面。定位测试接口默认只读不点击；唯一当前目标仍须显式确认，普通应用须人工接管，暂停状态下仅自有 `UiDiagnosticActivity` 允许明确确认的可逆测试。
- 除传统 `tap(x,y)` / `tap(nodeId)` 外，决策支持：
  - 语义目标 `tap.target`（不与旧坐标/nodeId 混用，不接收模型生成的已解析证据或权限）：
    ```json
    {"kind":"tap","target":{"description":"点击继续按钮","text":"继续","context":"设置向导","expected":{"kind":"visible-text","value":"完成设置"}}}
    ```
  - `tap` 可选 `fallback`、`ocrId`、`coordinateSpace`（`device-px` / `image-px` / `normalized-1000`），配合坐标吸附、快速路径重锚定与可配置的落点预览复看（`perception.tapPreviewEnabled`）。
  - 扩展动作：`multi_tap`、`fling`、`edge_swipe`、`multi_gesture`、`two_finger_swipe`、`rotate_gesture`、`pinch_zoom`、`drag_slider`、`zoom_region`、`tap_and_type`、`scroll_until_text`、`double_tap`、`wait`、`scroll`、`clear_text`、`replace_text`、`text_select`、`clipboard_set`、`clipboard_get`、`system_action`、`set_orientation`、`hide_keyboard`、`relaunch`、`close_app`、`action_sequence`、`run_skill`、`voice_message`、`asset_sing`、`voice_convert`、`restore_accessibility`、`recall` 等。
- 重复文字不能默选第一个，可提供区域、父容器上下文、资源 ID 或角色；仍有歧义就重新观察。当前原生节点优先 `ACTION_CLICK`，其次同图 OCR、已配置多模态路由。视觉 `confidence` 是模型自述，不是校准概率，更不是点击许可。

### 真实实现与证据

- **Android 桥接与传输**：自有无障碍服务通过 `UiLocalSocketServer`（`adb forward` 抽象 Unix Socket + 256-bit token，支持 `ui-change`/`screen-off` 实时推送）优先通信，失败回退 `content://com.dsh.phonelife.voice.gesture` Provider。输出当前窗口与节点（最多 600 节点）、父子关系、实际属性、服务会话/代次与短时引用；主线程点击前刷新节点、复核窗口/几何/遮挡/有效期。手势、节点点击、文本和 IME 共用互斥，取消先于提交有墓碑记录。
- **观察与截图优先级**：
  - 树通道：自有 Accessibility（`ui_snapshot`）→ Portal（`state_full`）→ 有超时与 15 秒失败冷却的 UIAutomator（修复 `dump` 返回 0 却报 `null root node` 与空 XML 后仍 `cat` 的问题）。合法截图与树不可用分开报告；缺少树不伪造密码阴性。系统 secure、已知凭据、锁屏与当前窗口保护不由 OCR/视觉绕过。
  - 截图通道：`adb-hw-stream`（`ScreenStreamDaemon` 硬件 H.264 流，强制 `secure=false` 保留 `FLAG_SECURE`）→ `adb-stream`（常驻 `screencap -p` 流）→ `adb-screencap` → `accessibility`（`ui_screenshot`）；生产 ADB 路径会将大图下采样至宽 540px，并显式记录缩放/裁剪/旋转变换。
- **新鲜度与缓存**：图像/树/OCR 绑定 `observationId`、采样时间、窗口与尺寸/变换，历史截图不能冒充当前画面。本地 Tesseract OCR（`chi_sim+eng`）通过 stdin 传图不留临时文件，进程内观察/OCR/视觉缓存上限均为 3 份，定位结果缓存上限 8 份。
- **视觉定位预算与截断**：使用当前规划/视觉模型路由或独立视觉端点，不新增自主 Agent。单次视觉定位输出上限为 `4096` token；有效超时预算计算为 `Math.min(groundingTimeoutMs, 8000, remaining)`（`remaining` 已预留 2000ms 派发余量），当剩余预算 `< 1000ms` 时直接报 `GROUNDING_SOURCE_STALE`（无 3000ms 下限）。自定义/Codex/Antigravity 路由在输出截断时抛出 `OUTPUT_TRUNCATED` 并映射为 `GROUNDING_RESPONSE_FORMAT`；独立 `VisionModel` 在 `finish_reason !== 'stop'` 时抛出 `VISION_INCOMPLETE`。
- **执行状态与证据分层**：`ExecutionStage` 持久化区分 6 种状态：`NOT_DISPATCHED`、`SUBMITTED`（自由模式已提交）、`DISPATCH_OUTCOME_UNKNOWN`、`ACKNOWLEDGED`（自由模式命令已回执）、`ACKNOWLEDGED_OUTCOME_UNKNOWN`、`VERIFIED`。API `true` / ADB 返回 0 只表示命令确认，画面变化不是业务完成。普通 UI 后置条件验证标明来源与范围；发送、分享、支付、删除、安装、授权等不借通用文字/画面变化冒充成功。
- **非幂等保护与自由模式边界**：语义非幂等请求结果未知时，不跨坐标/OCR/视觉策略自动重放。自由模式绕过应用层白/黑名单、审批、社交限频、方法搁置及本地每日预算上限，但设备序列号、坐标出屏、系统 secure、未知结果不重放与上游额度耗尽暂停仍然生效。
- **经验学习**：读取真实 `action-result` 验证记录，保存应用/活动前置条件、语义目标、核验步骤、失败原因与原始事件引用。固定坐标与盲目连招不成为已确认经验；复用仍逐轮重新观察，不增加权限。

### 关键实机修复与当前机制细节

1. **同名嵌套候选去重**：同一标签下，若一个可点击祖先完全包含另一个候选锚点，去重保留实际目标行；真正同名不同行的按钮仍判歧义。
2. **坐标/节点点击的截图复用**：自由模式与普通模式 `tap` 均直接复用本轮已采集观察（普通模式仅校对设备尺寸；开启 `tapPreviewEnabled` 时再在落点预览阶段采一次带图观察），不再对每次 `tap` 强制做第二遍 `screenObservation`；普通模式 `long_press` 等仍会重采。
3. **resourceId 降级与诊断保留**：目标同时给出 `resourceId` 与准确可见文字时，若页面 ID 变化则降级按文字走 OCR/视觉定位，且成功解析后保留先前诊断记录。
4. **定位失败事件名**：`screen-target.ts` 保留 `OCR_NO_MATCHING_TEXT`、`GROUNDING_TIMEOUT`、`GROUNDING_ROUTE_UNAVAILABLE`、`GROUNDING_RESPONSE_FORMAT` 等诊断码；运行时未解析出可执行动作时发射 **`action-position-missing`** 事件（记录 `action`、`observationId`、`ocrStatus`、`ocrWords`），不再发射早期的 `target-unresolved` 事件。
5. **自由模式格式失败退避**：自由模式绝不因回复格式失败自我暂停，第 1–2 次等待 1 秒，第 3 次连续失败起退避 `30s → 60s → 120s` 封顶；普通模式保持 3 次失败自动暂停，有效决策重置计数。
6. **消息归属判定**：结合画面气泡底色（`white` / `tinted`，并由 `src/chat-bubble.ts` 基于截图像素采样复核）与近期写作/发送记录（`ownWords` 包含已确认记录以及 `DISPATCH_OUTCOME_UNKNOWN`、`SUBMITTED` 阶段记录）。白底气泡始终判为对方，非白底且文字命中己方记录判为 `direction:"self"`，不同会话不共享归属；`self` 仍不证明送达或已读。
7. **Portal IME 不可用时的无障碍回退**：
   - 在**自由模式**（`controller/semantic_input.py` `_compose_free`）与 `execute(kind="text")` 中，当 Portal 在发送任何文字前明确返回不可用（`False`）或抛出 `PORTAL_INPUT_FAILED`（绝不对 `PORTAL_INPUT_UNCERTAIN` 等未知错误回退）时，允许尝试通过无障碍 `ACTION_SET_TEXT` 写入一次：优先匹配 `target_node_id`，其次唯一已聚焦可编辑非密码节点，若全页无聚焦但仅存在 1 个可编辑节点亦会作为候选交给 Android 端校验执行（Android `PhoneLifeAccessibilityService` 主线程仍检查节点焦点状态）。
   - 普通模式 `_compose` 在 Portal 不可用时直接返回 `portal-ime-unavailable`，不走该回退；自绘聊天编辑器（无原生可写节点）与 `ime-focus` 路径仍要求对应输入法生效。

### 环境与构建

1. 主机使用 Node.js >=22.16（内置 `node:sqlite`），控制器 Python 需要 Pillow（截图裁剪/比较）及 `controller/video-requirements.txt` 中的 PyAV（硬件/H.264 视频帧解码）；缺失会在能力诊断中明确显示。
2. OCR 使用本地 Tesseract 5，通过 [scripts/setup-ocr.ps1](../scripts/setup-ocr.ps1) 准备 `chi_sim` / `eng` 语言数据，并在设置中配置 `tesseractPath` / `tessdataPath`。
3. Android APK 使用 [scripts/build-voice-bridge.ps1](../scripts/build-voice-bridge.ps1)（工作区 `.toolchain` 下 SDK 36 / Gradle 8.13 / JDK 17+），包名 `com.dsh.phonelife.voice`，当前应用版本 **`0.9.0`**、`versionCode 9`、`uiProtocolVersion 1`。安装与辅助功能授权须由主人在手机系统界面手动确认。
4. Android 26–29 使用 ADB 截屏通道；API 30+ 且辅助功能实际连接时提供无障碍截图备用。系统 `FLAG_SECURE` 失败不换通道绕过。
5. 0.8.0 起已为独立应用（Electron 桌面端 / 本地 HTTP 服务），不再依赖 `@deepseek-ai/dsh*`、`cordis` 或 DSH 宿主重启；修改源码后执行 `pnpm build` 并重启 Phone Life 服务生效。

### 历史实机验收基线与可重复入口

2026-10-24（0.7.0 阶段）在已绑定真机上完成端到端闭环验收：自有诊断页 `UiDiagnosticActivity`（1080×2408、21 个有效 Accessibility 节点）经原生节点定位 → Runtime 单动作 → Python JSONL → Android `ACTION_CLICK` → 原生文字回读，完成 `Counter: 0 → 1`（命令回执记 `ACKNOWLEDGED_OUTCOME_UNKNOWN / verified:false`，后续独立回读记 `VERIFIED / scope:ui-only`）；重复确认被拒绝，模式前后均保持 `paused`。同时复现并修复了跨窗口状态栏内容事件误清引用、离屏倒置范围导出和窄系统边缘窗口交叠三类真机兼容问题。（当时 0.7.0 验收快照记录 TS 测试 561 项通过 548 项跳过 13 项、控制器 308 项；当前仓库测试已随 0.8.0 扩展，具体结果以实跑为准。）

可重复实机只读/受控验收入口（须已绑定序列号、运行模式为 `paused`、无在途动作；先拉起自有诊断页）：

```powershell
.\tools\google-platform-tools\platform-tools\adb.exe -s <已绑定序列号> shell am start -W -n com.dsh.phonelife.voice/.UiDiagnosticActivity --es viewMode native
node node_modules/tsx/dist/cli.mjs tests/device-screen-acceptance.ts
# 仅查看和定位，不点击。下条才明确允许一次自有计数按钮测试：
node node_modules/tsx/dist/cli.mjs tests/device-screen-acceptance.ts --allow-diagnostic-click
```

该入口使用独立临时 Store/Runtime，不启动调度器，也不调用模型，真实模式保持暂停。不得用 QQ/微信真实联系人发送测试替代。详细字段与桥接方法见 [屏幕协议](screen-protocol.md)。完整识别不是承诺：遇到目标不可见、动画/键盘变化、遮挡、同名歧义、来源过期或模型/OCR 不可用时明确拒绝或降级，保持未知而非乱点。
