# 统一屏幕协议

本文件是现有 JSONL / Android Provider 的接线合同；交付与验收汇总写入项目根目录《重点》。不另开控制循环。旧 observe/tap/text/send_chat 保留；新观察字段与语义 target 都是兼容性扩展。

## Android Provider（uiProtocolVersion = 1）

仍使用 `content://com.dsh.phonelife.voice.gesture`、URL-safe Base64 JSON 参数和 `result_b64` JSON 回执。旧 bridge protocolVersion 不改。每条新方法先通过现有 SHELL_UID/INJECT_EVENTS 检查，不能调用通知 DB、ASR、TTS 初始化来报告能力。

- `ui_capabilities {}`：PackageManager 实际安装版本/sdk/build；AccessibilityManager 实际 enabled、连接实例 connected、retrieve-content/interactive-windows/gesture/screenshot 能力；`uiProtocolVersion:1`。声明/安装/开启/连接/可用分别报告，不以主机编译标记代替手机证据。
- `ui_snapshot {observationId,expectedPackage,maxNodes?}`：`status,uiProtocolVersion,observationId,snapshotId,serviceSessionId,generation,eventSequence,capturedAt,capturedElapsedMs,elapsedMs,displayId,width,height,rotation,activeWindowId,foregroundPackage,windowFingerprint,treeStatus,complete,truncated,windows,nodes,diagnostics`。Android rotation 使用 Surface 的 0..3，主机统一为 0/90/180/270 度。windows 使用 windowId/type/layer/bounds/package/active/focused/rootStatus；nodes 使用不透明 nodeRef/parentRef/windowId 以及现有 package/resourceId/className/text/description/bounds、visible/enabled/clickable/editable/password/focused/focusable/scrollable/selected/actions。密码正文必须去掉。最多600节点/有界深度、文本、总 JSON 字节；只返回当前目标包窗口的节点，其他窗口保留遮挡元数据。
- `ui_click {requestId,observationId,snapshotId,serviceSessionId,generation,nodeRef,expectedPackage,windowId,displayId,width,height,rotation,maxAgeMs,deadlineElapsedMs?}`：一条明确节点、一次 ACTION_CLICK，不寻祖先、不做坐标兜底、不重试。检查短生命周期 ref、会话/代次/窗口/几何、目标刷新/内容/范围、可见/可用、遮挡、锁屏和屏幕状态。调用前取消/过期证明 NOT_DISPATCHED；调用后 false/异常/超时只能 UNKNOWN。API true 只是 ACK，不是业务成功。requestId 重复回相同回执，冲突拒绝；队列超时必须取消尚未开始的主线程任务。新点击与原手势/输入/发送共享 mutation gate。
- `ui_cancel {requestId}`：只取消该请求尚未开始的任务；已经尝试不能冒称撤销。返回 attempted/cancelled 状态，无输入副作用。
- 若提供 Android 截图备用：`ui_screenshot {observationId,displayId}` 返回内存 captureId/尺寸/字节数/来源/采集时间或实际 unsupported/secure/error；`ui_screenshot_read {captureId,offset,count}` 有界读取并及时释放。API30以下不能声称支持，系统 secure 错误不得换通道绕过。优先仍是已有 ADB screencap。

`eventSequence` 与 `generation` 只反映当前快照窗口相关事件；窗口/前台/键盘拓扑变化和来源不明事件仍全局失效，已知其他窗口的内容变化（例如状态栏时钟）不作当前树变更。`rawEventSequence` 是独立全局计数，`eventSummary` 最多8条固定事件类型/窗口ID/延迟，不包含节点正文。离屏无效范围不导出引用；仍检查其子节点与密码标记。

遮挡默认保持保守：任意普通弹窗或 IME 与候选区域相交即停止；仅非活动、非焦点 TYPE_SYSTEM 且贴屏幕边缘、厚度不超过 max(16px,对应屏幕尺寸/10) 的窄窗口允许在实际命中点不被覆盖时交叠按钮边缘。命中点受遮挡始终拒绝，节点本身仍须完整处于其应用窗口内；所有窗口元数据前后仍严格匹配，不按 OEM 包名建立绕过名单。

能力查询和快照不能自动开启任何系统权限。节点引用不是资源 ID 或 ui-N，手机进程重启后全部失效。日志不包含整棵树/截图/密码；测试界面是独立、无持久数据/权限/网络/ASR/TTS副作用的 UiDiagnosticActivity。

## Python JSONL 扩展

新方法仍走 Controller 主通道互斥：

- `observe` 保持原字段，附加 [`screen`](../src/screen-types.ts) 快照及节点可选 parentId/windowId/nodeRef/状态属性；由主机可信配置传入 perception 选项与截图授权。
- `perception-status {serial}`：纯能力与 OCR 依赖实况；不操作手机界面。
- `screen-ocr {serial,observationId,screenshotId,region?}`：只识别控制器短时内存中同一观察的真实 PNG，不接受任意主机路径或模型提供的图片正文。返回 ScreenOcr，包含来源/耗时/区域/置信信息和降级原因。
- `execute-target {serial,requestId,target}`：只接收主机验证过的 resolved TargetResolution；Python 再核对缓存观察/设备/应用/窗口/旋转/TTL、节点或图像局部变化后执行一次。候选 point/bounds 必须在当前真实屏幕内，不能忽略 ambiguous/stale/unresolved。原生节点优先；只有原生操作在调用前确定不可用且当前区域仍有足够证据时，才允许一次受控坐标点击。实际尝试后不得兜底第二点。
- `cancel-target {serial,requestId}`：对应 ui_cancel，无手机动作。取消不意味着已经完成的动作可撤销。

Python 观察优先自身 Accessibility，再 Portal，再有界且有失败冷却的 UIAutomator；dump 的 rc=0 不证明生成了 XML。读不到树时保留明确安全/采集状态，合法截图仍可返回空树，不把 unknown 自动当成密码阴性。系统 secure、已知凭据、包/窗口变化、锁屏等仍按当前授权/系统限制处理。分阶段诊断只回固定命令类别/错误类型，不能回显任意设备正文或参数。

screen 必须有真实 observationId、windowFingerprint、structureFingerprint、图像/树时间、方向、安全区域、各来源状态与 screenshot transform。ui-N 仅在该观察内有效；screen.image 的 id 与源观察不可被旧图覆盖。新截图坐标与设备触控坐标的裁剪/缩放/旋转关系必须显式，不将当前图片之外的原件或历史帧用于操作。

## TypeScript 与 Runtime

[`screen-types`](../src/screen-types.ts) 定义标准快照、SemanticTarget、候选、TargetResolution、OCR 和配置。新增 `tap.target` 等可选意图不携带权限或已解析结果。统一定位器只准备候选，零点击；Runtime 在原单动作链中解析、查权限并派发，审批与人工测试也经过同一实现。危险意图和实际目标/祖先/页面信息一同审查；自由模式保留主人现有授权，但设备、当前证据、歧义/遮挡、暂停/取消和系统 secure 不被定位置信度替代。

视觉只使用既有模型路由，当前 PNG 以受控附件输入，输出需严格校验 observationId/screenshotId、存在性、有限坐标、区域和不确定性；优先 normalized 坐标以适配图像传输缩放。所有新增模型请求仍预留/结算预算，错误/取消/未知用量同样计入。视觉不是第二个自主 Agent。

已解析/已定位不是 VERIFIED。节点 API true、触控返回0和截图变化均只作命令/导航层证据；业务 VERIFIED 必须引用明确的包/活动、控件状态、可见文本或现有专用发送/作品证据，并标清核验范围。未知非幂等请求不在内部自动重试或跨策略重放。
