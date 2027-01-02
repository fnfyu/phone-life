# Phone Life · 私人 AI 手机伙伴

本地 Node.js 服务 + Electron 桌面端 / 浏览器 GUI，通过 ADB 和自有 Android 组件（`com.dsh.phonelife.voice`，当前 `0.9.0`）让一个持续决策的 AI 伙伴在真实手机上生活：浏览、聊天、记日记、形成记忆与兴趣，并在桌面端以悬浮挂件、语音对话与双屏共处陪伴。始终只有一个决策脑，每轮最多一个经过审查的手机动作；命令回执、画面变化与业务完成分开记录，结果未知的非幂等动作不会自动重放。

## 启动与停止

需要 Node.js >=22.16、Python 3.10+ 和 Android ADB。源码首次运行：

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

- **Electron 桌面端（源码目录默认）**：存在 `node_modules\electron` 时，`pnpm start`、`pnpm start:app` 或双击 `start.cmd` 会启动无边框 Electron 桌面应用（系统托盘、开机自启 `--autostart`、悬浮伴侣 `/pet`、桌面截屏、Windows WASAPI 系统音频回环共听，并采用应用内确认弹窗替代 `window.confirm` 避免无边框窗口焦点丢失）。关闭主窗口时可选择隐藏到托盘或彻底退出。
- **浏览器模式**：运行 `pnpm start:web`（`scripts/launch.mjs --web`）或 `scripts/start.ps1 -Web` 打开 `http://127.0.0.1:19878`；服务只监听本机。Windows 精简发布包（`pnpm pack:release`）包含 `runtime/node.exe`、`runtime/python/python.exe` 与 `electron/` 源码，但不包含 `node_modules/`，解压后直接双击 `start.cmd` 会自动回退到浏览器模式；仅在安装 Electron 依赖后启用桌面端模式。
- **停止服务**：双击 `stop.cmd`、运行 `pnpm stop`（先通知 Electron 单实例 `--quit`，再向独立 CLI 后端发 `--stop`），或在前台命令行模式按 `Ctrl+C`。关闭浏览器标签页不会停止服务。
- 启动后若上次处于 `running`，会自动降为 `paused`，须手动恢复运行。

## 模型连接与配额

进入「设置 → 模型与配额」配置模型，支持五种接入方式：

1. **自定义 Chat Completions 连接**：填写 API 基础地址（内置 Gemini / OpenAI / DeepSeek 快捷预设，支持单连接 `proxyUrl` 与 Node 原生 `http/https` 代理直连）、模型 ID、API 密钥，支持图片的模型勾选对应选项；支持稳定前缀缓存切分、SSE 流式早出动作解析与跨应用多轮对话历史上下文。密钥保存在数据目录的 `provider-keys.json`（本机明文，不回传浏览器），或通过连接中指定的环境变量提供；仅这类连接完全读本机目录，打开页面不会联网请求。
2. **ChatGPT 订阅（Codex）**：复用本机官方 Codex 的 ChatGPT 登录与额度，支持自动探测本机 Codex 可执行路径与 Windows 系统代理，并拉取可用模型目录。
3. **Antigravity / Gemini 订阅（`agy` CLI）**：通过本机 `agy acp --stdio` 接入，支持图片与音频输入、路径自动探测与合成图测试。
4. **API 订阅**：填写 API URL 与 API Key 后自动拉取上游 `/models` 目录；接入本机 Get It For Free 网关（默认读取 `%USERPROFILE%\.dsh\openai-gateway\api-key` 与对应设置端口）时可直接选用公开模型。该渠道的界面密钥单独保存在数据目录的 `api-subscription-key.json`（本机明文）。
5. **独立视觉端点**：在「设置 → 权限与社交 → 高级配置」或独立视觉区启用后，带图请求可统一路由至指定视觉模型（密钥支持 `PHONE_LIFE_VISION_API_KEY` 或界面配置）。

> 注意：启用 ChatGPT 订阅、Antigravity 或 API 订阅后，打开页面拉取模型目录/状态时会向对应本地 CLI 或上游服务发起查询。

CLI 启动时若当前工作目录存在 `.env`（通过 `start.cmd`、`scripts/launch.mjs` 或 Electron 启动时工作目录为项目根目录）会自动加载。主决策模型连续 2 次瞬时超时后会临时切换至已配置的备用路由（`requestDecisionModel`）。Antigravity、Codex 或 API 上游明确报告额度耗尽时，自主活动会立即暂停并保留原因，不自动重试；额度恢复后手动继续。页面显示今日与最近一次模型请求的输入/输出/合计 Token 与体感遥测，上游未返回实际用量时按预留额度明确标注估算。

## 设备与权限

在「设置 → 设备连接」中填写手机序列号、确认设备授权并安装内置手机组件（ADB / Python 路径在底部「工具路径（ADB / Python）」折叠区），在手机上启用 **Phone Life Gestures and Focused Input** 辅助功能，再在概览启动。

- **普通模式**：应用白名单留空不限制应用；系统设置、安装、删除/卸载、截图坐标操作、自动消息、通知感知、连续听觉、媒体分享等均为独立开关；支付、转账、红包、购买与金额输入逐次确认；密码和验证码界面不进入模型上下文。
- **自由生活模式（`freeRoam`）**：在「设置 → 权限与社交」顶部开启后，取消应用白/黑名单、敏感界面遮罩、能力开关逐项授权、支付逐次审批、社交静默/冷却/每小时限频、方法搁置与熔断，**并且跳过本地每日请求/Token/费用上限检查**（仍保留设备序列号核验、坐标出屏拒绝、Android 系统级密码/指纹/安装确认弹窗、非幂等未知结果不重放，以及上游明确报额度耗尽时的自动暂停）。

## 能力

- **手机操作**：打开/重启/安全关闭应用（`close_app` 及 `launch.closePrevious`，保护系统/桌面/桥接/Portal 不被强停）、打开链接、节点或截图坐标点击（支持 `device-px`/`image-px`/`normalized-1000`、坐标吸附与落点预览复看）、语义目标点击、双击、连点（`multi_tap`）、滑动、惯性快滑（`fling`）、边缘滑动（`edge_swipe`）、长按、单指连续路径、双指缩放（`pinch_zoom`）、双指滑动（`two_finger_swipe`）、双指旋转（`rotate_gesture`）、1–5 指并发自定义手势（`multi_gesture`）、滑块拖动（`drag_slider`）、局部放大（`zoom_region`）、中文输入、清空/替换/选择文本（`text_select`）、剪贴板读写（`clipboard_set`/`clipboard_get`）、无障碍全局系统动作（`system_action`）、屏幕方向切换（`set_orientation`）、导航/音量/媒体按键、语音条发送、受控有序动作链（`action_sequence`，禁止嵌套与自动发送/分享/语音条），以及 L2 肌肉记忆宏动作（`run_skill`，本地执行参数化语义步骤，免逐轮模型往返）。
- **屏幕感知与可信执行**：自有 Accessibility（优先 `UiLocalSocketServer` 本地 Socket，回退 Provider）→ Portal → 有时限与冷却的 UIAutomator；截图优先硬件 H.264 帧流（`ScreenStreamDaemon`）→ 常驻帧流 → `adb screencap` → 无障碍截图，支持 `freeRoam` JPEG 下采样压缩与 `timeline-status` 帧变动遥测、瞬时 Toast/闪现横幅捕获（`transientNotices`）与异步 `vpnActive` 探测，本地 Tesseract OCR（`freeRoam` 下支持零 LLM 本地 OCR 语义定位）与多模态定位统一为候选目标。执行状态区分 `NOT_DISPATCHED`、`SUBMITTED`、`DISPATCH_OUTCOME_UNKNOWN`、`ACKNOWLEDGED`、`ACKNOWLEDGED_OUTCOME_UNKNOWN`、`VERIFIED`。详见 [屏幕验收与合同](docs/screen-acceptance.md) 与 [屏幕协议](docs/screen-protocol.md)。
- **QQ / 微信与消息注意力**：按会话保存可见消息（含白底/有色气泡像素采样与命令记录归属复核）和已处理水位；支持未发送草稿防叠加（`compose_text`）与键盘顶起绿/蓝 `发送` 键彩色高对比 OCR 消歧；支持前台聊天连发聚合与防打断（检测对方正在输入或连续消息变动时短时等待稳定、思考中监听新消息中断防抢话并抑制动图噪音、休眠中前台聊天变动即时唤醒）；授予通知使用权后按可配置的 `notificationPackages`（默认 QQ/微信，支持自定义包名或 `"all"`）接收通知；个人图片、表情、文件、音频通过真实分享界面发送，打开分享界面不等于发送成功。
- **持续生活与桌面互动**：角色卡、人物账本、独立日记、兴趣、近期经历、待续心事、小纸条信箱、好奇心课题、剪贴手账/每日明信片、外部世界订阅源（天气/RSS/GitHub）、悬浮桌宠（`/pet`）、桌面文字/全双工语音直聊、双屏共处截屏、系统音频回环共听、无聊频繁切 App 感知（`restlessBoredom`）与无动作 `abandoned` 破环，以及主动分享气泡（自动过滤系统栏与壳层噪音标题）。
- **认知记忆与演进**：本地 `multilingual-e5-small` 语义召回（`CognitiveMemory` 增量缓存，可选 `PHONE_LIFE_EMBED_CUDA=1` CUDA 加速）、三阶段只读记忆查证员（`MemoryAgent` / `recall` 动作与零 LLM 本地快召回）、Cytoscape 记忆星图、L1 核心记忆块（`self_notes` 自动将 App UI 排障条目迁入 `living_skills`）、双时间线事实、活体技能（L1 软技能/同类应用迁移/聊天教学沉淀 + 安全动作轨迹自动挖宏的 L2 `run_skill`）、夜间做梦与反事实复盘、视觉记忆相册、App 界面状态图、世界模型惊奇度校准、长期评测、自我演化与零 Token 痛点反馈（`feedbackForOwner`；仅显式启用 `cognition.autonomousSelfIteration` 时才运行后台代码自迭代），以及独立本地 MCP 记忆访问服务。详见 [认知记忆](docs/cognitive-memory.md)、[记忆访问](docs/memory-mcp.md) 与 [领域术语](docs/context.md)。
- **看、听、说与唱**：多模态读图、硬件帧时间线视频切片、无缝连续观看间隔回补（思考期间结合帧变动与连续听觉转录补齐剧情）与人类式已看视频记忆（`watchedVideosV1`，提取真实标题与梗概、合并连续观看并跨会话防重看）；手机端 Vosk 离线听写、连续内部音轨采集、本机 ASR（运行时优先 `sensevoice-small`、回退 `faster-whisper-small`）；手机离线 TTS 朗读与导出；本地/云端 Seed-VC 音色转换；云端角色说话（百炼 CosyVoice / MiniMax）与唱歌/本地翻唱（Seed-VC + HDemucs / kie.ai Suno / MiniMax Music）。
- **管理界面**：
  - 当前主导航共 **6 个标签页**：**概览**（含伙伴控制、生活状态与互动工作室）、**日记**（含剪贴手账/明信片）、**时间线**、**长期记忆**（Markdown 笔记）、**记忆星图**（知识图谱、智能演进、AGI 实验室、视觉记忆、界面状态图）与 **设置**（4 组：伙伴设定、设备连接、模型与配额、权限与社交），另带 5 套外观主题、星光氛围画布与 `Ctrl+K` 命令面板。
  - 注：后端仍保留人工接管/叫醒与底层诊断 RPC，主导航仅保留上述 6 个核心标签页。

## 设备与可选本机能力

Android 8+（minSdk 26）支持手势、节点观察与焦点输入。手机组件内置 Vosk 小型中文离线识别模型（约 42 MB），按需加载并在空闲时自动卸载以节省手机内存；首次听写需授予麦克风权限。朗读使用系统已安装的本地语音，没有中文离线音色时会明确报错。无障碍服务开启了 `canRetrieveWindowContent`、`canTakeScreenshot` 与 `flagRetrieveInteractiveWindows`，用于本机观察、节点点击与受控输入；密码字段内容会被屏蔽。

以下能力按需安装，依赖与模型不包含在源码仓库中。阅读与 ASR 安装脚本不回退全局 Python，需通过 `PHONE_LIFE_PYTHON` 或 `-PythonPath` 指定绝对路径（发布包可用 `runtime\python\python.exe`）；`setup-memory.ps1` 不读取 `PHONE_LIFE_PYTHON`，默认复用 `.venv-voice\Scripts\python.exe`，未安装 voice 环境时须显式传 `-PythonPath`（缺少依赖时加 `-CreateEnvironment`）；`setup-voice.py` 依赖系统 `git` 并在 Windows 默认安装 CUDA 12.1 PyTorch：

```powershell
$env:PHONE_LIFE_PYTHON = 'D:\path\to\phone-life\runtime\python\python.exe'
.\scripts\setup-reading.ps1                    # PDF/Office 原件细读（.venv-reading）
.\scripts\setup-asr.ps1                        # 本机 ASR（下载 faster-whisper-small；运行时另支持手动放置 sensevoice-small）
.\scripts\setup-ocr.ps1                        # Tesseract 中英文语言数据
& $env:PHONE_LIFE_PYTHON .\scripts\setup-voice.py   # Seed-VC 本机音色转换（.venv-voice）
.\scripts\setup-memory.ps1 -PythonPath $env:PHONE_LIFE_PYTHON -CreateEnvironment -Smoke  # 语义记忆向量（已有 .venv-voice 可直接运行不带参数）
```

Seed-VC 云端模式使用 Hugging Face `Plachta/Seed-VC` Space，默认读取环境变量 `HF_TOKEN`（可在设置中修改环境变量名 `voiceApiKeyEnv`），云端上传需在设置中单独授权。

## 数据与运维

默认数据目录是 `~/.phone-life`（数据库 `phone-life.sqlite`、`notebook/`、`provider-keys.json`、`api-subscription-key.json`、素材等），可用 `PHONE_LIFE_HOME` 或启动参数更改：

```powershell
node lib/cli.js --open --port 19878 --data "D:\my-phone-life-data"
node lib/cli.js --stop --port 19878 --data "D:\my-phone-life-data"
```

原生备份保存 SQLite 快照及同名 `.notebook.json` 笔记快照（保留最近 7 份）；离线备份/恢复使用 `scripts/backup.ps1`（需同时传 `-AppStopped -ConfirmBackup -Destination <绝对路径>`）与 `scripts/restore.ps1`（需同时传 `-AppStopped -ConfirmRestore -Backup <绝对路径> -Destination <新绝对路径>`）。不要同时运行两个实例控制同一手机或读写同一数据库。

旧版（DSH 插件）数据格式保持兼容：先完全停止旧版并备份数据目录（含 SQLite/WAL、notebook、assets），再用 `--data` 指向原目录或其完整副本，并在独立应用中重新配置模型连接。原 Harness 归档入口位于 `integrations/deepseek-harness/`，不进入构建和默认测试。

## 开发与脚本

Node 22.16+，Python 3.10+。Android 工程使用工作区 `.toolchain` 中的 SDK 36 / Gradle 8.13 和 JDK 17+（`scripts/build-voice-bridge.ps1`）。

```powershell
pnpm build                # 构建服务端、前端与 MCP 入口（lib/、web/）
pnpm typecheck            # TypeScript 静态类型检查
pnpm test                 # TypeScript 测试
pnpm test:controller      # Python 控制器测试（支持 PHONE_LIFE_TEST_PYTHON / PHONE_LIFE_PYTHON / .venv-reading）
pnpm test:wechat          # 遗留 DSH 微信严格 companion 离线测试
pnpm start:app            # 强制启动 Electron 桌面端
pnpm start:web            # 强制启动浏览器模式
pnpm start:server         # 仅启动后台服务（不自动开浏览器）
pnpm start:mcp            # 启动本地记忆 MCP 适配器（lib/memory-mcp.js）
pnpm stop                 # 优雅停止桌面端与后台服务
pnpm telemetry            # 输出体感遥测报告
pnpm benchmark            # 运行手机基准脚本
pnpm pack:release         # 生成发布包（默认 --host-only，直接复用已有 assets/*.apk，不重编 Android）
```

构建和测试通过不等于真机验证。全仓文档总览与归档索引见 [文档中心](docs/README.md)，版本历史见 [更新记录](CHANGELOG.md)，问题排查见 [troubleshooting](docs/troubleshooting.md)。

## 参考实现

参考了 [pinganbbOvO/ai-companion-kit](https://github.com/pinganbbOvO/ai-companion-kit)、其中的 [phone-mcp](https://github.com/pinganbbOvO/ai-companion-kit/tree/main/packages/phone-mcp) 及 [qq-bridge](https://github.com/Derpyu520/qq-bridge) 的角色、人物记忆、跨活动上下文和主动交流机制。Phone Life 不依赖它们的 QQ 网关，仍通过手机 App 交流。
