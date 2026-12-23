# Phone Life 记忆访问

本地 MCP 协议适配器用于向外部支持 MCP 的客户端暴露受控记忆读写接口。主应用须运行，可以保持暂停。

- **令牌与客户端管理**：后端提供完整的外部工具授权 RPC 与审计逻辑（原管理表单位于 `src/memory-maintenance.tsx` 的「记忆维护与工具访问 → 外部工具授权」，**当前该组件尚未挂载到主应用 6 页导航中**，如需在界面操作需先将其挂载或直接通过本机管理 RPC 创建/撤销客户端）。默认只读，写入和删除分别勾选授权；后端支持 `1–365` 天整数有效期（默认 7 天，原表单默认填 7 天），也可立即撤销。
- **启动入口与环境变量**：入口是 `node lib/memory-mcp.js`（或 `pnpm start:mcp`）。必填环境变量 `PHONE_LIFE_MEMORY_TOKEN`，可选 `PHONE_LIFE_MEMORY_URL`，默认 `http://127.0.0.1:19878`（仅允许本机 `127.0.0.1` / `localhost` / `[::1]` HTTP）。不自动修改 Codex 等外部客户端的全局配置。

| 权限 | MCP 工具 |
| --- | --- |
| read | `memory_search`、`memory_read`、`memory_list`、`memory_relations`、`memory_topics`、`memory_status` |
| write | `memory_write`、`memory_link_topic`、`memory_archive`、`memory_edit_note` |
| delete | `memory_delete` |

> 补充：后端 `/memory-api/` 路由表另包含 `memory-recover`（需 `write` 权限），用于恢复未完成检查点并重新同步 Markdown；该端点目前未注册为 MCP 工具，仅可通过带 `write` 令牌的本机 HTTP `/memory-api/memory-recover` 调用。

## 鉴权与写入约束

服务端按每次请求检查令牌权限、有效期和撤销状态并记录审计日志：

- **`memory_write`**：必填幂等 `operationId` 与 `reason`（依据）；非 `ADD` 操作（`UPDATE`、`CORRECT`、`REINFORCE`）强制校验当前 `expectedRevision`。
- **`memory_archive`**：强制要求幂等 `operationId` 与当前 `expectedRevision`。
- **`memory_delete`**：同时强制要求 `confirmed: true` 与当前 `expectedRevision`。
- **`memory_edit_note`**：Markdown 写入使用文件内容 SHA-256 校验值作 `expectedRevision` 乐观锁。
- **证据约束**：未经原始证据支持的 Agent 陈述降级保留为推测（`inference`），不能无新原始依据覆盖 `owner` 或独立确认事实，也不能把自己编辑的笔记当作用户事实。读取和检索不会提高事实可信度。

## 安全边界与删除范围

MCP 只是协议适配器，通过带 Bearer 令牌的本机 HTTP POST `/memory-api/<method>` 调用当前 Phone Life 服务。它不直接打开 SQLite 数据库、不拥有另一套记忆、不调用手机控制或决策接口。令牌格式为 `plm_` 前缀加 64 位十六进制随机串，服务端只存 SHA-256 哈希，创建时仅返回一次明文。授权边界针对 MCP / HTTP 令牌调用，不构成同一 Windows 用户下的操作系统沙箱；拥有本地文件和主应用控制权的进程仍能访问用户自己的数据。

归档保留正文、证据和历史。删除会清除所选原记忆、对应认知派生、版本、向量、关联及相关整理任务结果，也支持删除 `tip:` 节点（同步清除 `experienceTips` 对应项），并级联清理仅被该派生认知引用的 `manual:` 纠错来源节点；独立人工笔记、原始经历和历史备份不在单条记忆删除范围内。Markdown 同步失败保留 SQLite 提交及待同步状态（`memorySyncPending = true`），可后续恢复；外部或人工编辑冲突不会覆盖人工内容。

协议使用官方 `@modelcontextprotocol/sdk` 1.x 与 Zod，均为 MIT。参考项目 `codex-deepseek-starter`、`dsh-basic-memory-bridge` 的 MIT 设计，以及 Basic Memory 的主题索引思想；Basic Memory 本体为 AGPL-3.0，本实现没有复制、内嵌或链接其源码。
