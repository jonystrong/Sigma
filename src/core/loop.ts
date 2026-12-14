import type { CompactionConfig } from '../compaction/types'
import type { HookRunner } from '../hooks/types'
import type { ModelClient } from '../model/types'
import type { PermissionPolicy, PermissionPrompter } from '../permissions/types'
import type { Session } from '../session/types'
import type { ToolRegistry } from '../tools/registry'
import type { ToolContext } from '../tools/types'
import type { AgentEvent, AgentMessage, ContentBlock, TokenUsage, TurnSummary } from './types'
import type { UsageTracker } from './usage'
import { maybeAutoCompact } from '../compaction'
import { authorize } from '../permissions/policy'

export interface TurnDeps {
  model: ModelClient
  modelId: string
  system: string
  maxTokens: number
  tools: ToolRegistry
  permissions: PermissionPolicy
  usage: UsageTracker
  context: ToolContext
  prompter?: PermissionPrompter
  hooks?: HookRunner
  /** UI 副作用唯一出口:渲染层订阅事件,loop 不感知终端 */
  onEvent?: (e: AgentEvent) => void
  maxTurns?: number
  autoCompact?: CompactionConfig
}

/**
 * 一次完整用户输入的 agent turn:
 * push 用户消息 → 模型事件流(逐个透传 onEvent)→ 重组 assistant 消息(缺
 * message_stop 必须抛错)→ 无 tool_use 则结束;否则对每个 tool_use 依次
 * authorize → (deny 则产出 isError tool_result)→ pre-hook → 执行 → post-hook
 * → push tool_result → 下一轮迭代。结束后 maybeAutoCompact。
 */
export async function runTurn(session: Session, userInput: string, deps: TurnDeps): Promise<TurnSummary> {
  session.messages.push({
    role: 'user',
    content: [
      { type: 'text', text: userInput },
    ],
  })

  const turnUsage: TokenUsage = { inputTokens: 0, outputTokens: 0 }
  let iterations = 0
  let stoppedByMaxTurns = false

  while (true) {
    if (deps.maxTurns != null && iterations >= deps.maxTurns) {
      stoppedByMaxTurns = true
      break
    }
    iterations++

    const request = {
      model: deps.modelId,
      system: deps.system,
      messages: session.messages,
      tools: deps.tools.definitions(),
      maxTokens: deps.maxTokens,
      signal: deps.context.signal,
    }
    const assistant = await buildAssistantMessage(deps.model.stream(request), deps.usage, turnUsage, deps.onEvent)
    session.messages.push(assistant)

    const toolUses = assistant.content.filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use')
    if (toolUses.length === 0)
      break

    for (const use of toolUses) {
      const startedAt = Date.now()
      const { block: result, meta } = await runToolUse(use, deps)
      deps.onEvent?.({
        type: 'tool_result',
        toolUseId: use.id,
        name: use.name,
        isError: result.isError,
        durationMs: Date.now() - startedAt,
        preview: result.output.slice(0, 120),
        ...(meta
          ? { meta }
          : {}),
      })
      session.messages.push({
        role: 'user',
        content: [result],
      })
    }
  }

  const autoCompacted = deps.autoCompact
    ? await maybeAutoCompact(session, deps.autoCompact, deps.usage)
    : false

  return {
    iterations,
    usage: turnUsage,
    autoCompacted,
    ...(stoppedByMaxTurns
      ? { stoppedReason: 'max_turns' as const }
      : {}),
  }
}

/** 消费事件流并重组完整 assistant 消息;流中断而无 message_stop 时抛错,绝不入库半截消息 */
async function buildAssistantMessage(
  events: AsyncIterable<AgentEvent>,
  tracker: UsageTracker,
  turnUsage: TokenUsage,
  onEvent?: (e: AgentEvent) => void,
): Promise<AgentMessage> {
  const content: ContentBlock[] = []
  let messageUsage: TokenUsage | undefined
  let sawStop = false
  let textChunks: string[] = []
  let openThinking: { textChunks: string[], signature?: string } | null = null

  const flushText = (): void => {
    if (textChunks.length > 0) {
      content.push({
        type: 'text',
        text: textChunks.join(''),
      })
      textChunks = []
    }
  }

  const closeThinking = (): void => {
    if (openThinking) {
      content.push({
        type: 'thinking',
        text: openThinking.textChunks.join(''),
        signature: openThinking.signature,
      })
      openThinking = null
    }
  }

  for await (const event of events) {
    onEvent?.(event)
    switch (event.type) {
      case 'thinking_delta':
        if (!openThinking)
          openThinking = { textChunks: [] }
        openThinking.textChunks.push(event.text)
        break
      case 'signature_delta':
        if (openThinking)
          openThinking.signature = event.signature
        break
      case 'text_delta':
        closeThinking()
        textChunks.push(event.text)
        break
      case 'tool_use':
        closeThinking()
        flushText()
        content.push({
          type: 'tool_use',
          id: event.id,
          name: event.name,
          input: event.input,
        })
        break
      case 'usage':
        messageUsage = event.usage
        tracker.add(event.usage)
        turnUsage.inputTokens += event.usage.inputTokens
        turnUsage.outputTokens += event.usage.outputTokens
        break
      case 'message_stop':
        sawStop = true
        break
    }
  }
  closeThinking()
  flushText()

  if (!sawStop)
    throw new Error('model stream ended without message_stop; refusing to persist a partial assistant message')

  const message: AgentMessage = { role: 'assistant', content }
  if (messageUsage)
    message.usage = messageUsage
  return message
}

/** authorize → pre-hook → execute → post-hook;每个拒绝环节都产出结构化 isError 结果 */
async function runToolUse(
  use: Extract<ContentBlock, { type: 'tool_use' }>,
  deps: TurnDeps,
): Promise<{ block: Extract<ContentBlock, { type: 'tool_result' }>, meta?: Record<string, unknown> }> {
  const decision = await authorize(deps.permissions, use.name, summarizeInput(use.input), deps.prompter)
  if (!decision.allowed) {
    return {
      block: errorResult(use.id, { error: 'permission_denied', tool: use.name, reason: decision.reason }),
    }
  }

  if (deps.hooks) {
    const pre = await deps.hooks.runPre(use.name, use.input)
    if (pre.action === 'deny') {
      return {
        block: errorResult(use.id, { error: 'hook_denied', tool: use.name, reason: pre.reason }),
      }
    }
  }

  let result = await deps.tools.execute(use.name, JSON.stringify(use.input), deps.context)

  if (deps.hooks) {
    const post = await deps.hooks.runPost(use.name, use.input, result)
    if (post.action === 'replace')
      result = post.result
    if (post.action === 'markError')
      result = { ...result, isError: true, output: post.reason ?? result.output }
  }

  return {
    block: {
      type: 'tool_result',
      toolUseId: use.id,
      output: result.output,
      isError: result.isError ?? false,
    },
    ...(result.meta
      ? { meta: result.meta }
      : {}),
  }
}

function errorResult(
  toolUseId: string,
  payload: Record<string, unknown>,
): Extract<ContentBlock, { type: 'tool_result' }> {
  return {
    type: 'tool_result',
    toolUseId,
    output: JSON.stringify(payload),
    isError: true,
  }
}

function summarizeInput(input: unknown): string {
  const s = JSON.stringify(input) ?? ''
  return s.length > 200
    ? `${s.slice(0, 200)}…`
    : s
}
