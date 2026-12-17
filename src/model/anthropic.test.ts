// @env node
import type { Buffer } from 'node:buffer'
import type { IncomingMessage, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { AgentEvent } from '../core/types'
import type { ModelRequest } from './types'
import { createServer } from 'node:http'
import { afterAll, describe, expect, it } from 'vitest'
import { AnthropicClient } from './anthropic'

interface SseEvent { event: string, data: Record<string, unknown> }
interface RunningServer { baseURL: string, close: () => Promise<void> }

async function startSseServer(
  events: SseEvent[],
  onRequest?: (body: Record<string, unknown>) => void,
  onMeta?: (req: IncomingMessage) => void,
): Promise<RunningServer> {
  const server: Server = createServer((req, res) => {
    onMeta?.(req)
    let body = ''
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
    })
    req.on('end', () => {
      onRequest?.(JSON.parse(body) as Record<string, unknown>)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const event of events)
        res.write(`event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`)
      res.end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}

const servers: RunningServer[] = []
afterAll(async () => {
  for (const server of servers)
    await server.close()
})

async function serve(events: SseEvent[], onRequest?: (body: Record<string, unknown>) => void): Promise<AnthropicClient> {
  const server = await startSseServer(events, onRequest)
  servers.push(server)
  return new AnthropicClient({ apiKey: 'test-key', baseURL: server.baseURL, maxRetries: 0 })
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const event of events)
    out.push(event)
  return out
}

const messageStart = {
  type: 'message_start',
  message: {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'test',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 12, output_tokens: 1 },
  },
}

describe('anthropicClient', () => {
  it('streams text deltas then yields usage and message_stop from the final message', async () => {
    const client = await serve([
      { event: 'message_start', data: messageStart },
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: '你好' },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: '世界' },
        },
      },
      {
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index: 0 },
      },
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 7 },
        },
      },
      {
        event: 'message_stop',
        data: { type: 'message_stop' },
      },
    ])

    const events = await collect(client.stream(requestOf()))
    expect(events.map(e => e.type)).toEqual([
      'text_delta',
      'text_delta',
      'usage',
      'message_stop',
    ])
    expect(events[0]).toEqual({ type: 'text_delta', text: '你好' })
    expect(events[2]).toEqual({
      type: 'usage',
      usage: { inputTokens: 12, outputTokens: 7 },
    })
  })

  it('emits thinking and signature deltas in stream order before text', async () => {
    const client = await serve([
      { event: 'message_start', data: messageStart },
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '' },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: '想一想' },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'signature_delta', signature: 'sig123' },
        },
      },
      {
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index: 0 },
      },
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'text', text: '' },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: '答案' },
        },
      },
      {
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index: 1 },
      },
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 9 },
        },
      },
      {
        event: 'message_stop',
        data: { type: 'message_stop' },
      },
    ])

    const events = await collect(client.stream(requestOf()))
    expect(events.map(e => e.type)).toEqual([
      'thinking_delta',
      'signature_delta',
      'text_delta',
      'usage',
      'message_stop',
    ])
    expect(events[0]).toEqual({ type: 'thinking_delta', text: '想一想' })
    expect(events[1]).toEqual({ type: 'signature_delta', signature: 'sig123' })
  })

  it('yields complete tool_use blocks from the final message', async () => {
    const client = await serve([
      { event: 'message_start', data: messageStart },
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 0,
          content_block: {
            type: 'tool_use',
            id: 'tu_1',
            name: 'echo',
            input: {},
          },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '{"message":"hi"}' },
        },
      },
      {
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index: 0 },
      },
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'tool_use', stop_sequence: null },
          usage: { output_tokens: 5 },
        },
      },
      {
        event: 'message_stop',
        data: { type: 'message_stop' },
      },
    ])

    const events = await collect(client.stream(requestOf()))
    expect(events[0]).toEqual({
      type: 'tool_use',
      id: 'tu_1',
      name: 'echo',
      input: { message: 'hi' },
    })
    expect(events.map(e => e.type)).toEqual(['tool_use', 'usage', 'message_stop'])
  })

  it('converts session messages, thinking config and tools into the API request', async () => {
    const bodies: Record<string, unknown>[] = []
    const client = await serve([
      { event: 'message_start', data: messageStart },
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'ok' },
        },
      },
      {
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index: 0 },
      },
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 2 },
        },
      },
      {
        event: 'message_stop',
        data: { type: 'message_stop' },
      },
    ], (body) => {
      bodies.push(body)
    })

    const request = requestOf({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '问题' },
          ],
        },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', text: '推理', signature: 'sig' },
            {
              type: 'tool_use',
              id: 'tu_9',
              name: 'echo',
              input: { message: 'x' },
            },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              toolUseId: 'tu_9',
              output: 'done',
              isError: true,
            },
          ],
        },
      ],
    })
    await collect(client.stream(request))

    expect(bodies).toHaveLength(1)
    const body = bodies[0] as {
      model: string
      system: string
      max_tokens: number
      thinking: { type: string }
      tools: Array<{ name: string }>
      messages: Array<{ role: string, content: Array<Record<string, unknown>> }>
    }
    expect(body.model).toBe('test-model')
    expect(body.system).toBe('sys')
    expect(body.max_tokens).toBe(100)
    expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' })
    expect(body.tools[0]?.name).toBe('echo')
    expect(body.messages[1]?.content[0]).toEqual({ type: 'thinking', thinking: '推理', signature: 'sig' })
    expect(body.messages[1]?.content[1]).toEqual({
      type: 'tool_use',
      id: 'tu_9',
      name: 'echo',
      input: { message: 'x' },
    })
    expect(body.messages[2]?.content[0]).toEqual({
      type: 'tool_result',
      tool_use_id: 'tu_9',
      content: 'done',
      is_error: true,
    })
  })

  it('merges consecutive user messages (injected input) to keep roles alternating', async () => {
    const bodies: Record<string, unknown>[] = []
    const client = await serve([
      { event: 'message_start', data: messageStart },
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'ok' },
        },
      },
      {
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index: 0 },
      },
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 2 },
        },
      },
      {
        event: 'message_stop',
        data: { type: 'message_stop' },
      },
    ], (body) => {
      bodies.push(body)
    })

    const request = requestOf({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '第一问' },
          ],
        },
        // injectMessage 在运行中追加的独立 user 消息:请求层必须合并,否则违反角色交替
        {
          role: 'user',
          content: [
            { type: 'text', text: '运行中补充' },
          ],
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: '回答' },
          ],
        },
      ],
    })
    await collect(client.stream(request))

    expect(bodies).toHaveLength(1)
    const body = bodies[0] as { messages: Array<{ role: string, content: Array<Record<string, unknown>> }> }
    expect(body.messages).toHaveLength(2)
    expect(body.messages[0]?.role).toBe('user')
    expect(body.messages[0]?.content).toEqual([
      { type: 'text', text: '第一问' },
      { type: 'text', text: '运行中补充' },
    ])
    expect(body.messages[1]?.role).toBe('assistant')
  })

  it('merges a leading system message into the system param', async () => {
    const bodies: Record<string, unknown>[] = []
    const client = await serve([
      { event: 'message_start', data: messageStart },
      {
        event: 'content_block_start',
        data: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        },
      },
      {
        event: 'content_block_delta',
        data: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'ok' },
        },
      },
      {
        event: 'content_block_stop',
        data: { type: 'content_block_stop', index: 0 },
      },
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 2 },
        },
      },
      {
        event: 'message_stop',
        data: { type: 'message_stop' },
      },
    ], (body) => {
      bodies.push(body)
    })

    const request = requestOf({
      system: '基础提示词',
      messages: [
        {
          role: 'system',
          content: [
            { type: 'text', text: '压缩摘要续接' },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: '问题' },
          ],
        },
      ],
    })
    await collect(client.stream(request))

    const body = bodies[0] as { system: string, messages: Array<{ role: string }> }
    expect(body.system).toContain('基础提示词')
    expect(body.system).toContain('压缩摘要续接')
    expect(body.messages.map(m => m.role)).toEqual(['user'])
  })

  it('throws on refusal stop reason', async () => {
    const client = await serve([
      { event: 'message_start', data: messageStart },
      {
        event: 'message_delta',
        data: {
          type: 'message_delta',
          delta: { stop_reason: 'refusal', stop_sequence: null },
          usage: { output_tokens: 1 },
        },
      },
      {
        event: 'message_stop',
        data: { type: 'message_stop' },
      },
    ])

    await expect(collect(client.stream(requestOf()))).rejects.toThrow(/refused/)
  })

  it('uses the full URL as-is without appending /v1/messages', async () => {
    let seenPath = ''
    let seenAuth = ''
    const server = await startSseServer(
      [
        { event: 'message_start', data: messageStart },
        {
          event: 'message_stop',
          data: { type: 'message_stop' },
        },
      ],
      undefined,
      (req) => {
        seenPath = req.url ?? ''
        seenAuth = String(req.headers.authorization ?? '')
      },
    )
    servers.push(server)
    const client = new AnthropicClient({
      apiKey: 'test-key',
      baseURL: `${server.baseURL}/v1/v1/messages`,
      fullURL: true,
      maxRetries: 0,
    })

    await collect(client.stream(requestOf()))
    expect(seenPath).toBe('/v1/v1/messages')
    expect(seenAuth).toBe('Bearer test-key')
  })

  it('sends x-api-key instead of Bearer when authField is API_KEY', async () => {
    let seenXKey = ''
    let seenAuth = ''
    const server = await startSseServer(
      [
        { event: 'message_start', data: messageStart },
        {
          event: 'message_stop',
          data: { type: 'message_stop' },
        },
      ],
      undefined,
      (req) => {
        seenXKey = String(req.headers['x-api-key'] ?? '')
        seenAuth = String(req.headers.authorization ?? '')
      },
    )
    servers.push(server)
    const client = new AnthropicClient({
      apiKey: 'test-key',
      baseURL: server.baseURL,
      authField: 'API_KEY',
      maxRetries: 0,
    })

    await collect(client.stream(requestOf()))
    expect(seenXKey).toBe('test-key')
    expect(seenAuth).toBe('')
  })
})

function requestOf(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    model: 'test-model',
    system: 'sys',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: '问题' },
        ],
      },
    ],
    tools: [
      {
        name: 'echo',
        description: 'd',
        inputSchema: { type: 'object' },
      },
    ],
    maxTokens: 100,
    ...overrides,
  }
}
