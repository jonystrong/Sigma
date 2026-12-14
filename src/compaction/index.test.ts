import type { AgentMessage } from '../core/types'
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
  const config: CompactionConfig = {
    maxMessages: 8,
    maxInputTokens: 100,
    summarizer: new HeuristicSummarizer(),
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
    expect(JSON.stringify(session.messages[0])).toContain('压缩')
    expect(session.messages.length).toBeLessThan(messages.length)
    expect(session.messages[1]?.role).toBe('user')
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
