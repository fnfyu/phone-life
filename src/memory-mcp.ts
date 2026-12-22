import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { pathToFileURL } from 'node:url';

/** Protocol adapter only: the running Phone Life process owns all data and authorizes every call. */
export async function startMemoryMcp() {
  const base = new URL(process.env.PHONE_LIFE_MEMORY_URL ?? 'http://127.0.0.1:19878'),
    token = process.env.PHONE_LIFE_MEMORY_TOKEN;
  if (
    base.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash
  )
    throw Error('MCP只连接本机Phone Life地址');
  if (!token) throw Error('请在Phone Life记忆管理中创建授权，并设置PHONE_LIFE_MEMORY_TOKEN');
  const request = async (method: string, payload: unknown = {}, signal?: AbortSignal) => {
    const response = await fetch(new URL('/memory-api/' + method, base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(payload),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(120000)])
        : AbortSignal.timeout(120000),
    });
    const result = await response.json();
    if (!response.ok || result.ok !== true) throw Error(result.error?.message ?? '记忆访问失败');
    return result.value;
  };
  const capabilities = await request('memory-capabilities');
  if (capabilities.application !== 'phone-life') throw Error('目标不是Phone Life');
  const server = new McpServer({ name: 'phone-life-memory', version: '0.8.0' });
  const register = (
    name: string,
    description: string,
    method: string,
    schema: z.ZodObject<any>,
    permission: 'read' | 'write' | 'delete',
  ) => {
    if (!capabilities.scopes.includes(permission)) return;
    server.registerTool(
      name,
      {
        description,
        inputSchema: schema,
        annotations: {
          readOnlyHint: permission === 'read',
          destructiveHint: permission === 'delete',
          idempotentHint: permission === 'read' || method === 'memory-write',
          openWorldHint: false,
        },
      },
      async (input, extra) => {
        try {
          const value = await request(method, input, extra.signal);
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(value) }],
            structuredContent:
              typeof value === 'object' && !Array.isArray(value) && value !== null
                ? value
                : { result: value },
          };
        } catch (error) {
          return {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text: error instanceof Error ? error.message : String(error),
              },
            ],
          };
        }
      },
    );
  };
  const identifier = z.string().min(1).max(300),
    revision = z.number().int().positive();
  register(
    'memory_search',
    '检索同一份Phone Life记忆；不调用手机或云端模型。',
    'memory-search',
    z.object({ query: z.string().max(1000), limit: z.number().int().min(1).max(20).optional() }),
    'read',
  );
  register(
    'memory_read',
    '读取记忆正文、来源证据与修订历史。notebook:路径可读取原有Markdown；分页不会删除任何内容。',
    'memory-read',
    z.object({
      id: identifier,
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    'read',
  );
  register(
    'memory_relations',
    '查看一条记忆或主题的双向关联与来源引用。',
    'memory-relations',
    z.object({ id: identifier, includeHistory: z.boolean().optional() }),
    'read',
  );
  register(
    'memory_topics',
    '列出有来源的主题、地点、活动与知识索引。',
    'memory-topics',
    z.object({}),
    'read',
  );
  register(
    'memory_list',
    '按类型、发生或记录时间和归档状态浏览长期记忆。',
    'memory-list',
    z.object({
      query: z.string().max(500).optional(),
      type: z.enum(['episodic', 'semantic', 'procedural', 'interest', 'goal']).optional(),
      status: z.enum(['active', 'archived', 'all']).optional(),
      from: z.string().optional(),
      to: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().nonnegative().optional(),
    }),
    'read',
  );
  register(
    'memory_status',
    '查看记忆整理检查点、同步状态和性能统计。',
    'memory-metrics',
    z.object({}),
    'read',
  );
  register(
    'memory_write',
    '按ADD、UPDATE、CORRECT或REINFORCE维护记忆。更新必须带当前修订号与幂等操作ID；Agent陈述不会自动成为用户事实。',
    'memory-write',
    z.object({
      action: z.enum(['ADD', 'UPDATE', 'CORRECT', 'REINFORCE']),
      id: identifier.optional(),
      type: z.enum(['episodic', 'semantic', 'procedural', 'interest', 'goal']).optional(),
      content: z.string().max(3000).optional(),
      expectedRevision: revision.optional(),
      importance: z.number().min(0).max(1).optional(),
      confidence: z.number().min(0).max(1).optional(),
      occurredAt: z.string().nullable().optional(),
      subject: z.string().max(160).optional(),
      predicate: z.string().max(160).optional(),
      reason: z.string().min(1).max(2000),
      sources: z.array(identifier).max(12).optional(),
      operationId: identifier,
    }),
    'write',
  );
  register(
    'memory_link_topic',
    '为已有记忆建立有来源的主题索引，不推断人物身份。',
    'memory-topic-link',
    z.object({
      title: z.string().min(1).max(80),
      category: z.enum(['topic', 'place', 'activity', 'knowledge']).optional(),
      sources: z.array(identifier).min(1).max(24),
    }),
    'write',
  );
  register(
    'memory_archive',
    '归档或恢复指定记忆，不删除原文或历史。',
    'memory-archive',
    z.object({
      id: identifier,
      archived: z.boolean(),
      expectedRevision: revision,
      operationId: identifier,
      reason: z.string().max(500).optional(),
    }),
    'write',
  );
  register(
    'memory_edit_note',
    '按当前校验值修改现有Markdown，冲突时保留人工内容。',
    'memory-note-save',
    z.object({
      path: z.string().max(500),
      content: z.string().max(1048576),
      expectedRevision: z.string().max(128),
    }),
    'write',
  );
  register(
    'memory_delete',
    '真正删除指定记忆及其受影响派生，必须明确确认；不删除独立人工笔记或历史备份。',
    'memory-delete',
    z.object({ id: identifier, expectedRevision: revision, confirmed: z.literal(true) }),
    'delete',
  );
  await server.connect(new StdioServerTransport());
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  void startMemoryMcp().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
