# 私人手机伙伴：方向调整（0.1.9 历史归档）

> **历史归档提示**：本文记录 `0.1.9` DSH 插件阶段的体验方向调整。当前 `0.8.0` 独立应用已大幅超越该阶段：
> - 已脱离 DSH 宿主转为独立 Electron 桌面端 + 本地 HTTP 服务。
> - Android sidecar 现为 `0.9.0`（`versionCode 9`），无障碍服务已明确开启 `canRetrieveWindowContent="true"`、`canTakeScreenshot="true"` 与 `flagRetrieveInteractiveWindows`（不再是 0.1.9 时的 `canRetrieveWindowContent=false` 仅手势模式），并扩展了本地 Socket 观察、硬件 H.264 帧流、可选输入法、通知监听与连续内录。详情见 [android/voice-bridge/README.md](../../android/voice-bridge/README.md) 与根目录 [README.md](../../README.md)。

用户当时明确：这是自己用的小玩具，不是对外产品。参照 ai-companion-kit 的伙伴体验，通过真实 Android 使用 QQ，不走 QQ 网关。暂停以发布验收/审批为主要推进内容。

## 体验目标

一个持续存在的伙伴：有可编辑角色卡，记得人和共同经历，自己形成兴趣、写短日记、选择手机活动；没有用户指令也可以继续生活，想分享时打开 QQ 找用户。不是每隔固定时间发日报，也不是收到任何文字都机械回复。

## 已读代码与含义

- [Brain](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/brain.js)：将角色、按人记忆、跨场合近期对话和当前处境组合。reply本身是文本completion，未挂工具调用。
- [Memory](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/memory.js)：以人ID保存 traits/facts/topics/pending，JSONL共享对话流；自动reply主要存topic截断，不等于自动提炼全部事实。
- [Role](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/role.js)：独立角色卡+记忆+处境。借鉴自然短句、非客服口吻，不照搬隐藏AI身份规则。
- [Waker](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/wake.js)：场合、提及、熟人、潜水和合并消息。
- [Humanizer](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/packages/companion/src/humanize.js)：分句、打字等待、随机间隔，不是随机生成固定台词。
- [进阶教程](https://github.com/pinganbbOvO/ai-companion-kit/blob/main/docs/小黑盒/07-进阶版.txt)：自主日记、印象更新、个人收藏、时间感；45–110分钟随机主动检查、15分钟空闲、0.35概率是参考，不是每轮强制发言。
- [实际桥接生态](https://github.com/Derpyu520/qq-bridge)：安装器引入的另一个项目；DSH agent与工具闭环、reserved2自主读消息/发言。不能把companion简化入口当成全部体验。

## 本轮上游生态核对

- 纠正前轮错误归因：实际读取 [pinganbbOvO/ai-companion-kit README](https://raw.githubusercontent.com/pinganbbOvO/ai-companion-kit/main/README.md) 和 [Brain](https://raw.githubusercontent.com/pinganbbOvO/ai-companion-kit/main/packages/companion/src/brain.js) 均返回 HTTP 200，并非不存在。Brain 组合角色卡、按人记忆、跨会话近期对话与当前处境；它调用 completion 后记录经历。前轮不相关仓库的 404 不能作为本仓库状态证据。
- [Derpyu520/qq-bridge](https://github.com/Derpyu520/qq-bridge) 通过 OneBot v11 与 DSH 会话连接；角色卡和行为/工具 preset 分开，`reserved2` 支持延迟回应、wake trigger、未读状态与按会话待续主题。上游 impression 是会话/名字范围；跨会话稳定 UID 记忆主要见于 downstream `qq-bridge-plus`，须标注 fork，不能冒充上游能力。
- 实际 [packages/phone-mcp README](https://raw.githubusercontent.com/pinganbbOvO/ai-companion-kit/main/packages/phone-mcp/README.md) 也返回 HTTP 200：这是仓库自己的 Node ADB/MCP 实现，含截图、控件、坐标、中文输入、宏、录屏/视频帧以及音乐/QQ空间适配。它不是 hao-cyber 项目。Phone Life 借鉴其截图自绘界面操作与完整 ADB 动作能力，不引入独立聊天脑；连续触摸路径由本项目 Android AccessibilityService 执行。

## 本项目要改变什么

1. 现有personality字符串升级成可独立维护的角色卡；运行上下文加入时间、近期心事、日记、熟人账本、跨活动经历。
2. 保留单一决策脑，不另起一个聊天AI覆盖手机AI。观察、聊天、游玩、记忆是同一个角色的连续经历。
3. 按人记忆与普通世界知识分开。QQ昵称不能直接当稳定唯一身份；只能记录真实看到或用户明确提供的关系，不捏造聊天历史。
4. 自主唤醒是“有机会想想现在想做什么”，不是固定任务菜单。可以探索、回复、主动分享，也可以休息或沉默。
5. 通过手机QQ会话列表和实际聊天UI收发，观察水位/已处理内容避免反复回复，断线后先补看而非重放发送。
6. 普通已授权应用导航/滚动/聊天不再逐动作审批；把高频动作从当前关键词白名单束缚中解放出来。保留暂停、预算及少数明显不可逆边界，但不以它们定义伙伴体验。
7. 优先打通中文输入、视觉观察、QQ真实收发，再补花哨界面和打包；不把单元测试数量作为伙伴活起来的证明。
8. 已授权普通应用现在允许日常滑动、可验证编辑框中的自然文本和普通可点击节点；明显风险词、密码节点、敏感应用、跨应用控件仍进入人工边界。此策略是私人伙伴体验的实际改变，不再把所有滑动和非搜索输入都归为审批。

## 当前真实差距

截至 0.1.9 源码，已有持久目标、日记/记忆/人物账本、QQ/微信消息水位、后台tick、自主目标和普通聊天UI动作；已获用户许可的离线WeChat/QQ连续性夹具通过 2/2。普通已授权应用的日常滑动、连续多点路径、可验证编辑框输入和普通可点击节点不再逐动作审批；连续路径通过本项目的 Android AccessibilityService 执行，需用户在手机系统设置中手动启用一次。支付仍按管理页设置逐笔审批。新的连续路径尚未在真机验证，整体机制也还没有在长期真机生活中证明有效；真实模型供应商与账号可用性也未验证，不能把离线结果说成伙伴已自主生活。

0.1.9 历史源码快照说明：当时 Android sidecar 仅含前台单次端侧听写/离线 TTS 和 `canRetrieveWindowContent=false` 的手势无障碍服务，经 DSH 设置页安装；**该描述仅反映 0.1.9 历史状态，已被当前 0.8.0 独立应用与 Android 0.9.0 桥接取代**。
