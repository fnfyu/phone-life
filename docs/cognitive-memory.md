# Phone Life 认知记忆使用与维护

这是一套已接入同一个 Runtime 决策脑的功能性记忆与演进机制，不是第二个手机控制脑，也不训练日常对话模型权重，不声称复制人类的意识或生物大脑。

## 使用入口

- **记忆星图（主导航 `cognition`）**：当前主界面已整合交互式 Cytoscape 记忆星图（`MemoryGraph`）、智能演进与世界模型校准面板（`IntelligenceEvolutionPanel`）以及「认知与技能演进实验室」（`AgiEvolutionStudio`，覆盖 L1 核心记忆块、双时间事实、活体技能、夜间做梦复盘、视觉记忆相册、App 界面状态图与长期评测）。
- **设置 → 权限与社交 → 高级感知、声音与认知引擎配置**：控制「启用本地语义联想与记忆星图整理」（`cognition.enabled`）、本地 Python/模型路径、每轮索引条数、额外整理次数、自动整理间隔和上下文字符额度。配置类型另包含 `cognition.memoryAgentEnabled` 与 `cognition.autonomousSelfIteration`（当前未在设置界面暴露开关，需通过配置文件调整）。
- **长期记忆（主导航 `notebook`）**：Markdown 笔记仍由原编辑器管理。人工修改的笔记不会被生成器覆盖；认知纠错不修改原始笔记、命令或手机操作结果。
- **认知检查与外部 MCP 维护接口**：原未挂载的旧版面板（`src/cognition-panel.tsx`、`src/memory-maintenance.tsx`）已从仓库移除；后端认知检查、人工纠错/遗忘、长期记忆维护与外部 MCP 客户端 Token 创建/撤销 RPC 仍完整保留。外部访问接口详见 [本地 MCP](memory-mcp.md)。

新安装默认关闭认知层（`cognition.enabled = false`）。启用必须有本地依赖与真实模型。开关为开启不代表模型已加载；以 `embedding.state`、`modelKey`、待处理数和检索 `mode` 的实际回执为准。模型失效时明确显示关键词降级，不产生假向量，也不阻止已授权的普通手机决策。

## 原始经历与认知的区别

经历可以是命令提案、提交、派发尝试、命令确认、界面读到或实际核验。`ExecutionStage` 区分 6 种状态：

- `NOT_DISPATCHED`：没有派发。
- `SUBMITTED`：自由模式下动作已提交但未收到最终回执。
- `DISPATCH_OUTCOME_UNKNOWN`：可能已执行，未得到确认。
- `ACKNOWLEDGED`：自由模式下命令已收到回执。
- `ACKNOWLEDGED_OUTCOME_UNKNOWN`：命令返回了，不等于完成业务目的。
- `VERIFIED`：仅指相应动作在保存的核验范围内得到确认；界面变化仍不等于网络送达/对方已读。

认知节点另标记 `sourceKind`、`grounding`、置信度、来源 ID 与版本。旧数据库无法恢复的来源版本标成未知，不拿现在的原文冒充当时的证据。模型总结保持推断/摘要身份，检索次数、相似度和联想传播不会提高事实可信度。

## 运行闭环与后台维护流水线

1. **来源编码**：从长期记忆、原始日记、人物账本、已验证经验、实用窍门（`tip:*`）、人工笔记和连续经历档案编码来源；按新颖性、目标、重要性、实际参与和情绪/评价文字线索安排整理优先级。文字线索不是“真实情绪体验”的证明。
2. **混合召回与灵感火花**：本地向量、关键词/中文二元组、分类型时间衰减、重要性、当前场景和最多 2 跳（`visited < 48`）有界关联传播共同召回；`CognitiveMemory` 维护按版本号失效的节点/向量/访问增量缓存并自动裁剪过期 `cognitive_queue` 片段；同一应用 25 秒内查询词项 Jaccard 重叠 ≥0.38 时直接复用上次查询向量。另有只读跨语境联想火花 `serendipitousRecall()`，由当前屏幕文本触发、不增加激活次数。提示词按字符预算取多类记忆，不加载整个档案。
3. **决策引用与附带提案**：同一个决策脑看到为什么想起、来源状态、当前兴趣与可选建议，自主决定下一步。`memoryUsed` 仅记录模型声明引用并标为 `model-declared; not causal proof`。本轮回复可附带 `cognition` 提案，不额外消耗整理额度；无效提案记为 `cognitive-proposal-rejected`，不成为手机操作许可或阻碍。
4. **10 阶段协作可让出后台流水线（`RuntimeCognitionMaintenance`）**：运行态空闲或跨日时按序推进（手动暂停时不自动运行；人工反思 `cognitionReflect` 独立运行且不改变暂停状态），涵盖：
   - 认知向量补建与巩固（默认至少 6 条待整理来源、间隔 30 分钟、每天至多 24 次额外认知整理，受全局预算约束）；
   - 日终回顾（`day`）、旧经历压缩（`episodes`）、程序性复盘（`experience`）与自我演化反思（`self`），上述任务统一复用 SQLite `cognitive_reflections` 任务表持久化快照与检查点；
   - `asyncSlowMind`：连续快手行动后的慢思考复盘，可写入核心记忆块、双时间事实、活体技能与日记；
   - `reviewRecentFailures`：失败尝试与失效窍门的避坑复盘；
   - `analyzeSystemPainPoints`：系统痛点挖掘与代码自迭代提案；
   - `dreamCycle`：夜间做梦与反事实复盘；
   - `worldFeeds`：外部世界感知源刷新。
5. **旧经历压缩归档方式**：`mergeEpisodes()` 不再删除 `memories` 原记录，而是将已压缩记录 ID 写入独立辅表 `memory_archive` 供旧经历查询跳过（原 `memories` 表中的 `status` 字段保持 `'active'`，区别于手动归档的 `'archived'`）。

额外整理的额度为零时，不调用额外整理模型；主决策已经产生的附带提案仍按主决策自己的预算处理。语义索引是本地计算，按每轮条数与总字符数分批，不消耗远程 embedding 配额。

## 扩展认知与演进子系统

除基础 E5 认知图外，现行系统还包含以下已接入 Runtime / RPC 的扩展子系统：

- **三阶段只读记忆查证员（`MemoryAgent`，`src/memory-agent.ts`）**：维护独立表 `memory_agent_stats` / `memory_agent_runs`，通过本地预筛 → 轻量模型复核（支持二次改写查询）→ 原库原文水合，单轮最多注入 2 条 `verifiedRecalls`；支持异步补查交接、高置信线索或模型超时时的零 LLM 本地快召回（`allowLocalFastRecall` / `quickLocalRecall`），以及模型主动发出 `{kind:'recall', query}` 动作查旧账。当 `cognition.enabled` 开启且未显式设 `memoryAgentEnabled = false` 时，配置了摘要模型或有聊天新消息时自动启用。
- **5 合 1 认知与技能演进引擎（`AgiCognitionEngine`，`src/agi-cognition.ts`）**：持久化并在「记忆星图」页展示 L1 核心记忆块（`core_memory_blocks`，4 个槽位 `about_owner`/`current_obsessions`/`active_projects`/`self_notes`）、活体技能包（`living_skills`，含 L1 软技能与 L2 肌肉记忆宏）、双时间线事实图谱（`bitemporal_facts`，`validFrom`/`validTo`/`supersededBy`）、夜间做梦与反事实复盘（`dream_logs`）及个人长期基准评测（`eval_runs`）。
  - **L1 软技能与跨应用迁移**：自然语言攻略与探索技巧按当前应用、画面上下文与目标语义召回；支持同类应用间以假设形式迁移（`fromPackage` / `fromApp`），应用特有或手势冲突的习惯保留在具体包名下。非敏感 QQ/微信教学对话经 `asyncSlowMind` 由伙伴自主沉淀实用窍门；历史误混入 `self_notes` 的具体 App UI 排障条目会幂等迁入 `living_skills`。
  - **L2 肌肉记忆宏（`run_skill`）**：参数化声明式语义步骤序列（`launch`、`tap_text`、`tap_and_type`、`scroll_until_text`、`scroll`、`key`、`wait`），本地执行无需逐轮往返模型；严格按应用绑定（同类应用不标为可执行，误标为 `*` 的具体应用宏会自动自愈还原）、禁止包含 `send_chat`/`voice_message`/`asset_share`/破坏性操作或固定像素坐标，每步做轻量断言（`expectPackage`/`expectText`），连续失败 2 次自动降级；并支持从重复出现的非聊天安全动作轨迹自动挖掘可执行宏。
- **视觉记忆相册（`VisualMemoryVault`，`src/visual-memory.ts`）**：独立表 `visual_memories`（上限 120 条 LRU，按 `imageSha256` 去重，屏蔽敏感/密码界面），复用同一本地 `multilingual-e5-small` 嵌入模型做视觉混合检索。
- **交互式记忆星图（`cognitive-graph.ts` / `MemoryGraph`）**：基于 Cytoscape 展示上限 400 节点 / 1600 边的关联图谱（含筛选、时间范围、历史视图与 `topic` 主题节点）。
- **App 界面状态地图（`UiStateGraph`，`src/ui-state-graph.ts`）**：记录各 App 页面状态节点（上限 260）与跳转边（上限 600）、变化率与卡点统计，并输入夜间做梦复盘。
- **智能演进与世界模型校准底座（`IntelligenceSubstrate`，`src/intelligence-substrate.ts`）**：计算预期与实际变化的惊奇度误差、行为多样性熵与记忆复用率，并支持脱敏 JSONL 轨迹导出。
- **自我演化策略本（`SelfEvolution`）与系统自迭代/零 Token 痛点反馈（`SelfIterationPipeline`）**：前者沉淀特质/策略规则/社交手账并支持版本回滚；后者默认不调用后台 LLM 生成盲目补丁，而是以零 LLM 成本本地聚类反复出现的手机摩擦痛点（14 天冷却去重）与伙伴心愿写入 `feedbackForOwner`，供伙伴在 QQ/微信自然提及（`ownerFeedbackReported`）。仅在显式开启 `cognition.autonomousSelfIteration` 时，才运行痛点挖掘、源码补丁起草与测试门禁校验/回滚（自动应用还要求 `freeRoam` 同时开启）。

## 来源变化与再巩固

- 每个新推断绑定实际引用的来源修订和内容指纹，历史证据显示当时的版本，而不是最新原文。
- 原文、来源性质或可信度发生实质变化时，当前依赖它的推断撤出自动召回，并连带检查下游；相关旧关联停用，过时建议不再推荐，兴趣只计算仍匹配的证据。
- 元数据刷新、重复提取或同内容重访不自动把事实变得更真。
- 人工更正需要当前修订号与理由；版本冲突时保留草稿，不静默覆盖人工认知。
- 同一对象/属性的不同理解保留矛盾与来源；明确人工修正可使旧理解退为历史。人物关联只使用既有结构化线索，不用语义相似度自动绑定账号。

## 兴趣、遗忘和经验

稳定兴趣需要至少三个独立正向参与日期（参与证据涵盖 `watch`、`listen_media`、`read_attachment` 等带 `participation === true` 的活动）、明确表达（`explicit`）与当前证据强度 `score >= 0.5`（90 天半衰期、负面 1.3× 权重）；同一天重复点击不会凑足天数。负面线索降低偏向，长期不接触会淡化。兴趣建议只是数据，不会直接创建强制手机动作、改角色卡或跳过主人配置。

记忆激活采用分类型时间衰减与有间隔的重访增强；旧记忆仍可能被强线索唤回。不同记忆之间的传播最多两跳、候选数量有界。程序性认知要引用实际核验过的操作来源；未知或未派发的输入不能冒充学会了某个成功方法。既有经验模块仍负责真正可复用方法的验证。

## 删除的准确范围

- 删除一条长期记忆记录时，先补齐尚未入图的摘要依赖，再清除原记录及其受影响的认知派生、相关向量、关系、修订和自动摘要；同时支持删除 `tip:` 节点（同步清除 `experienceTips` 对应项），遗忘派生认知时会级联清理仅被其引用的 `manual:` 纠错来源节点。
- 遗忘一个推断只删除该本地认知及相关派生，不冒充删除手机聊天、原始笔记或所有独立来源；同来源原文未变时，通过 `claim-signature:` 墓碑防止简单换 ID 重建。
- 人工编辑的独立笔记原件、其他独立来源、手机内容与历史备份不在单条记忆删除范围；不声称取证级磁盘擦除或抹除所有副本。
- 跨视图删除（目前主界面日记删除等）通过 `cognitionErasedIds` 通知记忆星图丢弃旧缓存。

## 本地语义模型

使用 [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small)，固定修订 `614241f622f53c4eeff9890bdc4f31cfecc418b3`，384 维，MIT 许可。安装器校验六个文件的 SHA-256 和大小，全部完成才发布 `memory-model.json`；470 MB 权重不放进应用安装包。

运行时只从本地 safetensors 加载（`local_files_only=True`、`trust_remote_code=False`），文本经本机 JSONL 子进程传给本地模型。采用 E5 的 `query: ` / `passage: ` 前缀、掩码均值池化、L2 归一化，`attn_implementation="eager"`，默认固定单线程 CPU `float32`（`torch.set_num_threads(1)`）以保障 Windows Torch 确定性；设置环境变量 `PHONE_LIFE_EMBED_CUDA=1` 时可按需启用 CUDA FP32 加速，异常时自动回退至单线程 CPU。

准备模型（不改数据库或运行配置；`setup-memory.ps1` 不读取 `PHONE_LIFE_PYTHON`，默认复用 `.venv-voice\Scripts\python.exe`）：

```powershell
.\scripts\setup-memory.ps1 -PythonPath 'C:\absolute\python.exe' -Smoke
# 无现成依赖时，明确创建隔离环境（.venv-memory）；不修改现有 voice 环境：
.\scripts\setup-memory.ps1 -PythonPath 'C:\absolute\python.exe' -CreateEnvironment -Smoke
```

配置路径后保存。运行期间空闲时自动补建有界批次，冷启动决策先用词法召回；更换模型修订不会混用旧向量。

## 验证与独立维护入口

关键测试见 [认知核心](../tests/cognitive-memory.test.ts)、[Runtime/RPC](../tests/runtime-cognition.test.ts) 和 [真实语义验收](../tests/cognitive-semantic-smoke.test.ts)。真实验收使用合成材料与临时数据库，不发送手机消息，也不把用户私有记忆写到报告里。

提供独立的本地维护入口（`lib/cognition.js` / `scripts/cognition-maintenance.mjs`），不导入 Android 控制器、模型路由、托管 LLM 或调度器。伙伴须处于暂停、无进行中动作和模型预留；它先备份数据库与笔记，`--preview` 只处理私有数据副本，`--enable` 才明确保存认知配置并补齐真实索引：

```powershell
node scripts/cognition-maintenance.mjs --preview --data 'C:\absolute\phone-life' --python 'C:\absolute\python.exe' --model 'C:\absolute\local-model' --report test-results/cognition-preview.json
node scripts/cognition-maintenance.mjs --enable --data 'C:\absolute\phone-life' --python 'C:\absolute\python.exe' --model 'C:\absolute\local-model' --report test-results/cognition-enable.json
```

更新前应先备份，更新后重启独立 Phone Life 服务（启动默认保持暂停）。MCP 连接复用该本机 HTTP 服务，不另建数据服务。
