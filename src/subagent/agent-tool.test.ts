import type { ToolContext } from '../tools/types'
import { describe, expect, it } from 'vitest'
import { MockModelClient } from '../model/mock'
import { echoTool } from '../tools/echo'
import { ToolRegistry } from '../tools/registry'
import { createAgentTool } from './agent-tool'

const ctx: ToolContext = { cwd: '/sandbox', env: {} }

function makeParentRegistry(): ToolRegistry {
  const registry = new ToolRegistry()
  registry.register(echoTool)
  return registry
}

describe('agentTool', () => {
  it('runs a nested turn and reports the subagent result', async () => {
    const client = new MockModelClient([
      {
        toolUse: {
          id: 'p1',
          name: 'agent',
          input: { prompt: '调研一下' },
        },
      },
      {
        toolUse: {
          id: 's1',
          name: 'echo',
          input: { message: '子代理工作' },
        },
      },
      { text: '子代理结论:搞定' },
      { text: '主代理拿到结论' },
    ])
    const parentRegistry = makeParentRegistry()
    const agentTool = createAgentTool({
      getClient: () => client,
      getModelId: () => 'mock',
      parentRegistry,
    })
    parentRegistry.register(agentTool)

    const result = await parentRegistry.execute('agent', JSON.stringify({ prompt: '调研一下' }), ctx)
    const payload = JSON.parse(result.output) as { result: string, iterations: number, toolCount: number }

    expect(result.isError).toBeFalsy()
    expect(payload.result).toContain('子代理结论')
    // 子代理共 3 轮:第 1 轮把 script[0](parent 的 agent 调用)当作自己的 agent 调用被拒,
    // 第 2 轮 echo,第 3 轮收尾文本
    expect(payload.iterations).toBe(3)
    expect(payload.toolCount).toBe(1)
  })

  it('strips agent from allowedTools so subagents cannot recurse', async () => {
    const client = new MockModelClient([
      {
        toolUse: {
          id: 'p1',
          name: 'agent',
          input: {
            prompt: 'x',
            allowedTools: ['agent', 'echo'],
          },
        },
      },
      {
        toolUse: {
          id: 's1',
          name: 'agent',
          input: { prompt: '再嵌套' },
        },
      },
      { text: '子代理结束' },
      { text: '结束' },
    ])
    const parentRegistry = makeParentRegistry()
    parentRegistry.register(createAgentTool({
      getClient: () => client,
      getModelId: () => 'mock',
      parentRegistry,
    }))

    const result = await parentRegistry.execute('agent', JSON.stringify({
      prompt: 'x',
      allowedTools: ['agent', 'echo'],
    }), ctx)
    const payload = JSON.parse(result.output) as { iterations: number, result: string }

    // 子代理尝试再派生 agent:未注册 → dangerFullAccess → workspaceWrite 无 prompter → 静默拒绝
    // 3 轮 = script[0] 与 script[1] 两次被拒的 agent 调用 + 收尾文本
    expect(payload.iterations).toBe(3)
    expect(payload.result).toContain('子代理结束')
  })

  it('caps the subagent at 32 turns', async () => {
    const script = Array.from({ length: 40 }, (_, i) => ({
      toolUse: {
        id: `s${i}`,
        name: 'echo',
        input: { message: `m${i}` },
      },
    }))
    const client = new MockModelClient([
      {
        toolUse: {
          id: 'p1',
          name: 'agent',
          input: { prompt: '超长任务' },
        },
      },
      ...script,
    ])
    const parentRegistry = makeParentRegistry()
    parentRegistry.register(createAgentTool({
      getClient: () => client,
      getModelId: () => 'mock',
      parentRegistry,
    }))

    const result = await parentRegistry.execute('agent', JSON.stringify({ prompt: '超长任务' }), ctx)
    const payload = JSON.parse(result.output) as { iterations: number, stoppedReason: string }

    expect(payload.iterations).toBe(32)
    expect(payload.stoppedReason).toBe('max_turns')
  })
})
