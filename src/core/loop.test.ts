import type { AuditEvent } from '../governance/types'
import type { HookRunner } from '../hooks/types'
import type { ChoiceDecision, ChoicePrompter, ChoiceRequest } from '../interaction/types'
import type { MockTurn } from '../model/mock'
import type { PermissionMode, PermissionPrompter, PermissionRequest } from '../permissions/types'
import type { ToolSpec } from '../tools/types'
import type { TurnDeps } from './loop'
import type { AgentEvent, ContentBlock } from './types'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { MockModelClient } from '../model/mock'
import { createSession } from '../session/types'
import { askUserTool } from '../tools/ask-user'
import { echoTool } from '../tools/echo'
import { defineTool, ToolRegistry } from '../tools/registry'
import { continueTurn, runTurn } from './loop'
import { UsageTracker } from './usage'

type ToolResultBlock = Extract<ContentBlock, { type: 'tool_result' }>

const writerTool = defineTool({
  name: 'writer',
  description: 'fake workspace writer',
  schema: z.object({
    path: z.string(),
  }),
  requiredPermission: 'workspaceWrite',
  async execute(input) {
    return { output: `wrote ${input.path}` }
  },
})

const shellTool = defineTool({
  name: 'shell',
  description: 'fake process runner',
  schema: z.object({
    cmd: z.string(),
  }),
  requiredPermission: 'dangerFullAccess',
  async execute(input) {
    return { output: `ran ${input.cmd}` }
  },
})

function makeRegistry(...tools: ToolSpec[]): ToolRegistry {
  const registry = new ToolRegistry()
  for (const tool of tools)
    registry.register(tool)
  return registry
}

interface SetupOptions {
  script: MockTurn[]
  mode?: PermissionMode
  prompter?: PermissionPrompter
  choicePrompter?: ChoicePrompter
  hooks?: HookRunner
  maxTurns?: number
  tools?: ToolRegistry
}

function setup(options: SetupOptions) {
  const registry = options.tools ?? makeRegistry(echoTool)
  const events: AgentEvent[] = []
  const deps: TurnDeps = {
    model: new MockModelClient(options.script),
    modelId: 'mock-1',
    system: 'test system',
    maxTokens: 4096,
    tools: registry,
    permissions: {
      mode: options.mode ?? 'dangerFullAccess',
      requiredFor: name => registry.requiredFor(name),
    },
    usage: new UsageTracker(),
    context: { cwd: '/sandbox', env: {} },
    prompter: options.prompter,
    choicePrompter: options.choicePrompter,
    hooks: options.hooks,
    onEvent: (e) => {
      events.push(e)
    },
    maxTurns: options.maxTurns,
  }
  return {
    session: createSession(),
    deps,
    events,
    tracker: deps.usage,
  }
}

function recordingPrompter(decision: 'allow' | 'deny'): { calls: PermissionRequest[], prompter: PermissionPrompter } {
  const calls: PermissionRequest[] = []
  return {
    calls,
    prompter: {
      async decide(req) {
        calls.push(req)
        return decision === 'allow'
          ? { decision: 'allow' }
          : { decision: 'deny', reason: 'user refused' }
      },
    },
  }
}

describe('runTurn', () => {
  it('completes a text-only turn', async () => {
    const { session, deps, events } = setup({
      script: [
        { text: 'hello world' },
      ],
    })

    const summary = await runTurn(session, 'hi', deps)

    expect(summary).toEqual({
      iterations: 1,
      usage: { inputTokens: 100, outputTokens: 20 },
      autoCompacted: false,
    })
    expect(session.messages).toHaveLength(2)
    expect(session.messages[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'hi' },
      ],
    })

    const assistant = session.messages[1]
    expect(assistant?.role).toBe('assistant')
    expect(assistant?.usage).toEqual({ inputTokens: 100, outputTokens: 20 })
    expect(assistant?.content).toEqual([
      { type: 'text', text: 'hello world' },
    ])

    expect(events.map(e => e.type)).toEqual(['text_delta', 'usage', 'message_stop'])
  })

  it('runs a single tool turn and feeds the result back', async () => {
    const { session, deps, events } = setup({
      script: [
        {
          toolUse: {
            id: 't1',
            name: 'echo',
            input: { message: 'ping' },
          },
        },
        { text: 'done' },
      ],
      mode: 'workspaceWrite',
    })

    const summary = await runTurn(session, 'probe', deps)

    expect(summary).toMatchObject({ iterations: 2 })
    expect(session.messages).toHaveLength(4)
    expect(session.messages[1]?.content).toEqual([
      {
        type: 'tool_use',
        id: 't1',
        name: 'echo',
        input: { message: 'ping' },
      },
    ])
    expect(session.messages[2]?.content[0]).toEqual({
      type: 'tool_result',
      toolUseId: 't1',
      output: 'ping',
      isError: false,
    })
    expect(session.messages[3]?.content).toEqual([
      { type: 'text', text: 'done' },
    ])

    const resultEvent = events.find(e => e.type === 'tool_result')
    expect(resultEvent).toMatchObject({
      type: 'tool_result',
      toolUseId: 't1',
      name: 'echo',
      isError: false,
      durationMs: expect.any(Number),
    })
  })

  it('chains multiple tool iterations and accumulates usage', async () => {
    const { session, deps, tracker } = setup({
      script: [
        {
          toolUse: {
            id: 'a',
            name: 'echo',
            input: { message: 'one' },
          },
        },
        {
          toolUse: {
            id: 'b',
            name: 'echo',
            input: { message: 'two' },
          },
        },
        { text: 'chain done' },
      ],
    })

    const summary = await runTurn(session, 'chain', deps)

    expect(summary).toEqual({
      iterations: 3,
      usage: { inputTokens: 300, outputTokens: 60 },
      autoCompacted: false,
    })
    expect(tracker.snapshot()).toEqual({ inputTokens: 300, outputTokens: 60 })
    expect(session.messages).toHaveLength(6)
    expect(session.messages[2]?.content[0]).toMatchObject({ type: 'tool_result', output: 'one' })
    expect(session.messages[4]?.content[0]).toMatchObject({ type: 'tool_result', output: 'two' })
  })

  it('throws and persists nothing when the stream lacks message_stop', async () => {
    const { session, deps } = setup({
      script: [
        { text: 'half message', omitStop: true },
      ],
    })

    await expect(runTurn(session, 'hi', deps)).rejects.toThrow(/message_stop/)
    expect(session.messages).toHaveLength(1)
  })

  it('returns a structured permission denial the model can adapt to', async () => {
    const { session, deps, events } = setup({
      script: [
        {
          toolUse: {
            id: 'w1',
            name: 'writer',
            input: { path: 'notes.md' },
          },
        },
        { text: 'understood, I will not write' },
      ],
      mode: 'readonly',
      tools: makeRegistry(echoTool, writerTool),
    })

    const summary = await runTurn(session, 'try write', deps)

    expect(summary).toMatchObject({ iterations: 2 })
    const block = session.messages[2]?.content[0] as ToolResultBlock
    expect(block.isError).toBe(true)
    expect(JSON.parse(block.output)).toMatchObject({ error: 'permission_denied', tool: 'writer' })
    expect(session.messages[3]?.content).toEqual([
      { type: 'text', text: 'understood, I will not write' },
    ])

    const denialEvent = events.find(e => e.type === 'tool_result')
    expect(denialEvent).toMatchObject({ type: 'tool_result', name: 'writer', isError: true })
  })

  it('escalates dangerFullAccess tools to the prompter under workspaceWrite', async () => {
    const allowed = recordingPrompter('allow')
    const { session, deps } = setup({
      script: [
        {
          toolUse: {
            id: 's1',
            name: 'shell',
            input: { cmd: 'ls' },
          },
        },
        { text: 'done' },
      ],
      mode: 'workspaceWrite',
      tools: makeRegistry(echoTool, shellTool),
      prompter: allowed.prompter,
    })

    await runTurn(session, 'run it', deps)

    expect(allowed.calls).toEqual([
      {
        tool: 'shell',
        inputSummary: '{"cmd":"ls"}',
        required: 'dangerFullAccess',
        active: 'workspaceWrite',
      },
    ])
    const block = session.messages[2]?.content[0] as ToolResultBlock
    expect(block).toMatchObject({
      type: 'tool_result',
      toolUseId: 's1',
      output: 'ran ls',
      isError: false,
    })
  })

  it('produces an error result when the prompter denies', async () => {
    const denied = recordingPrompter('deny')
    const { session, deps } = setup({
      script: [
        {
          toolUse: {
            id: 's1',
            name: 'shell',
            input: { cmd: 'rm' },
          },
        },
        { text: 'ok, skipping that' },
      ],
      mode: 'workspaceWrite',
      tools: makeRegistry(echoTool, shellTool),
      prompter: denied.prompter,
    })

    await runTurn(session, 'run it', deps)

    const block = session.messages[2]?.content[0] as ToolResultBlock
    expect(block.isError).toBe(true)
    expect(JSON.parse(block.output)).toMatchObject({ error: 'permission_denied', reason: 'user refused' })
  })

  it('stops at maxTurns with tool results flushed', async () => {
    const { session, deps } = setup({
      script: [
        {
          toolUse: {
            id: 'a',
            name: 'echo',
            input: { message: 'm1' },
          },
        },
        {
          toolUse: {
            id: 'b',
            name: 'echo',
            input: { message: 'm2' },
          },
        },
      ],
      maxTurns: 1,
    })

    const summary = await runTurn(session, 'loop', deps)

    expect(summary).toMatchObject({ iterations: 1, stoppedReason: 'max_turns' })
    expect(session.messages).toHaveLength(3)
    expect(session.messages[2]?.content[0]).toMatchObject({ type: 'tool_result', output: 'm1' })
  })

  it('pre-hooks can deny a tool call', async () => {
    const hooks: HookRunner = {
      runPre: async () => ({ action: 'deny', reason: 'blocked by hook' }),
      runPost: async () => ({ action: 'keep' }),
    }
    const { session, deps } = setup({
      script: [
        {
          toolUse: {
            id: 't1',
            name: 'echo',
            input: { message: 'x' },
          },
        },
        { text: 'ok' },
      ],
      hooks,
    })

    await runTurn(session, 'go', deps)

    const block = session.messages[2]?.content[0] as ToolResultBlock
    expect(block.isError).toBe(true)
    expect(JSON.parse(block.output)).toMatchObject({ error: 'hook_denied', reason: 'blocked by hook' })
  })

  it('post-hooks can mark a successful result as an error', async () => {
    const hooks: HookRunner = {
      runPre: async () => ({ action: 'allow' }),
      runPost: async () => ({ action: 'markError', reason: 'policy violation' }),
    }
    const { session, deps } = setup({
      script: [
        {
          toolUse: {
            id: 't1',
            name: 'echo',
            input: { message: 'x' },
          },
        },
        { text: 'ok' },
      ],
      hooks,
    })

    await runTurn(session, 'go', deps)

    const block = session.messages[2]?.content[0] as ToolResultBlock
    expect(block).toMatchObject({
      type: 'tool_result',
      toolUseId: 't1',
      output: 'policy violation',
      isError: true,
    })
  })

  it('不可逆动作不进执行路径:移交用户并留下 handoff 事件', async () => {
    let executed = false
    const destroyTool = defineTool({
      name: 'destroy',
      description: 'fake irreversible action',
      schema: z.object({
        target: z.string(),
      }),
      requiredPermission: 'dangerFullAccess',
      sensitivity: 'irreversible',
      async execute() {
        executed = true
        return { output: 'deleted' }
      },
    })
    const auditEvents: AuditEvent[] = []
    const { session, deps, events } = setup({
      script: [
        {
          toolUse: {
            id: 'd1',
            name: 'destroy',
            input: { target: '/' },
          },
        },
        { text: '需要你来执行' },
      ],
      mode: 'dangerFullAccess',
      tools: makeRegistry(echoTool, destroyTool),
    })
    deps.audit = {
      record: async (event) => {
        auditEvents.push(event)
      },
    }

    await runTurn(session, '全部删掉', deps)

    expect(executed).toBe(false)
    const block = session.messages[2]?.content[0] as ToolResultBlock
    expect(block.isError).toBe(false)
    const payload = JSON.parse(block.output)
    expect(payload).toMatchObject({ status: 'awaiting_user_execution', tool: 'destroy' })
    expect(payload.handoff.command).toContain('destroy')
    expect(events.some(e => e.type === 'handoff')).toBe(true)
    expect(auditEvents.map(e => e.kind)).toContain('handoff')
  })

  it('把多方案决策交给选择通道,推荐项排第一且先拿到结果再继续', async () => {
    const requests: ChoiceRequest[] = []
    const choicePrompter: ChoicePrompter = {
      ask: async (request) => {
        requests.push(request)
        return { kind: 'option', optionId: 'b' }
      },
    }
    const { session, deps } = setup({
      script: [
        {
          toolUse: {
            id: 'c1',
            name: 'ask_user',
            input: {
              question: '选哪种方案?',
              options: [
                { id: 'a', label: '方案 A' },
                { id: 'b', label: '方案 B', recommended: true },
              ],
            },
          },
        },
        { text: '按你选的方案继续' },
      ],
      mode: 'readonly',
      tools: makeRegistry(echoTool, askUserTool),
      choicePrompter,
    })

    const summary = await runTurn(session, '有两个方案', deps)

    expect(summary).toMatchObject({ iterations: 2 })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.options.map(option => option.id)).toEqual(['b', 'a'])
    expect(requests[0]?.options[0]?.recommended).toBe(true)
    const block = session.messages[2]?.content[0] as ToolResultBlock
    expect(block.isError).toBe(false)
    expect(JSON.parse(block.output)).toMatchObject({
      status: 'chosen',
      optionId: 'b',
      label: '方案 B',
      source: 'option',
    })
  })

  it('用户选「其他」时把自定义文本回填给模型', async () => {
    const decision: ChoiceDecision = { kind: 'other', text: '用第三种方案' }
    const { session, deps } = setup({
      script: [
        {
          toolUse: {
            id: 'c1',
            name: 'ask_user',
            input: {
              question: '选哪种方案?',
              options: [
                { id: 'a', label: '方案 A' },
                { id: 'b', label: '方案 B' },
              ],
            },
          },
        },
        { text: '好的' },
      ],
      tools: makeRegistry(echoTool, askUserTool),
      choicePrompter: {
        ask: async () => decision,
      },
    })

    await runTurn(session, '选一下', deps)

    const block = session.messages[2]?.content[0] as ToolResultBlock
    expect(block.isError).toBe(false)
    expect(JSON.parse(block.output)).toMatchObject({
      status: 'chosen',
      optionId: 'other',
      text: '用第三种方案',
      source: 'other',
    })
  })

  it('取消选择时返回错误结果,不给模型任何"已选定"的信号', async () => {
    const { session, deps } = setup({
      script: [
        {
          toolUse: {
            id: 'c1',
            name: 'ask_user',
            input: {
              question: '选哪种方案?',
              options: [
                { id: 'a', label: '方案 A' },
                { id: 'b', label: '方案 B' },
              ],
            },
          },
        },
        { text: '好,先不动' },
      ],
      tools: makeRegistry(echoTool, askUserTool),
      choicePrompter: {
        ask: async () => ({ kind: 'cancel' }),
      },
    })

    await runTurn(session, '选一下', deps)

    const block = session.messages[2]?.content[0] as ToolResultBlock
    expect(block.isError).toBe(true)
    expect(JSON.parse(block.output)).toMatchObject({ status: 'cancelled' })
  })

  it('没有选择通道时如实报错,不自行决定', async () => {
    const { session, deps } = setup({
      script: [
        {
          toolUse: {
            id: 'c1',
            name: 'ask_user',
            input: {
              question: '选哪种方案?',
              options: [
                { id: 'a', label: '方案 A' },
                { id: 'b', label: '方案 B' },
              ],
            },
          },
        },
        { text: '你得自己选' },
      ],
      tools: makeRegistry(echoTool, askUserTool),
    })

    await runTurn(session, '选一下', deps)

    const block = session.messages[2]?.content[0] as ToolResultBlock
    expect(block.isError).toBe(true)
    expect(JSON.parse(block.output)).toMatchObject({ error: 'choice_channel_missing' })
  })
})

describe('暂停与断点续跑', () => {
  it('在两批工具之间暂停,并给未执行的调用补配对结果', async () => {
    const { session, deps } = setup({
      script: [
        {
          toolUse: {
            id: 'w1',
            name: 'writer',
            input: { path: 'a.txt' },
          },
        },
        {
          toolUse: {
            id: 'w2',
            name: 'writer',
            input: { path: 'b.txt' },
          },
        },
      ],
      tools: makeRegistry(writerTool),
    })

    // 第一次工具执行后立刻请求暂停:第二个调用必须补一条"未执行"结果
    let calls = 0
    deps.lifecycle = {
      shouldPause: () => {
        calls++
        return calls > 1
      },
    }

    const summary = await runTurn(session, '写两个文件', deps)

    expect(summary.interrupted).toBe('paused')
    const last = session.messages[session.messages.length - 1]
    const block = last?.content[0] as ToolResultBlock
    expect(last?.role).toBe('user')
    expect(JSON.parse(block.output)).toMatchObject({ status: 'interrupted_by_user' })
  })

  it('continueTurn 不在 messages 里重复追加用户消息', async () => {
    const { session, deps } = setup({
      script: [
        { text: '先做一半' },
      ],
    })

    const summary = await continueTurn(session, deps)

    expect(summary.interrupted).toBeUndefined()
    expect(session.messages).toHaveLength(1)
    expect(session.messages[0]?.role).toBe('assistant')
  })
})
