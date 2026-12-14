import type { AgentEvent } from '../core/types'
import type { ModelRequest } from './types'
import { describe, expect, it } from 'vitest'
import { MockModelClient } from './mock'

const request: ModelRequest = {
  model: 'mock-1',
  system: 's',
  messages: [],
  tools: [],
  maxTokens: 1,
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const event of events)
    out.push(event)
  return out
}

describe('mockModelClient', () => {
  it('emits text, tool_use, usage, message_stop in order', async () => {
    const client = new MockModelClient([
      {
        text: 'hi',
        toolUse: {
          id: 't1',
          name: 'echo',
          input: { message: 'x' },
        },
      },
    ])

    const events = await collect(client.stream(request))
    expect(events.map(e => e.type)).toEqual([
      'text_delta',
      'tool_use',
      'usage',
      'message_stop',
    ])
    expect(events[2]).toEqual({
      type: 'usage',
      usage: { inputTokens: 100, outputTokens: 20 },
    })
  })

  it('emits several tool uses when toolUses is provided', async () => {
    const client = new MockModelClient([
      {
        toolUses: [
          {
            id: 'a',
            name: 'echo',
            input: { message: '1' },
          },
          {
            id: 'b',
            name: 'echo',
            input: { message: '2' },
          },
        ],
      },
    ])

    const events = await collect(client.stream(request))
    expect(events.map(e => e.type)).toEqual([
      'tool_use',
      'tool_use',
      'usage',
      'message_stop',
    ])
  })

  it('omits message_stop when omitStop is set', async () => {
    const client = new MockModelClient([
      { text: 'half', omitStop: true },
    ])

    const events = await collect(client.stream(request))
    expect(events.map(e => e.type)).toEqual(['text_delta', 'usage'])
  })

  it('honors scripted usage and throws when the script is exhausted', async () => {
    const client = new MockModelClient([
      {
        usage: { inputTokens: 5, outputTokens: 6 },
      },
    ])

    const events = await collect(client.stream(request))
    expect(events[0]).toEqual({
      type: 'usage',
      usage: { inputTokens: 5, outputTokens: 6 },
    })

    await expect(collect(client.stream(request))).rejects.toThrow(/script exhausted/)
  })

  it('throws the scripted error when failWith is set', async () => {
    const client = new MockModelClient([
      { failWith: '400 模型不存在' },
      { text: '恢复' },
    ])

    await expect(collect(client.stream(request))).rejects.toThrow(/模型不存在/)
    await expect(collect(client.stream(request))).resolves.toHaveLength(3)
  })
})
