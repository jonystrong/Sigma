import type { AgentMessage } from '../core/types'
// @env node
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { UsageTracker } from '../core/usage'
import { estimateTokens, listSessions, loadSessionFile, saveSession } from './store'
import { createSession } from './types'

function sampleMessages(): AgentMessage[] {
  return [
    {
      role: 'user',
      content: [
        { type: 'text', text: '帮我读文件' },
      ],
    },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', text: '思考', signature: 'sig' },
        {
          type: 'tool_use',
          id: 't1',
          name: 'read_file',
          input: { path: 'a.txt' },
        },
      ],
      usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5 },
    },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          toolUseId: 't1',
          output: '内容',
          isError: false,
        },
      ],
    },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: '读完了' },
      ],
      usage: { inputTokens: 200, outputTokens: 10 },
    },
  ]
}

describe('sessionStore', () => {
  it('roundtrips a session field by field', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-sess-'))
    const session = createSession()
    session.messages = sampleMessages()

    const file = await saveSession(session, dir)
    const restored = await loadSessionFile(file)

    expect(restored.id).toBe(session.id)
    expect(restored.createdAt).toBe(session.createdAt)
    expect(restored.messages).toEqual(session.messages)
  })

  it('rejects unknown fields, bad roles and bad blocks strictly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-sess-'))
    const base = {
      version: 1,
      id: 'x',
      createdAt: '2026-01-01',
      messages: [],
    }

    const cases = [
      { ...base, extra: true },
      { ...base, id: 42 },
      {
        ...base,
        messages: [
          { role: 'robot', content: [] },
        ],
      },
      {
        ...base,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'spell', text: 'x' },
            ],
          },
        ],
      },
      { ...base, version: 2 },
    ]

    for (const [index, payload] of cases.entries()) {
      const file = join(dir, `bad-${index}.json`)
      await writeFile(file, JSON.stringify(payload), 'utf8')
      await expect(loadSessionFile(file)).rejects.toThrow(/strict validation/)
    }

    await writeFile(join(dir, 'broken.json'), '{oops', 'utf8')
    await expect(loadSessionFile(join(dir, 'broken.json'))).rejects.toThrow(/not valid JSON/)
  })

  it('rebuilds usage from embedded assistant messages', () => {
    const tracker = UsageTracker.fromSession(sampleMessages())
    expect(tracker.snapshot()).toEqual({ inputTokens: 300, outputTokens: 30, cacheReadTokens: 5 })
  })

  it('lists sessions by recency and flags corrupt files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-sess-'))
    const a = createSession()
    a.messages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '第一个会话的问题' },
        ],
      },
    ]
    await saveSession(a, dir)
    await writeFile(join(dir, 'corrupt.json'), 'not-json', 'utf8')

    const summaries = await listSessions(dir)
    expect(summaries.some(s => s.messageCount === -1 && s.preview.includes('损坏'))).toBe(true)
    const good = summaries.find(s => s.messageCount === 1)
    expect(good?.preview).toContain('第一个会话')
  })

  it('estimates tokens at chars/4 for threshold checks', () => {
    const messages: AgentMessage[] = [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: 'a'.repeat(400),
          },
        ],
      },
    ]
    expect(estimateTokens(messages)).toBe(100)
  })
})
