# AI Companion Kit 源码研究：让伙伴直接使用 Android QQ（0.1.x 历史调研归档）

> **历史调研归档提示**：本文为项目 `0.1.x` 阶段对上游 `ai-companion-kit` 与 `qq-bridge` 的参考实现调研。第六节中引用的 `src/runtime.ts` 与 `src/types.ts` 行号以及“暂不上向量数据库”等现状描述均为 `0.1.x` 时期快照，现行 `0.8.0` 系统已完整落地 E5 语义认知记忆、独立日记/手账/人物账本、自由生活循环与桌面伴侣架构，最新说明请见根目录 [README.md](../../README.md) 与 [认知记忆](../cognitive-memory.md)。

## 核心结论

用户要的不是「从 QQ 给手机下命令」，而是有连续人格、记得共同经历、会自己找点事做、偶尔拿起手机到 QQ 找人的伙伴。**应迁移的是人格、人物记忆、待续话题、生活节奏和自主选择，不是 QQ 网关架构。** 本项目已经有自主手机循环，最缺的是伙伴的连续身份与关系上下文。

上游必须区分三层：

1. `companion` 确实实现人物账本、角色注入、消息唤醒、聊天生成与拟人化发送。
2. `phone-mcp` 确实实现手机工具，但不负责自主目标选择，也没有在 companion 入口中自动接通。
3. README 中日记、图库、主动找人的完整故事来自作者组合使用经验和教程；安装器实际上安装另一个仓库 `Derpyu520/qq-bridge`，连接 DSH。不能说这些体验都是虚构，也不能认为克隆本仓库就得到完整故事。[项目 README](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/README.md)、[实际安装器](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/tools/安装.bat)

## 研究方法与限制

实际读取 GitHub 官方 raw 源码：index、brain、memory、role、wake、humanize、transport-onebot、phone-mcp，以及官方进阶教程和安装脚本；追读外部 qq-bridge 主源码。GitHub API 返回 HTTP 403（共享出口限流），raw.githubusercontent.com 正常返回 HTTP 200。未取得提交 SHA，因此引用均为会变化的 main。

外部桥接文件很大，web_fetch 明确截断；本文只确认读到的架构、角色与主动配置，不声称完整追完其调度执行路径。没有运行上游、操作手机或读取本机用户配置/凭据。只读取本项目说明与相关源码提出建议，本次研究文档本身不改上游；本项目随后已开始把方向落到代码：新增伙伴身份/日常行为配置，决策提示加入时间与持续生活上下文，允许已授权普通应用的日常滑动和自然文本，新增短日记输出字段；这些代码仍需完成真实 QQ 闭环和最终全量发布验收。

## 一、项目架构：真实链路

### companion 是聊天积木，不是完整手机 Agent

[入口 index.js](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/index.js) 的链路：

```text
OneBot WebSocket 消息
 → Waker.shouldWake
 → 合并消息（默认私聊 1.5 秒、群聊 6 秒）
 → Brain.reply：人格 + 人物记忆 + 最近对话 → 模型
 → 写回记忆
 → Humanizer.say：分条、等待、停顿
 → OneBot HTTP 发送
```

[brain.js](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/brain.js) 请求 `/chat/completions`，请求体只有 model/messages/temperature/stream，没有 tools、tool_calls 分发、MCP 客户端或多步行动循环。`Brain.remember()` 虽有「对应 AI remember 工具」注释，实际只是一个方法，入口没有注册给模型。

[humanize.js](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/humanize.js) 确实按字数计算输入等待、按标点/换行切分、随机条间停顿，凌晨 2–7 点变慢；默认最多四条。它改善说话节奏，不产生主动动机。

### phone-mcp 是工具服务器，宿主才是大脑

[phone-mcp.js](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/phone-mcp/src/phone-mcp.js) 使用 stdio MCP 注册工具，以 `execFile` 调 ADB，返回文字或图片；工具包括 UI dump、点击、滑动、输入、按键、启动、截图、录屏、宏。文件还混有网易云 PC/CDP、QQ 空间 SnowLuma HTTP 能力，不能把所有工具都当成 Android UI 操作。

```text
有工具调用能力的宿主（例如 DSH）
 → MCP tool handler → ADB → 工具结果
 → 宿主重新观察、决定下一步
```

两个包能一起用，但在已读 companion 入口中没有把两者连接成这个循环。

### 完整故事的外部生态

[安装器](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/tools/安装.bat) 下载的是 `Derpyu520/qq-bridge` main ZIP，而不是启动 companion 包。[外部 bridge.js](https://github.com/Derpyu520/qq-bridge/blob/main/src/bridge.js) 明确展示 QQ → SnowLuma → DSH `session.prompt`，DSH 事件流 → QQ 的架构；读到的实现包含角色卡热注入、会话队列、发送工具事件关联、proactive 配置。它比轻量 companion 丰富，但属于另一个仓库，且本次读取被截断，不把配置等同完整验证。

## 二、主动性闭环：实现与宣传的分界

| 能力 | 已读源码/文档证据 | 结论 |
|---|---|---|
| 收消息后决定开口 | Waker 的 @、昵称、问题、关键词、指定人、概率 | 已实现的事件反应 |
| 没消息也主动找人 | companion 入口只有消息回调与合并定时器 | 此入口未实现独立主动调度 |
| 45–110 分钟检查、安静 15 分钟、概率 0.35 | 官方进阶教程 | 作者个人配置建议，不是 companion 默认实现 |
| 外部桥接主动参数 | bridge 源码中确有 proactive 配置 | 外部生态存在相应设计；本次没有完整验证调用链 |
| 自主日记、印象更新、图库挑选 | 进阶教程给出工具及使用思路 | 体验方向可迁移，不能冒充轻量包完整功能 |
| 自主手机活动 | phone-mcp 能执行动作 | 目标选择与下一次唤醒依赖宿主 |

来源：[wake.js](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/wake.js)、[index.js](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/index.js)、[官方进阶教程](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/docs/小黑盒/07-进阶版.txt)、[外部 bridge.js](https://github.com/Derpyu520/qq-bridge/blob/main/src/bridge.js)。

Waker 的概率是在收到消息时抽签，不是后台心跳。`wake()` 更新次数和时间；`isDiving()` 虽存在，`shouldWake()` 没调用它，不能从字段名推导完整睡眠逻辑。

适合本项目的闭环：

```text
时间 / 新消息 / 未完成约定 / 自己刚经历的事
 → 回忆我是谁、对方是谁、最近发生什么
 → 选择继续玩 / 写日记 / 分享发现 / 暂时不做事
 → 一个短目标
 → Android 观察—行动—再观察
 → 确认实际结果
 → 更新经历、待续话题和下一次考虑时间
```

重点是「让她自己挑」，不是定时发送随机问候。日记也不该变成必须每天写的工作汇报；这正是进阶教程最值得借鉴的原则。

## 三、记忆、人格与关系

### 人物账本确实实现，但不是自动记忆提取系统

[memory.js](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/memory.js) 按 userId（QQ 号）保存 traits、facts、topics、pending、interactions、firstSeenAt、lastSeenAt。traits/facts/topics/pending 上限分别为 40/60/默认20/12；完全相同文本去重并移到最新。共享 JSONL 对话默认保留 400 轮，用近期片段注入模型。

实际限制：

- 自动流程主要把「输入前40字 → 输出前40字」存成 topic，不是语义摘要或事实提取。
- traits/facts/pending 有接口，但需要上层主动写；入口没有自动工具抽取链。
- 没有向量召回、矛盾修正、承诺完成状态、关系阶段等独立实现。
- Brain 排除当前会话的共享对话；handleTurn 又没有传独立 history。因此同会话回忆主要靠人物话题，不能当作完整近期聊天上下文。
- 生成回复时就写入记忆，真正发送发生在后面；dry-run、发送失败也可能留下「说过」的记录。
- 正常回合 remember 与 touch 都会加互动次数，不能拿计数当精确亲密度。

调用证据：[brain.js](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/brain.js)、[index.js](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/index.js)。

### 人格是角色卡与上下文，不是人格成长状态机

[role.js](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/role.js) 读取 Markdown 角色卡，五秒缓存；组装处境、人物记忆、近期对话、可选 selfNote、语言风格、角色正文和平台说明。lint 是关键词检查，帮助写角色卡，不验证人格一致性。selfNote 接口存在，但 Brain 当前没有传入。

它提供稳定身份和说话方式；没有证据支持轻量包具备自主人格演化系统。通用规则中弱化 AI 身份的写法不必照搬：自然聊天与诚实承认软件伙伴身份并不冲突。

### 关系是「持续熟悉感」，不是好感度表

真实载体是角色卡中的关系设定、对人的习惯事实、共同话题、未说完的事与互动次数；未见独立 relationship 模型。私人伙伴首先需要「你昨天那件事我记得」，不必先设计好感度仪表盘。

本项目应分清：对方明确说过的事实、模型自己的印象、共同经历、待续约定。不要把推测记成对方没说出口的真实心理。

## 四、QQ 的角色必须改变

上游 QQ 是收发通道：[transport-onebot.js](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/transport-onebot.js) 从事件获得 userId/groupId/messageId，通过 HTTP 发消息；空间工具也直接用 SnowLuma。

本项目 QQ 应只是伙伴会使用的 Android 应用：

```text
伙伴想分享一件事 → 打开 Android QQ → 找到固定联系人
 → 阅读可见消息 → 输入中文 → 点击发送 → 再看是否发出
```

不需要用 QQ 控制伙伴，也不需要为此引入 OneBot/qq-bridge。她可以玩过一个小游戏，想到共同话题，切到 QQ 说一句，再继续自己的事。

UI 没有天然稳定的 OneBot 身份：先固定一位联系人，认清聊天页面，不把同名昵称当同一个人；保存已看消息线索，不把屏幕旧消息反复处理。私人小玩具不必先做通用社交平台。

## 五、手机工具实现中可迁移的细节

以下均来自 [phone-mcp.js 实际源码](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/phone-mcp/src/phone-mcp.js)。

### 截图和结构观察

`phone_screenshot` 实际执行 screencap → pull → PNG；文件小于 4 MiB 时返回 base64 MCP image，不只是路径。`phone_dump` 提取文字/描述、可点击状态和中心坐标；`phone_tap_text` 按文字匹配再点击。结构优先、截图补足的方式适合 QQ。录屏通过 ffmpeg 抽帧，不代表理解声音。

### 中文输入

`phone_text` 对 ASCII 走 input text；中文检查 ADBKeyboard，没安装明确报错；随后启用/切换输入法、广播 ADB_INPUT_TEXT，再尝试切回。宏 text 分支另走 ensureIme，说明确有中文执行实现。

本项目已有 Portal 中文路径，应先验证它在 QQ 输入中文、emoji 和换行，不必替换成另一套输入法方案。[本项目说明](<../../README.md#L34-L36>)

### 宏是「技能记忆」的启发，不是可直接复制的可靠实现

宏支持保存/重放、最多200动作与200轮重复；但 actions schema 必填，playName 文案却说可不传；saveAs 保存后立即返回，不是保存并执行；部分动作不检查 adb 返回 ok。命名宏调用的 `log` 在读到的手机文件内未见定义；空间接口依赖 `loadSnowlumaToken`、`SNOWLUMA_HTTP`，视频依赖 `resolveImage`，也未见对应定义。这是静态阅读发现，没有实机验证。

适合迁移的是「如何打开某个聊天」「某个小游戏的短操作经验」，带前置页面与完成判断，不是长串盲坐标重放。

还应以执行代码而非注释为准：通用限流 Proxy 安装在很多工具注册之后，不能追溯包装旧 handler；评论常量是每十分钟2条、每天10条，而描述是1/3。这不是要求私人玩具增加复杂风控，只说明不宜原样复制并相信宣传效果。

## 六、对本项目的具体改变建议

### 已有基础：不必重做手机大脑

[Runtime](<../../src/runtime.ts#L22-L47>) 已有定时 tick、自主目标、观察、模型决策、行动后观察、休息和记忆更新。[类型](<../../src/types.ts#L15-L18>) 已有 episodic/semantic/procedural/interest/goal。当前更像自主手机操作员；下一步要让它成为一个持续生活的伙伴。

### 1. 每次醒来都是同一个伙伴

围绕现有 personality 组织轻量上下文：稳定身份/语气、近期生活、联系人关系、共同经历、待续线索。待续线索有 open/resolved 状态即可，不必先上向量数据库。

在 [决策提示词](<../../src/runtime.ts#L34-L37>) 注入这些清楚的小块，而不是只把最近25条记忆混在一起。利用已有 evidence/confidence，区分记得的事实与自己的猜测。

### 2. 主动生活和主动聊天分开

保留 tick 执行设备动作，另外持久化 nextConsiderAt、lastConversationAt、lastSharedAt。到时间让模型考虑想做什么，而不是默认去 QQ。

候选包括继续玩、探索感兴趣的内容、写一两句笔记、分享发现、再休息。随机间隔用来避免闹钟感，不要机械复制作者45–110分钟/0.35的个人配置。

### 3. 先做一个 Android QQ 小闭环

固定联系人 → 识别新消息 → 自己的语气回复 → 观察发送结果 → 写入共同经历。沿用 [现有动作类型](<../../src/types.ts#L6>) 与 controller，不必重造手机接口。

明确区分生成草稿、尝试发送、确实看到发送结果。不要像上游轻量入口那样在生成阶段就记成已发送；重复打开聊天也不重复回复旧消息。

### 4. 从操作流水变成生活经历

[当前执行后记忆](<../../src/runtime.ts#L21>) 主要是 tap、屏幕变化，应继续作为证据；另在目标结束或值得记时形成一两句经历，比如「我试了那个游戏，第二关节奏比较喜欢」「他说下周搬家，我想之后问问」。

[已有每日总结](<../../src/runtime.ts#L60-L64>) 是运行记录；伙伴日记是可选表达，不要只换标题。允许它读自己的近期笔记，让兴趣从真实经历缓慢改变。

### 5. 最后润色说话节奏

借鉴短句、分条、自然停顿，但 Android 输入本身就耗时，不必叠加很久的假打字等待。先做到接得上昨天，再考虑像不像真人打字。

### 私人玩具的验收场景

- 第一天你提到一个小兴趣，她记住并聊几句。
- 没有新命令时，她继续自己挑的手机活动。
- 遇到相关内容，她决定来 QQ 分享，也能选择现在不打扰。
- 第二天仍记得那件共同经历；已经聊完的事不重复催。
- 她的笔记里有真实经历和选择，而不是自动生成的工作报告。

这比「工具数量很多」或「每天定时发三条消息」更接近上游令人喜欢的体验。以上第六节为 `0.1.x` 阶段基于上游源码整理的改造建议快照（后续已在项目中逐步落地演进至当前 `0.8.0` 体系）。

## 官方来源索引

- [项目 README](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/README.md)
- [聊天入口](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/index.js)
- [模型与记忆调用](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/brain.js)
- [人物记忆](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/memory.js)
- [角色人格](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/role.js)
- [消息唤醒](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/wake.js)
- [发送节奏](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/humanize.js)
- [OneBot 适配](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/transport-onebot.js)
- [手机工具执行](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/phone-mcp/src/phone-mcp.js)
- [安装器与外部仓库指向](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/tools/安装.bat)
- [进阶体验教程](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/docs/小黑盒/07-进阶版.txt)
- [外部 qq-bridge（本次主文件读取被截断）](https://github.com/Derpyu520/qq-bridge/blob/main/src/bridge.js)

上述源码通过对应 raw.githubusercontent.com 官方 URL 实际读取，不是仅凭 README 推断。
