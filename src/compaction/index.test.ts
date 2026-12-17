import type { AgentMessage } from '../core/types'
import type { MemorySegment, MemoryStore } from '../memory/types'
import type { Session } from '../session/types'
import type { CompactionConfig } from './index'
import { describe, expect, it } from 'vitest'
import { UsageTracker } from '../core/usage'
import { MockModelClient } from '../model/mock'
import { HeuristicSummarizer } from './heuristic'
import { findCompactionBoundary, maybeAutoCompact } from './index'
import { ModelSummarizer } from './model-summarizer'

function plainUser(text: string): AgentMessage {
  return {
    role: 'user',
    content: [
      { type: 'text', text },
    ],
  }
}

function assistantToolPair(id: string): AgentMessage[] {
  return [
    {
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id,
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
          toolUseId: id,
          output: 'y',
          isError: false,
        },
      ],
    },
  ]
}

function makeSession(messages: AgentMessage[]): Session {
  return {
    version: 1,
    id: 's',
    createdAt: '2026-01-01',
    messages,
  }
}

describe('findCompactionBoundary', () => {
  it('lands on a plain user message so the kept side is API-valid', () => {
    const messages: AgentMessage[] = [
      plainUser('任务'),
      ...assistantToolPair('t1'),
      plainUser('继续'),
      ...assistantToolPair('t2'),
      {
        role: 'assistant',
        content: [
          { type: 'text', text: '完成' },
        ],
      },
    ]
    const boundary = findCompactionBoundary(messages, 4)
    const kept = messages.slice(boundary)

    expect(kept[0]?.role).toBe('user')
    expect(kept[0]?.content.every(b => b.type === 'text')).toBe(true)
  })

  it('returns -1 when no valid boundary exists', () => {
    const messages = [
      ...assistantToolPair('t1'),
      ...assistantToolPair('t2'),
    ]
    expect(findCompactionBoundary(messages, 2)).toBe(-1)
  })
})

describe('maybeAutoCompact', () => {
  const archived: MemorySegment[] = []
  const memory: MemoryStore = {
    async archive(input) {
      const segment: MemorySegment = {
        id: `${input.sessionId}#0001`,
        sessionId: input.sessionId,
        seq: 1,
        from: input.from,
        to: input.to,
        messageCount: input.to - input.from,
        sha256: 'deadbeef',
        createdAt: '2026-01-01T00:00:00.000Z',
        topic: '测试',
        rawPath: '/tmp/0001-full.json',
        bytes: 1,
      }
      archived.push(segment)
      return segment
    },
    async saveSummary() {
      return '/tmp/0001-summary.md'
    },
    async index() {
      return [...archived]
    },
    async search() {
      return []
    },
    async read() {
      return []
    },
  }

  const config: CompactionConfig = {
    maxMessages: 8,
    maxInputTokens: 100,
    summarizer: new HeuristicSummarizer(),
    memory,
  }

  it('does nothing below either threshold', async () => {
    const session = makeSession([
      plainUser('a'),
      plainUser('b'),
    ])
    const tracker = new UsageTracker()
    tracker.add({ inputTokens: 1000, outputTokens: 1 })

    expect(await maybeAutoCompact(session, config, tracker)).toBe(false)
    expect(session.messages).toHaveLength(2)
  })

  it('does nothing below the token threshold even with many messages', async () => {
    const session = makeSession(Array.from({ length: 20 }, (_, i) => plainUser(`消息 ${i}`)))
    const tracker = new UsageTracker()
    tracker.add({ inputTokens: 10, outputTokens: 1 })

    expect(await maybeAutoCompact(session, config, tracker)).toBe(false)
  })

  it('没有记忆库就不压缩:宁可上下文变长,也不销毁原文', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => plainUser(`消息 ${i}`))
    const session = makeSession(messages)
    const tracker = new UsageTracker()
    tracker.add({ inputTokens: 1000, outputTokens: 1 })

    const noMemory: CompactionConfig = { ...config, memory: undefined }
    expect(await maybeAutoCompact(session, noMemory, tracker)).toBe(false)
    expect(session.messages).toHaveLength(20)
  })

  it('compacts when both thresholds are met and keeps a valid prefix', async () => {
    const messages = [
      plainUser('读取并总结文件'),
    ]
    for (let i = 0; i < 10; i++)
      messages.push(...assistantToolPair(`t${i}`), plainUser(`继续第 ${i} 步`))
    const session = makeSession(messages)

    const tracker = new UsageTracker()
    tracker.add({ inputTokens: 1000, outputTokens: 1 })

    const compacted = await maybeAutoCompact(session, config, tracker)
    expect(compacted).toBe(true)
    expect(session.messages[0]?.role).toBe('system')
    expect(session.messages[0]?.content[0]).toMatchObject({ type: 'text' })
    const header = JSON.stringify(session.messages[0])
    expect(header).toContain('压缩')
    // 摘要里必须带归档指针,模型才知道去哪儿回查原文
    expect(header).toContain('s#0001')
    expect(session.messages.length).toBeLessThan(messages.length)
    expect(session.messages[1]?.role).toBe('user')
    expect(archived).toHaveLength(1)
  })

  it('配置 cwd 时归档带上工作目录,且支持函数形式取当前值', async () => {
    const messages = [
      plainUser('读取并总结文件'),
    ]
    for (let i = 0; i < 10; i++)
      messages.push(...assistantToolPair(`t${i}`), plainUser(`继续第 ${i} 步`))
    const session = makeSession(messages)
    const tracker = new UsageTracker()
    tracker.add({ inputTokens: 1000, outputTokens: 1 })

    let capturedCwd: string | undefined
    const spyMemory: MemoryStore = {
      ...memory,
      archive: async (input) => {
        capturedCwd = input.cwd
        return memory.archive(input)
      },
    }
    await maybeAutoCompact(session, {
      ...config,
      memory: spyMemory,
      cwd: () => '/tmp/当前组',
    }, tracker)
    expect(capturedCwd).toBe('/tmp/当前组')

    // 字符串形式同样透传
    const session2 = makeSession(messages)
    const tracker2 = new UsageTracker()
    tracker2.add({ inputTokens: 1000, outputTokens: 1 })
    await maybeAutoCompact(session2, { ...config, memory: spyMemory, cwd: '/tmp/字符串组' }, tracker2)
    expect(capturedCwd).toBe('/tmp/字符串组')
  })

  it('归档失败则放弃压缩,上下文原样保留', async () => {
    const messages = Array.from({ length: 20 }, (_, i) => plainUser(`消息 ${i}`))
    const session = makeSession(messages)
    const tracker = new UsageTracker()
    tracker.add({ inputTokens: 1000, outputTokens: 1 })

    const broken: CompactionConfig = {
      ...config,
      memory: {
        ...memory,
        archive: async () => {
          throw new Error('disk full')
        },
      },
    }
    expect(await maybeAutoCompact(session, broken, tracker)).toBe(false)
    expect(session.messages).toHaveLength(20)
  })

  it('returns false without config', async () => {
    const session = makeSession([
      plainUser('a'),
    ])
    expect(await maybeAutoCompact(session)).toBe(false)
  })
})

describe('summarizers', () => {
  it('heuristic summarizer extracts scope, request, files and timeline', async () => {
    const messages: AgentMessage[] = [
      plainUser('帮我重构 src/core/loop.ts'),
      ...assistantToolPair('t1'),
      plainUser('顺便看看 README.md'),
    ]
    const summary = await new HeuristicSummarizer().summarize(messages)

    expect(summary).toContain('任务范围')
    expect(summary).toContain('src/core/loop.ts')
    expect(summary).toContain('最近用户请求')
    expect(summary).toContain('时间线')
  })

  it('model summarizer feeds a transcript and returns the text answer', async () => {
    const client = new MockModelClient([
      { text: '压缩后的摘要' },
    ])
    const summary = await new ModelSummarizer(() => client, () => 'mock').summarize([
      plainUser('长对话'),
    ])

    expect(summary).toBe('压缩后的摘要')
  })
})
