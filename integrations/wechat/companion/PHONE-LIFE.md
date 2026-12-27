# Phone Life 严格微信 companion（面向 DSH 宿主的遗留替换包）

> **现行架构说明**：自 `0.8.0` 起，独立版 Phone Life 已完全移除 DSH / Cordis 依赖，**不再通过 `wechatStrictRecipients` 或宿主 `send_wechat` 发送微信消息**（独立版直接通过手机微信 App 界面交互，且启动时主动清除旧版 `notificationAuthorized` / `notificationRecipient` 字段）。本目录作为面向 DSH 宿主的独立严格替换包保留，其离线测试仍可通过 `pnpm test:wechat` 运行。

## 已核实事实 / 可行性

只读调查本机发布包 `dsh-wechat@0.9.6` 的 README、package、LICENSE 和 dist 源码；**未读取任何用户 state.json、token、配置**。上游 MIT 允许保留通知后复制/修改/分发。已保留完整发布 JavaScript 源码（非空 stub）、声明、source map、二维码 vendor、客户端和 license；本机发布物没有 TypeScript src，不声称含原仓库 TS 开发源码。

- `dist/index.js` 用宿主 `tools.register` 注册 `send_wechat`，execute 调用同一 bridge 的 `handleSendWeChat(exec.agent.id,args)`。
- `bridge.userForAgent` 的真实事实为 `StateStore` 中 `user.sessionId === agentId`，而 `resolveUserForAgent` 原行为未绑定回退第一人。工具不能接收任意用户 ID 直接发送。
- `deliverOutbound` 保留 serialized FIFO、文本分段、媒体加密上传、真实 iLink 返回码识别、窗口预算、持久化和 `/next` 恢复。`ok:true, queued` **不是已送达**。
- 已实现可分发替换构建，不改 DSHcore、不在当前已安装目录写入、不自动安装；保留相同包名/bundle id，避免两个插件同时长轮询和重复发送。

## 严格接口

```json
{"text":"提醒内容","expected_recipient_id":"真实微信userId","strict_bound":true}
```

所有 `send_wechat` 现在强制 `strict_bound:true` 和非空 `expected_recipient_id`。必须恰好一个现有真实绑定满足调用 session（exec.agent.id）和期望微信 userId，同时 active peer 不冲突；missing/false/unbound/mismatch/ambiguous 全拒绝，不隐式 fallback。**这是有意破坏旧工具参数兼容**，旧 agent 不传 flags 将报错。上游自动回复、原生命令、审批/提问、登录、设置界面保留；该补丁的严格保证针对工具推送，不宣称改变所有上游跨会话通知策略。

插件用 `@deepseek-ai/cordis` 公共 `Service` 注册生命周期管理的 `ctx.get('wechatStrictRecipients')`，接口：

```js
{ version: 1, toolName: 'send_wechat', bindings(agentId): [{recipientId, sessionId}] }
```

仅返回绑定 metadata，无 token、无发送函数、无 bind 函数。Phone Life 必须经原 tool pipeline 执行（含已有审计/权限），不能绕过执行器直接发网关。设置期望 ID 不会创造绑定。用户须在微信 `/session list`、`/session switch <编号>` 切到目标提醒 anchor session，确认 `/session status` 的完整 session id；切走后提醒拒绝，不跟随回退首用户。若 GUI 新建专用 anchor，它必须在微信真实绑定后才能用。

## 原子验证范围

入口捕获 immutable guard；每段出站在串行队列内复验，文件读取 await 后复验，最终 iLink sendmessage 每一次 fetch（含重试）前同步复验，没有 await 间隙。媒体获取上传URL也每次重试复验，CDN 上传前检查、最终发消息前再检查。队列保留 guard 并通过 StateStore normalization 持久化；恢复/flush 不匹配的工具项丢弃而不重新选人。无法撤回已发出的 HTTP；不是跨进程或微信服务端事务，不提供 exactly-once，遵循上游 at-least-once 崩溃语义。工具 execute 将 exec.signal 传入 bridge；入口、串行排队、文件读取后、每次 HTTP retry 均检查取消。真实请求把外部 abortSignal 监听融合到现有 timeout AbortController（不会覆盖超时）；abort 不再伪报 sendmessage 成功。取消无法撤回已发 HTTP。持久化入队是在无 await 间隙中检查后接管：返回 queued ack 起归 bridge 所有，后续 RPC/turn signal abort **不撤销**已接管持久项，但真实绑定继续在每次恢复/发送时复验；调用前或未接管前取消拒绝。保留的 source maps/声明是上游原发布物，补丁以修改后的 JavaScript 源文件为准，调试映射不代表补丁重新编译后的 TS。

## 文件与构建

- `vendor/dsh-wechat-0.9.6/` 是未经修改的完整已发布 dist 源码 + MIT LICENSE + 上游文档/package/bundle；SHA256.json 对每个 dist 文件记录哈希。
- `companion/` 是修改后的可分发包，入口 `dist/index.js`，包名 `dsh-wechat`、版本 `0.9.6-phone-life.1`。
- `build-companion.py` 可从环境变量 `DSH_WECHAT_UPSTREAM`（默认回退本机 `~/.dsh/profiles/desktop/node_modules/dsh-wechat`）复制已审计的发布源码再应用精确补丁，仅在此目录输出（无本机 DSH 环境时需显式设置 `DSH_WECHAT_UPSTREAM`）。它不安装插件、不读取用户数据、不执行真实网络。
- `strict-recipient.js` 是新增严格模块，构建复制到 companion。
- `tests/strict.test.mjs` 运行真正 bridge 方法和 HTTP pipeline，但 `fetch` 永远替换为离线假响应，不构造 bridge、不触发登录/monitor，不打开真实用户 state/token。

运行 `python integrations/wechat/build-companion.py`、`node --test integrations/wechat/tests/*.test.mjs`。

额外安装依赖准确为 **@deepseek-ai/cordis ~4.0.4**（peerDependencies；开发同版本 devDependency）。上游 host 运行时原先零 npm 依赖，本补丁为公开 Service 增加这一项。React require 是上游预构建 Web 客户端的宿主注入外部依赖，不额外安装 React。二维码库已在 vendor 内，Node >=20，DSH >=0.1.5-rc.1；不需要 TypeScript/Vitest/qrcode-generator 构建此发布 JS 补丁。测试仅 Node built-in。

## 用户明确批准后的安装替换（目录中已生成 `.tgz` 产物，宿主机安装需用户手动执行）

1. 停止当前 profile 的 DSH；手动备份用户拥有的插件配置/数据（本次代理不读取）。确认愿意替换现有 `dsh-wechat`，不是并行添加第二插件。
2. 目录中已包含构建好的 `dsh-wechat-0.9.6-phone-life.1.tgz`；如需重新打包，可在 `companion` 运行 `npm pack --ignore-scripts` 并检查 tarball 包含 `dist`、`resources`、`README`、`LICENSE`、`cordis.patch.yml`。
3. 用户用已安装 DSH CLI 的合法插件管理命令在目标 profile 安装该本地 tarball：`dsh plugin --profile desktop add <absolute-path-to-tgz>`。Desktop 必须使用安装目录的 `resources/runtime/cli/bin/dsh.cmd`；普通 npm/npx CLI 不允许管理保留的 desktop profile，不能作为替代。非 Desktop 自建 profile 才使用对应 CLI。保证只存在一个 dsh-wechat bundle。
4. 若目标 DSH 插件 CLI不接受本地 tarball，**停止，不直接改 node_modules**；由用户在 profile 目录通过受支持 pnpm 本地包依赖替换，并按 DSH 文档确认 bundle 注册。不要偷偷修改宿主。
5. 重启现有 DSH，刷新同一 GUI，检查公共 capability metadata 和工具 schema；用真实微信 `/session switch` 绑定专用 session。
6. 仅用户后续明确批准时才实际发送一次受控提醒，验证真实递送、限流和媒体；本次**真实发送仍未验证**。

升级上游须重新审计版本/源码/许可，不能对未审计新版自动应用补丁。回滚需用户主动恢复原 `dsh-wechat@0.9.6`，注意原版又会恢复 fallback 行为。
