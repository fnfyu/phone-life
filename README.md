# Phone Life · 私人 AI 手机伙伴

本地 Node.js 服务 + 浏览器 GUI，通过 ADB 和自有 Android 组件让一个持续决策的 AI 伙伴在真实手机上生活：浏览、聊天、记日记、形成记忆与兴趣。只有一个决策脑，每轮最多一个经过审查的手机动作；命令回执、画面变化与业务完成分开记录，结果未知的非幂等动作不会自动重放。

## 启动

需要 Node.js >=22.16、Python 和 Android ADB。源码首次运行：

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Windows 发布包包含 Node.js 和 Python 运行文件，完整解压后双击 `start.cmd`。应用打开 http://127.0.0.1:19878，服务只监听本机。关闭浏览器不会停止服务；在启动窗口按 Ctrl+C 退出。启动后自主活动保持停止或暂停，须手动恢复。

进入「设置 → 模型与预算」添加模型连接：填写兼容 Chat Completions 的 API 基础地址、模型 ID 和 API 密钥；支持图片的模型勾选对应选项。保存连接后选择规划模型并保存常规配置。模型目录来自本机配置，打开页面不会自动请求模型服务。密钥也可通过连接中指定的环境变量提供；项目根目录的 `.env` 在启动时加载。界面填写的密钥保存在数据目录的 `provider-keys.json`，不回传到浏览器，该文件为本机明文文件。

ChatGPT 订阅可通过「模型与预算 → ChatGPT 订阅」连接本机官方 Codex，复用其 ChatGPT 登录。模型列表以当前账户返回的可用模型为准，使用订阅中的 Codex 额度；API 密钥连接仍按服务商计费。

「模型与预算 → API 订阅」填写 API URL 与 API Key 后，会读取服务的模型目录并列为可选模型；填入本机 Get It For Free 网关地址时可直接使用 DeepSeek 中该插件当前公开的模型与本机密钥。Antigravity、Codex 或 API 上游明确报告额度耗尽时，自主活动会立即自动暂停并保留原因，不自动重试；额度恢复后手动继续。页面同时显示今日与最近一次模型请求的输入、输出、合计 Token，上游未返回实际用量时按预留额度明确标注估算。

在「设备与桥接」中设置 Python/ADB 路径、手机序列号及设备授权，在设置中安装内置手机组件，并在手机上启用 **Phone Life Gestures and Focused Input** 辅助功能，然后在概览启动。暂停与人工接管停止自主动作；“叫醒”会恢复运行并提前唤醒。

## 能力

- **手机操作**：打开应用/链接、节点或截图坐标点击、语义目标点击、滑动、长按、单指连续路径、中文输入、导航/音量/媒体按键。应用白名单留空不限制应用；系统设置、安装、删除/卸载、截图坐标操作是独立开关。
- **屏幕感知与可信执行**：自有 Accessibility → Portal → UIAutomator 观察，本地 Tesseract OCR 与可选多模态定位统一为候选目标；歧义、过期或无证据时重新观察而不乱点。执行证据区分 `NOT_DISPATCHED`、`DISPATCH_OUTCOME_UNKNOWN`、`ACKNOWLEDGED_OUTCOME_UNKNOWN`、`VERIFIED`。详见 [重点](重点.md) 与 [屏幕协议](docs/screen-protocol.md)。
- **QQ / 微信**：按会话保存可见消息和已处理水位，自动建立临时人物记录；普通文字在授权后不逐条审批。自由模式由同一个脑按画面判断输入焦点与发送位置。
- **持续生活**：角色卡、人物账本、独立日记、兴趣、近期经历和待续心事进入同一决策上下文；支持主动活动、自然休息、临时目标、重启后按原定时间醒来。
- **认知记忆**：经历、来源、认知、联想与兴趣可追溯、可修正，长期记忆随时间淡化、可被线索唤回；记忆不是操作许可。详见 [认知记忆](docs/cognitive-memory.md)。
- **看、听、说**：支持图片的模型直接看截图；手机端 Vosk 离线听写、可选内部音轨采集与本机 ASR；手机离线 TTS 朗读；可选 Seed-VC 本机/云端音色转换。
- **消息注意力与素材**：授予通知使用权后接收 QQ/微信等通知；个人图片、表情、文件、音频可通过真实分享界面发送，打开分享界面不等于发送成功。
- **管理界面**：概览、生活、日记、会话、人物、目标、记忆索引、联想与认知、感知与阅读、素材、时间线和设置。

支付、转账、红包、购买与金额输入仍逐次确认；密码和验证码由用户处理，凭据界面不进入模型上下文。

## 设备与可选本机能力

Android 8+ 支持手势与焦点输入。手机组件内置 Vosk 小型中文离线识别模型（约 42 MB）；首次听写需授予麦克风权限。朗读使用系统已安装的本地语音，没有中文离线音色时会明确报错。辅助功能组件只读取当前窗口用于定位与输入，不保存或导出整棵窗口树。

以下能力按需安装，依赖与模型不包含在源码仓库中。阅读与 ASR 脚本不会回退到全局 Python，需要用 `PHONE_LIFE_PYTHON` 或 `-PythonPath` 指定绝对路径（发布包可用 `runtime\python\python.exe`）：

```powershell
$env:PHONE_LIFE_PYTHON = 'D:\path\to\phone-life\runtime\python\python.exe'
.\scripts\setup-reading.ps1                    # PDF/Office 原件细读
.\scripts\setup-asr.ps1                        # 本机 ASR
.\scripts\setup-ocr.ps1                        # Tesseract 中英文语言数据
& $env:PHONE_LIFE_PYTHON .\scripts\setup-voice.py   # Seed-VC 本机音色转换（.venv-voice）
.\scripts\setup-memory.ps1                     # 语义记忆向量，默认复用 .venv-voice
```

Seed-VC 云端模式使用 Hugging Face `Plachta/Seed-VC` Space，token 只从环境变量 `HF_TOKEN` 读取，云端上传需在设置中单独授权。

## 数据

默认数据目录是 `~/.phone-life`（数据库 `phone-life.sqlite`、`notebook/`、素材等），可用 `PHONE_LIFE_HOME` 或启动参数更改：

```powershell
node lib/cli.js --open --port 19878 --data "D:\my-phone-life-data"
```

原生备份保存 SQLite 快照及同名 `.notebook.json` 笔记快照；离线备份/恢复使用 `scripts/backup.ps1` 与 `scripts/restore.ps1`。恢复时须同时保留数据库与笔记。不要同时运行两个实例控制同一手机或读写同一数据库。

旧版（DSH 插件）数据格式保持兼容：先完全停止旧版并备份数据目录（含 SQLite/WAL、notebook、assets），再用 `--data` 指向原目录或其完整副本，并在独立应用中重新配置模型连接。原 Harness 入口归档于 `integrations/deepseek-harness/`，不进入构建和默认测试。

## 开发

Node 22.16+，Python 3.10+。Android 工程使用工作区 `.toolchain` 中的 SDK 36 / Gradle 8.13 和 JDK 17+（`scripts/build-voice-bridge.ps1`）。

```powershell
pnpm typecheck
pnpm test                 # TypeScript 测试
pnpm test:controller      # Python 控制器测试，需要 Pillow、PyMuPDF、openpyxl 等依赖（如 .venv-reading）
pnpm pack:release
```

构建和测试通过不等于真机验证。版本历史见 [更新记录](CHANGELOG.md)，问题排查见 [troubleshooting](docs/troubleshooting.md)。

## 参考实现

参考了 [pinganbbOvO/ai-companion-kit](https://github.com/pinganbbOvO/ai-companion-kit)、其中的 [phone-mcp](https://github.com/pinganbbOvO/ai-companion-kit/tree/main/packages/phone-mcp) 及 [qq-bridge](https://github.com/Derpyu520/qq-bridge) 的角色、人物记忆、跨活动上下文和主动交流机制。Phone Life 不依赖它们的 QQ 网关，仍通过手机 App 交流。
