import type { CompactionConfig } from '../compaction/types'
import type { Gate } from '../governance/gate'
import type { AuditEvent, AuditSink, Handoff } from '../governance/types'
import type { HookRunner } from '../hooks/types'
import type { ChoicePrompter, ChoiceRequest } from '../interaction/types'
import type { ModelClient } from '../model/types'
import type { PermissionPolicy, PermissionPrompter, PermissionRequest } from '../permissions/types'
import type { Session } from '../session/types'
import type { ToolRegistry } from '../tools/registry'
import type { ToolContext } from '../tools/types'
import type { AgentEvent, AgentMessage, ContentBlock, TokenUsage, TurnSummary } from './types'
import type { UsageTracker } from './usage'
import { maybeAutoCompact } from '../compaction'
import { effectiveSensitivity } from '../governance/command-risk'
import { createGate, digestInput } from '../governance/gate'
import { toChoiceRequest } from '../interaction/choices'

type ToolUse = Extract<ContentBlock, { type: 'tool_use' }>
interface ToolOutcome { block: Extract<ContentBlock, { type: 'tool_result' }>, meta?: Record<string, unknown> }

/**
 * 回合生命周期接缝:流水线(阶段/步骤/断点/trace)都从这里接进来。
 * loop 只负责"什么时候该停",不知道流水线内部怎么记账。
 */
interface TurnLifecycle {
  /** 是否已请求暂停:只在安全边界(两次工具调用之间、两次模型调用之间)询问 */
  shouldPause: () => boolean
  onIteration?: (iteration: number) => void
  onToolStart?: (name: string) => void
  onToolEnd?: (name: string, isError: boolean) => void
}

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
  /** 多方案选择通道:宿主弹窗让用户拍板,内核只消费决策 */
  choicePrompter?: ChoicePrompter
  hooks?: HookRunner
  /** 边界门:缺省时按 permissions 现造一个(等价旧行为,但保留不可逆 handoff) */
  gate?: Gate
  /** 审计:缺省不写盘(测试/CLI 场景) */
  audit?: AuditSink
  /** 流水线接缝:缺省时 loop 行为与旧版完全一致 */
  lifecycle?: TurnLifecycle
  /** UI 副作用唯一出口:渲染层订阅事件,loop 不感知终端 */
  onEvent?: (e: AgentEvent) => void
  maxTurns?: number
  autoCompact?: CompactionConfig
}

/**
 * 一次完整用户输入的 agent turn:push 用户消息 → 交给 continueTurn。
 * 断点续跑不走这里(用户消息已经在 messages 里了),直接用 continueTurn。
 */
export async function runTurn(session: Session, userInput: string, deps: TurnDeps): Promise<TurnSummary> {
  session.messages.push({
    role: 'user',
    content: [
      { type: 'text', text: userInput },
    ],
  })
  return continueTurn(session, deps)
}

/**
 * 跑完剩余回合:模型事件流逐个透传 → 重组 assistant 消息(缺 message_stop 必须
 * 抛错)→ 无 tool_use 则结束;否则对每个 tool_use 依次 authorize → pre-hook →
 * 执行 → post-hook → push tool_result。结束时(未中断)maybeAutoCompact。
 */
export async function continueTurn(session: Session, deps: TurnDeps): Promise<TurnSummary> {
  const turnUsage: TokenUsage = { inputTokens: 0, outputTokens: 0 }

  const gate = deps.gate ?? createGate({
    getMode: () => deps.permissions.mode,
    requiredFor: name => deps.permissions.requiredFor(name),
    getGrant: () => null,
    getCwd: () => deps.context.cwd,
  })
  gate.beginTurn?.()

  const paused = (): boolean => deps.lifecycle?.shouldPause() === true || deps.context.signal?.aborted === true

  const outcome = await runIterations(session, deps, gate, turnUsage, paused)
  const interrupted = outcome.interrupted

  // 中断时不压缩:暂停的回合压缩上下文,等于把断点对着的原文抽走
  const autoCompacted = !interrupted && deps.autoCompact
    ? await maybeAutoCompact(session, deps.autoCompact, deps.usage)
    : false

  return {
    iterations: outcome.iterations,
    usage: turnUsage,
    autoCompacted,
    ...(outcome.stoppedByMaxTurns
      ? { stoppedReason: 'max_turns' as const }
      : {}),
    ...(interrupted
      ? { interrupted: 'paused' as const }
      : {}),
  }
}

interface LoopOutcome {
  iterations: number
  interrupted: boolean
  stoppedByMaxTurns: boolean
}

/** 模型/工具交替推进的主循环;每个安全边界都检查一次暂停标记 */
async function runIterations(
  session: Session,
  deps: TurnDeps,
  gate: Gate,
  turnUsage: TokenUsage,
  paused: () => boolean,
): Promise<LoopOutcome> {
  let iterations = 0

  while (true) {
    if (deps.maxTurns != null && iterations >= deps.maxTurns)
      return { iterations, interrupted: false, stoppedByMaxTurns: true }
    // 安全边界:上一批工具已经全部产出 tool_result,此时停下不会留下半截消息
    if (paused())
      return { iterations, interrupted: true, stoppedByMaxTurns: false }

    iterations++
    deps.lifecycle?.onIteration?.(iterations)

    const assistant = await streamAssistant(session, deps, turnUsage)
    // 流被中断:半截 assistant 消息不入库(缺 message_stop),按暂停收尾
    if (!assistant)
      return { iterations, interrupted: true, stoppedByMaxTurns: false }
    session.messages.push(assistant)

    const toolUses = assistant.content.filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use')
    if (toolUses.length === 0)
      return { iterations, interrupted: false, stoppedByMaxTurns: false }

    if (await runToolBatch(session, toolUses, deps, gate, paused))
      return { iterations, interrupted: true, stoppedByMaxTurns: false }
  }
}

/**
 * 取一轮模型输出;被中断时返回 null(半截消息不入库)。
 * 非中断类错误照常抛出,交给上层做兜底模型重试。
 */
async function streamAssistant(
  session: Session,
  deps: TurnDeps,
  turnUsage: TokenUsage,
): Promise<AgentMessage | null> {
  try {
    return await buildAssistantMessage(
      deps.model.stream({
        model: deps.modelId,
        system: deps.system,
        messages: session.messages,
        tools: deps.tools.definitions(),
        maxTokens: deps.maxTokens,
        signal: deps.context.signal,
      }),
      deps.usage,
      turnUsage,
      deps.onEvent,
    )
  }
  catch (err) {
    if (deps.lifecycle?.shouldPause() === true || deps.context.signal?.aborted === true)
      return null
    throw err
  }
}

/**
 * 一批 tool_use 的串行执行。暂停时把剩下的调用补成"未执行"结果,
 * 保证 assistant 里的 tool_use 全部有配对 tool_result(否则下一次请求非法)。
 * 返回 true 表示这批之后就该停下。
 */
async function runToolBatch(
  session: Session,
  toolUses: ToolUse[],
  deps: TurnDeps,
  gate: Gate,
  paused: () => boolean,
): Promise<boolean> {
  for (const [index, use] of toolUses.entries()) {
    if (paused()) {
      for (const rest of toolUses.slice(index)) {
        session.messages.push({
          role: 'user',
          content: [
            skippedResult(rest.id),
          ],
        })
      }
      return true
    }
    const startedAt = Date.now()
    deps.lifecycle?.onToolStart?.(use.name)
    const { block: result, meta } = await runToolUse(use, deps, gate)
    deps.lifecycle?.onToolEnd?.(use.name, result.isError)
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
  return false
}

/** 消费事件流并重组完整 assistant 消息;流中断而无 message_stop 时抛错,绝不入库半截消息 */async function buildAssistantMessage(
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

/**
 * gate 判定 → (deny 直接回绝 | handoff 移交用户 | ask 走 prompter)→ pre-hook
 * → 执行 → post-hook。每个拒绝环节都产出结构化 isError 结果。
 */
async function runToolUse(use: ToolUse, deps: TurnDeps, gate: Gate): Promise<ToolOutcome> {
  const spec = deps.tools.get(use.name)
  const sensitivity = effectiveSensitivity(use.name, use.input, spec?.sensitivity)
  const digest = digestInput(use.input)
  const verdict = gate.judge({
    tool: use.name,
    input: use.input,
    sensitivity,
    digest,
    ...(spec?.interactive
      ? { interactive: spec.interactive }
      : {}),
  })
  const base = {
    tool: use.name,
    sensitivity,
    mode: deps.permissions.mode,
    inputDigest: digest,
  }

  if (verdict.action === 'deny') {
    await audit(deps, {
      ts: new Date().toISOString(),
      kind: 'permission',
      decision: 'deny',
      ...base,
    })
    return {
      block: errorResult(use.id, { error: 'permission_denied', tool: use.name, reason: verdict.reason }),
    }
  }

  if (verdict.action === 'handoff') {
    await audit(deps, {
      ts: new Date().toISOString(),
      kind: 'handoff',
      decision: 'handoff',
      ...base,
    })
    deps.onEvent?.({
      type: 'handoff',
      toolUseId: use.id,
      name: use.name,
      handoff: verdict.handoff,
    })
    return {
      block: handoffResult(use.id, use.name, verdict.handoff),
    }
  }

  if (verdict.action === 'ask') {
    const refusal = await askThroughPrompter(use, deps, verdict.request, base)
    if (refusal)
      return refusal
  }

  // 交互型工具:不执行副作用,只把用户的选择回填给模型
  if (spec?.interactive === 'choice') {
    const request = toChoiceRequest(use.input)
    if (!request) {
      return {
        block: errorResult(use.id, { error: 'invalid_choice_input', tool: use.name }),
      }
    }
    return askThroughChoice(use, deps, request)
  }

  return executeTool(use, deps)
}

/** 走用户选择通道;未选定前不给模型任何"已决定"的信号 */
async function askThroughChoice(use: ToolUse, deps: TurnDeps, request: ChoiceRequest): Promise<ToolOutcome> {
  if (!deps.choicePrompter) {
    return {
      block: errorResult(use.id, {
        error: 'choice_channel_missing',
        tool: use.name,
        instruction: '当前运行没有用户选择通道,不要自行决定;直接向用户列出方案并等待回复。',
      }),
    }
  }

  const decision = await deps.choicePrompter.ask(request)
  if (decision.kind === 'cancel') {
    return {
      block: errorResult(use.id, {
        status: 'cancelled',
        question: request.question,
        reason: '用户取消选择;不要执行任何方案,也不要换工具绕过。',
      }),
    }
  }

  if (decision.kind === 'other') {
    return {
      block: {
        type: 'tool_result',
        toolUseId: use.id,
        isError: false,
        output: JSON.stringify({
          status: 'chosen',
          question: request.question,
          optionId: 'other',
          label: '其他',
          text: decision.text,
          source: 'other',
        }),
      },
    }
  }

  const option = request.options.find(item => item.id === decision.optionId)
  if (!option) {
    return {
      block: errorResult(use.id, {
        error: 'invalid_choice',
        reason: `用户选择了未登记的 optionId: ${decision.optionId}`,
      }),
    }
  }
  return {
    block: {
      type: 'tool_result',
      toolUseId: use.id,
      isError: false,
      output: JSON.stringify({
        status: 'chosen',
        question: request.question,
        optionId: option.id,
        label: option.label,
        ...(option.description
          ? { description: option.description }
          : {}),
        source: 'option',
      }),
    },
  }
}

/** 走确认通道(UI/终端);返回 null 表示放行,否则是拒绝结果 */
async function askThroughPrompter(
  use: ToolUse,
  deps: TurnDeps,
  request: PermissionRequest,
  base: Omit<AuditEvent, 'ts' | 'kind' | 'decision'>,
): Promise<ToolOutcome | null> {
  await audit(deps, {
    ts: new Date().toISOString(),
    kind: 'permission',
    decision: 'ask',
    ...base,
  })
  if (!deps.prompter) {
    return {
      block: errorResult(use.id, {
        error: 'permission_denied',
        tool: use.name,
        reason: '本次运行没有可用的确认通道(无 UI 也无交互终端),需要用户显式放行',
      }),
    }
  }
  const decision = await deps.prompter.decide(request)
  await audit(deps, {
    ts: new Date().toISOString(),
    kind: 'permission',
    decision: decision.decision === 'allow'
      ? 'allow'
      : 'reject',
    ...base,
  })
  if (decision.decision === 'allow')
    return null
  return {
    block: errorResult(use.id, {
      error: 'permission_denied',
      tool: use.name,
      reason: decision.reason ?? '用户拒绝了该操作',
    }),
  }
}

/** pre-hook → 执行 → post-hook */
async function executeTool(use: ToolUse, deps: TurnDeps): Promise<ToolOutcome> {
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

/** 移交用户执行:给模型的输出明确"别再自己干" */
function handoffResult(toolUseId: string, name: string, handoff: Handoff): Extract<ContentBlock, { type: 'tool_result' }> {
  return {
    type: 'tool_result',
    toolUseId,
    isError: false,
    output: JSON.stringify({
      status: 'awaiting_user_execution',
      tool: name,
      handoff,
      instruction: '该操作已按受控边界移交用户执行。不要重试,也不要换其他工具绕过;等用户回报结果后再继续。',
    }),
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

/** 暂停时补的配对结果:明确告诉模型"这次没执行",不让它以为做完了 */
function skippedResult(toolUseId: string): Extract<ContentBlock, { type: 'tool_result' }> {
  return {
    type: 'tool_result',
    toolUseId,
    isError: true,
    output: JSON.stringify({
      status: 'interrupted_by_user',
      reason: '用户暂停了本轮,该调用未执行。续跑时按计划重新决定是否需要执行。',
    }),
  }
}

async function audit(deps: TurnDeps, event: AuditEvent): Promise<void> {
  if (!deps.audit)
    return
  await deps.audit.record(event)
}
