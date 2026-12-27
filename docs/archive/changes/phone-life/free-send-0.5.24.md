# v0.5.24 — 自由模式发送贯通到 Python 实际点击

## 复现

时间线 2026-10-20T15:20:11Z：模型选择 send_chat，conversationId 没有对应持久会话；Runtime 自由模式跳过会话注册检查，但仍构造 expectedConversationTitle:''。Python _validate 仍沿用普通模式的非空标题前提，在任何手机发送点击前抛 INVALID_PARAMS。错误缺少派发元数据，被记作 DISPATCH_OUTCOME_UNKNOWN 并进入通用 error。

不是草稿输入失败、不是短期记忆问题。不能靠硬填 alice 或取消一处字符串校验解决：底下 _send 还需要标题、草稿、IME 和控件证明。

## 从动作到执行的改动

1. **模型动作与解析**：freeRoam 的 send_chat 可带 focus:{x,y} 或 nodeId；conversationId / expectedText 均是可选备注，不参与接收方许可或草稿证明。普通模式 parseAction 默认契约不变，仍需明确会话与草稿。坐标/控件只是操作位置，格式仍须可解读。
2. **Safety 与运行循环**：自由模式按真实屏幕边界检查发送位置，跳过标题/身份/草稿策略。相同应用内的语义页变化不再替自由发送提案加旧证明关卡；应用确实切换、设备不符或不可用仍是实际状态。everydayActions 等普通开关关闭时，自由模式仍能派发。
3. **Runtime.perform**：自由发送在访问会话注册表前走独立分支，不再找一个空标题凑参数。正常结果、没有按钮位置和不确定结果都作为实际结果返回，不落进“缺会话证明”异常。
4. **Node 控制器**：SemanticSendRequest 共享完整字段定义，freeRoam 只从配置取值，调用者无法用 request 自行覆盖配置；sendAttempted 明确映射为 dispatched，不用笼统 phase 猜是否点击。
5. **Python _send_free**：不调用 _initial/_context/_proof/_pre_dispatch/_send。显式坐标直接定位；显式节点按当前真实 bounds 转换；旧动作缺位置时，只选择当前页面唯一且有有效位置的可见“发送/send”控件，不选择 Switch、搜索、回车或任意猜测位置。无目标或多目标返回 needs-send-target，模型可按截图补 focus 或直接 tap。
6. **真实派发**：只有目标确定之后才设置 sendAttempted 并调用一次 c.execute(tap)。不输入 expectedText，不清空/全选，不调用键盘发送，不自动重试。命令确认只是点击返回，deliveryVerified 永远不由此变 true；回读失败也不抹掉已确认点击。实际输入法/网络/对端状态仍由她看结果判断。
7. **错误元数据**：纯 _validate 和设备序列号校验失败明确带 dispatched:false，经 Python response → Node RPC rejection → ExecutionProgress.fail 传递；真实 Controller.execute 的设备/解锁前检失败也带明确的未派发信息，不靠不完整的错误码名单猜。发送点击内的超时保持未知；点击前的设备/几何失败则不冒充可能已发送。不改历史错误记录。自由模式内部读控件/回读也携带当前应用的可信观察授权，不能对同一个发送目标出现“坐标能点、nodeId 却被旧应用策略挡住”的分叉。
8. **反馈与记忆**：可用截图模型时 send_chat 后采图；行动阶段仍写入连续记忆。未增加冷却、重复发送锁或替她做社交决定。

## 测试边界

新增 Python fake-controller 测试覆盖空/无标题画布、缺草稿/IME证明、新活动、显式坐标/节点、唯一发送标签、无目标/歧义、跨应用变化、越界、点击前读几何超时、点击后超时、回读失败、其它聊天应用、多行/缺省预期文字与普通模式回归。

新增 TS 测试通过实际 Runtime → Controller.semanticSend → Python response/dispatch/_send_free 的离线子进程 seam 验证：无注册会话/标题/预期文字仍点一次；不调用文字输入；未知旧 ID 可走真实发送控件；无目标记录 NOT_DISPATCHED 而不报标题异常；点击超时保留未知；普通开关不覆盖自由模式；请求旗标不能覆盖可信配置；正常模式纯校验错误有 not-dispatched 证据。

所有点击、草稿、设备均为 fixture。未实际发送消息，也不声称实机网络送达经过验证。安装后须完全退出 DSH（含托盘）再打开，避免旧宿主或已缓存的 Python 模块继续运行。
