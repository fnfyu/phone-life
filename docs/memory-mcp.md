# Phone Life 记忆访问

在「联想与认知 → 记忆维护与工具访问 → 外部工具授权」创建客户端。默认只读；写入和删除分别勾选授权，令牌七天后过期，也可立即撤销。主应用须运行，可以保持暂停。

界面生成适合支持本地 MCP 的客户端使用的配置，入口是 `node lib/memory-mcp.js`。必填环境变量 `PHONE_LIFE_MEMORY_TOKEN`，可选 `PHONE_LIFE_MEMORY_URL`，默认 `http://127.0.0.1:19878`。不需要安装 DSH、Basic Memory 或 Obsidian，也不自动修改 Codex 等客户端的全局配置。

| 权限 | 工具 |
| --- | --- |
| read | memory_search、memory_read、memory_list、memory_relations、memory_topics、memory_status |
| write | memory_write、memory_link_topic、memory_archive、memory_edit_note |
| delete | memory_delete |

服务端按每次请求检查权限、有效期和撤销状态。写入须给出幂等 operationId 与依据；UPDATE、CORRECT、REINFORCE 和归档须提供当前 expectedRevision。Markdown 写入使用文件校验值作版本锁。删除还需要 confirmed=true。未经原始证据支持的 Agent 陈述保留为推测，不能把自己编辑的笔记当作用户事实。读取和检索不会提高事实可信度。

MCP 只是协议适配器，通过带令牌的本地 `/memory-api/` 调用当前 Phone Life 服务。它不打开数据库、不拥有另一套记忆、不调用手机控制或决策接口。令牌只存 SHA-256；创建时仅返回一次明文。授权边界针对 MCP 调用，不构成同一 Windows 用户下的操作系统沙箱；拥有本地文件和主应用控制权的进程仍能访问用户自己的数据。

归档保留正文、证据和历史。删除会清除所选原记忆、对应认知派生、版本、向量、关联及相关整理任务结果；独立人工笔记、原始经历和历史备份不在单条记忆删除范围内。Markdown 同步失败保留 SQLite 提交及待同步状态，可在界面恢复；外部编辑冲突不会覆盖人工内容。

协议使用官方 `@modelcontextprotocol/sdk` 1.x 与 Zod，均为 MIT。参考项目 codex-deepseek-starter、dsh-basic-memory-bridge 的 MIT 设计，以及 Basic Memory 的主题索引思想；Basic Memory 本体为 AGPL-3.0，本实现没有复制、内嵌或链接其源码。
