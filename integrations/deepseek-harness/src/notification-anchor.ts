import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolExecutionInput, ToolRuntime } from '@deepseek-ai/dsh-tools';

// Structural public service contracts avoid installing a second host runtime.
type Agent = NonNullable<ToolExecutionInput['agent']>;
interface AgentHandle { agent: Agent; dispose(): Promise<void> }
interface AgentRegistry {
  create(options: { sessionId: Agent['session']['header']['id']; meta: { cwd: string };
    setup: (ctx: Context, agent: Agent) => void }): Promise<AgentHandle>;
}
interface PermissionPresets { set(session: Agent['session'], preset: string): void }
/** Owns one real idle Agent exclusively as the notification tool policy anchor. */
export class NotificationAnchor {
  private handle: AgentHandle | undefined;
  private pending: Promise<void> | undefined;
  private disposed = false;
  constructor(private readonly ctx: Context, private readonly cwd: string, private readonly permissions?: string) {
    if (!isAbsolute(cwd)) throw new Error('通知 Agent 工作目录必须是绝对路径');
  }
  static create(ctx: Context, cwd: string, permissions?: string): NotificationAnchor {
    // Creating this owner has no session/network side effect. Only enable does.
    return new NotificationAnchor(ctx, cwd, permissions);
  }
  currentAgent(): Agent | undefined { return this.disposed ? undefined : this.handle?.agent; }
  /** Caller must obtain explicit user consent first; saved opt-in may authorize restart recreation. */
  async enable(): Promise<void> {
    if (this.disposed) throw new Error('通知权限 owner 已释放');
    if (this.handle) return;
    if (this.pending) return this.pending;
    this.pending = this.initialize();
    try { await this.pending; } finally { this.pending = undefined; }
  }
  private async initialize(): Promise<void> {
    const agents = this.ctx.get('agents') as AgentRegistry | undefined;
    if (!agents) throw new Error('宿主未挂载 agents 服务，无法建立合法通知权限上下文');
    // A branded scalar identifies a REAL session created through the public factory;
    // no Agent object, permissions, or execution parent token is fabricated.
    const id = randomUUID() as Agent['session']['header']['id'];
    const handle = await agents.create({ sessionId:id,meta:{cwd:this.cwd},setup:(agentCtx,agent) => {
      const tools = agentCtx.get('tools') as ToolRuntime | undefined;
      if (!tools) throw new Error('宿主未挂载 tools 服务');
      tools.presentAs('native');
      tools.restrict({allow:['send_wechat']});
      tools.guard(exec => exec.name === 'send_wechat' ? undefined : '通知专用 Agent 禁止执行其它工具');
      // Belt-and-braces: even another plugin's creation hook cannot start model
      // decision making on this dedicated anchor. No followup/start is invoked.
      agentCtx.on('agent/pre-step', async () => ({kind:'reject' as const}));
      if (!tools.get('send_wechat',agent)) throw new Error('当前 Agent 作用域中 send_wechat 不可见；请先安装并启用微信插件');
    }});
    try {
      if (this.permissions !== undefined) {
        const presets = handle.agent.ctx.get('permissionPresets') as PermissionPresets | undefined;
        if (!presets) throw new Error('未挂载指定通知权限预设服务');
        // Apply only the user's selected existing policy after default-preset
        // creation listeners have completed; never silently choose Full access.
        presets.set(handle.agent.session,this.permissions);
      }
      if (this.disposed) throw new Error('通知授权初始化期间已取消');
      this.handle = handle;
    } catch (error) { await handle.dispose(); throw error; }
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.pending) await this.pending.catch(() => {});
    const handle = this.handle; this.handle = undefined;
    if (handle) await handle.dispose();
  }
}
