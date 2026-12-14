import type { AgentMessage } from '../core/types'
// @env node
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { UsageTracker } from '../core/usage'
import { estimateTokens, listSessions, loadSessionFile, saveSession, searchSessions } from './store'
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
    const session = createSession('/tmp/project-a')
    session.messages = sampleMessages()

    const file = await saveSession(session, dir)
    const restored = await loadSessionFile(file)

    expect(restored.id).toBe(session.id)
    expect(restored.createdAt).toBe(session.createdAt)
    expect(restored.cwd).toBe('/tmp/project-a')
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
    const a = createSession('/tmp/project-a')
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
    expect(good?.cwd).toBe('/tmp/project-a')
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

  it('finds a keyword across sessions and skips corrupt files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-search-'))
    const hit = createSession('/tmp/project-a')
    hit.title = '储能大屏'
    hit.messages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '帮我看看   PCS   设备状态' },
        ],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'tu1',
            name: 'FSRead',
            input: {
              path: 'pcs.ts',
            },
          },
        ],
      },
    ]
    await saveSession(hit, dir)
    const miss = createSession('/tmp/project-b')
    miss.messages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '完全无关的内容' },
        ],
      },
    ]
    await saveSession(miss, dir)
    await writeFile(join(dir, 'corrupt.json'), 'not-json', 'utf8')

    const results = await searchSessions('设备状态', dir)
    expect(results).toHaveLength(1)
    expect(results[0]?.sessionId).toBe(hit.id)
    expect(results[0]?.title).toBe('储能大屏')
    expect(results[0]?.cwd).toBe('/tmp/project-a')
    expect(results[0]?.snippet).toContain('设备状态')

    // 工具入参也在检索范围内(同一会话的两条消息各算一处)
    const byInput = await searchSessions('pcs.ts', dir)
    expect(byInput).toHaveLength(1)
    expect(byInput[0]?.sessionId).toBe(hit.id)

    // 工具名同样可检索
    expect((await searchSessions('FSRead', dir)).length).toBe(1)
    expect(await searchSessions('   ', dir)).toEqual([])
  })
})

describe('compressTitle', () => {
  it('picks the first non-empty line, collapses whitespace and truncates', async () => {
    const { compressTitle } = await import('./store')
    expect(compressTitle('  帮我重构\n\n一下 loop 模块  ')).toBe('帮我重构 一下 loop 模块')
    const long = compressTitle('a'.repeat(40))
    expect(long.length).toBe(25)
    expect(long.endsWith('…')).toBe(true)
    expect(compressTitle('   ')).toBe('新会话')
  })
})
