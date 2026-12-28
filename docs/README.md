# Phone Life 文档中心

本索引统一收纳并管理 Phone Life 仓库内的全部文档（现行版本 `0.8.0` 独立应用 + Android 桥接 `0.9.0`），避免重复文档漂移、过时规划误导与游离孤儿文档。

## 一、顶层入口（项目根目录）

| 文档 | 职责 |
| --- | --- |
| [README.md](../README.md) | 项目总入口：启动与停止（Electron / 浏览器）、模型接入、权限边界、可选能力与脚本 |
| [CHANGELOG.md](../CHANGELOG.md) | 版本演进历史（`0.8.0` 独立应用及此前各版本记录） |
| [AGENTS.md](../AGENTS.md) | 项目开发与运行准则（`freeRoam` 原则、极简体验与去模板化、`living_skills` 分层、应用生命周期、零 Token 痛点反馈与工程规范） |

## 二、现行架构、契约与运维文档（`docs/`）

| 文档 | 职责 |
| --- | --- |
| [领域语言与边界契约](context.md) | 通用领域术语与核心不变量（基础认知/屏幕契约 + 扩展演进术语） |
| [屏幕验收与现行合同](screen-acceptance.md) | 统一屏幕感知、语义定位与可信执行的现行实现合同与实机验收基线（原根目录 `重点.md`） |
| [统一屏幕协议](screen-protocol.md) | Android `UiLocalSocketServer` / Provider、`ScreenStreamDaemon` 硬件帧流、Python JSONL 与 TypeScript 屏幕类型合同 |
| [认知记忆与演进](cognitive-memory.md) | 本地 E5 语义召回、6 态执行状态、10 阶段后台维护流水线及扩展演进子系统（`MemoryAgent` / `AgiCognition` / 视觉记忆 / 记忆星图 / 界面状态图 / 自演化与自迭代） |
| [本地记忆 MCP 访问](memory-mcp.md) | `lib/memory-mcp.js` 与 `/memory-api/*` 协议、权限、令牌管理与删除边界 |
| [故障排查与运维](troubleshooting.md) | ADB/WOW64、桌面端与端口、Unicode/Portal 输入、视觉与预算、微信审批、离线备份与恢复 |

## 三、模块就近文档

| 模块文档 | 职责 |
| --- | --- |
| [controller/README.md](../controller/README.md) | Python stdio 控制器：21 个模块布局、30+ JSONL RPC、观察/截图优先级与安全边界 |
| [android/voice-bridge/README.md](../android/voice-bridge/README.md) | Android `0.9.0`（`versionCode 9`）桥接组件：无障碍、Socket、H.264 屏幕流、Vosk、连续内录与诊断页 |
| [android/voice-bridge/NOTICE-vosk.md](../android/voice-bridge/NOTICE-vosk.md) | 内置 Vosk 离线中文识别模型第三方许可与归属声明 |
| [voice-worker/README.md](../voice-worker/README.md) | 本地语音处理目录：严格离线 `worker.py`（Seed-VC）与联网翻唱管线 `cover_worker.py` 的边界区分 |

## 四、在研技术调研（`docs/research/`）

| 文档 | 说明 |
| --- | --- |
| [Skydive 技术调研笔记](research/skydive-notes.md) | 2026-12-21 OpenAI Skydive 产品与架构一手资料调研 |
| [Skydive 原理与 Phone Life 优化评估](research/skydive-phone-life-review.md) | 2026-12-21 基于 Skydive 范式对 Phone Life 实时闭环的架构评估 |

## 五、历史归档与遗留集成

- **[历史文档归档总索引](archive/README.md)**：统一收纳早期阶段的方向/需求/方案文档、已过时调研、35 份 `0.1.x–0.6.0` 历史变更记录，以及面向旧版 DSH 宿主的遗留集成目录（`integrations/deepseek-harness/`、`integrations/wechat/`）。归档文档仅作只读历史参考，不作为 `0.8.0` 现行规范。

## 六、本机私有目录（`docs/private/`，`.gitignore` 与打包脚本排除，不入库）

以下私人角色卡文件受 `.gitignore` 与 `scripts/pack.mjs` / `scripts/check-release.py` 排除，仅保留在用户本机工作区、不提交至仓库也不进入发布包；系统内置精简默认角色卡位于 `src/types.ts`（`DEFAULT_ROLE_CARD`）：

- `docs/private/person.md`：本机完整参考角色卡（可按需复制到「设置 → 伙伴设定」）。
- `docs/private/person.qqbotagent-original.md`：本机留存的上游原始角色卡草稿。

## 文档治理约定

1. **单一真相源**：同一主题只保留一份主文档。构建派生副本（如 `integrations/wechat/companion/PHONE-LIFE.md`）必须由其主文档同步生成，不得独立漂移。
2. **零孤儿原则**：新增架构/运维/调研文档必须登记到本索引（或 `docs/archive/README.md`）；新增模块 README 必须同步列入第三节。
3. **及时归档**：被新架构替代的规划、阶段基线与历史调研统一移入 `docs/archive/` 并在文首标注归档状态与替代文档链接，不再混放在现行目录中。
4. **打包与校验**：增删移动文档时同步核对 `package.json` 的 `files` 字段与 `scripts/check-release.py` 必填清单，并校验全仓相对链接无断链。
