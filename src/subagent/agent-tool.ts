import type { ModelClient } from '../model/types'
import type { ToolContext, ToolSpec } from '../tools/types'
import { z } from 'zod'
import { runTurn } from '../core/loop'
import { UsageTracker } from '../core/usage'
import { createSession } from '../session/types'
import { defineTool, ToolRegistry } from '../tools/registry'

const MAX_SUBAGENT_TURNS = 32

const SUBAGENT_SYSTEM = [
  '你是 Sigma 的子代理:独立完成一个明确任务,然后以简洁的结论汇报。',
  '你的会话与主会话隔离;完成即结束,不要等待进一步输入。',
].join('\n')

export interface AgentToolDeps {
  /** getter:让 /login 重建的客户端与 /model 切换同步作用于子代理 */
  getClient: () => ModelClient
  /** getter:让 /model 切换同步作用于子代理 */
  getModelId: () => string
  system?: string
  maxTokens?: number
  parentRegistry: ToolRegistry
}

/**
 * 子代理工具:新会话 + 复用主循环 runTurn,工具子集从父注册表裁剪。
 * 铁律:allowedTools 一律剔除 "agent"(禁递归);轮数硬上限 32;结果以 tool_result 回到主循环。
 */
export function createAgentTool(deps: AgentToolDeps): ToolSpec {
  return defineTool({
    name: 'agent',
    description: [
      'Spawn a subagent to handle one self-contained task; it runs its own session and returns a final report.',
      'Use: research/multi-step subtasks whose intermediate detail you do not need in the main conversation.',
      'The subagent gets a restricted toolset (default: everything except agent itself) and a 32-turn cap.',
      'Output: JSON {result, iterations, stoppedReason?, usage}.',
    ].join(' '),
    schema: z.object({
      prompt: z.string().min(1).describe('Self-contained task description with all needed context'),
      allowedTools: z.array(z.string()).optional().describe('Tool names the subagent may use (default: all except agent)'),
    }),
    requiredPermission: 'workspaceWrite',
    async execute(input, ctx: ToolContext) {
      const requested = input.allowedTools ?? deps.parentRegistry.names()
      // 禁递归:子代理的工具子集一律剔除 agent 本身
      const allowed = new Set(requested.filter(name => name !== 'agent'))

      const registry = new ToolRegistry()
      for (const name of allowed) {
        const spec = deps.parentRegistry.get(name)
        if (spec)
          registry.register(spec)
      }

      const session = createSession()
      const tracker = new UsageTracker()
      const summary = await runTurn(session, input.prompt, {
        model: deps.getClient(),
        modelId: deps.getModelId(),
        system: deps.system ?? SUBAGENT_SYSTEM,
        maxTokens: deps.maxTokens ?? 16000,
        tools: registry,
        permissions: {
          mode: 'workspaceWrite',
          requiredFor: name => registry.requiredFor(name),
        },
        usage: tracker,
        context: { cwd: ctx.cwd, env: ctx.env ?? {}, signal: ctx.signal },
        maxTurns: Math.min(MAX_SUBAGENT_TURNS, 32),
      })

      const lastAssistant = [...session.messages].reverse().find(m => m.role === 'assistant')
      const result = (lastAssistant?.content ?? [])
        .filter(b => b.type === 'text')
        .map(b => (b.type === 'text'
          ? b.text
          : ''))
        .join('\n')
        .trim()

      return {
        output: JSON.stringify({
          result: result || '(子代理没有文本输出)',
          iterations: summary.iterations,
          ...(summary.stoppedReason
            ? { stoppedReason: summary.stoppedReason }
            : {}),
          usage: tracker.snapshot(),
          toolCount: registry.names().length,
        }),
        meta: {
          iterations: summary.iterations,
          usage: tracker.snapshot(),
        },
      }
    },
  })
}
