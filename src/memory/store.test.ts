// @env node
import type { AgentMessage } from '../core/types'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FileMemoryStore } from './store'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function makeStore() {
  const root = await mkdtemp(join(tmpdir(), 'sigma-memory-'))
  dirs.push(root)
  return {
    root,
    store: new FileMemoryStore(root),
  }
}

function user(text: string): AgentMessage {
  return {
    role: 'user',
    content: [
      { type: 'text', text },
    ],
  }
}

describe('fileMemoryStore', () => {
  it('archive 落盘原文并建索引', async () => {
    const { root, store } = await makeStore()
    const messages = [
      user('帮我修 500 报错'),
      user('日志里有 ECONNREFUSED'),
    ]

    const segment = await store.archive({
      sessionId: 'abc',
      messages,
      from: 0,
      to: 2,
    })

    expect(segment.id).toBe('abc#0001')
    expect(segment.topic).toContain('500')
    const raw = await readFile(join(root, 'abc', '0001-full.json'), 'utf8')
    expect(JSON.parse(raw)).toHaveLength(2)
    const index = await store.index()
    expect(index.map(s => s.id)).toEqual(['abc#0001'])
    const md = await readFile(join(root, 'INDEX.md'), 'utf8')
    expect(md).toContain('abc#0001')
  })

  it('read 能按区间取回原文', async () => {
    const { store } = await makeStore()
    const messages = [
      user('a'),
      user('b'),
      user('c'),
    ]
    const segment = await store.archive({
      sessionId: 's1',
      messages,
      from: 0,
      to: 3,
    })

    expect(await store.read(segment.id)).toHaveLength(3)
    const slice = await store.read(segment.id, [1, 2])
    expect(slice).toHaveLength(1)
    expect((slice[0]!.content[0] as { text: string }).text).toBe('b')
  })

  it('search 命中关键词并返回指针与片段', async () => {
    const { store } = await makeStore()
    await store.archive({
      sessionId: 's2',
      messages: [
        user('定位 ECONNREFUSED 的来源'),
      ],
      from: 0,
      to: 1,
    })
    await store.archive({
      sessionId: 's2',
      messages: [
        user('无关内容'),
      ],
      from: 0,
      to: 1,
    })

    const hits = await store.search('econnrefused')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.segmentId).toBe('s2#0001')
    expect(hits[0]!.snippet).toContain('ECONNREFUSED')
  })

  it('search 按 cwd 隔离:只返回同工作组的归档,旧的无 cwd 段仍可见', async () => {
    const { store } = await makeStore()
    const dirA = await mkdtemp(join(tmpdir(), 'sigma-mem-A-'))
    const dirB = await mkdtemp(join(tmpdir(), 'sigma-mem-B-'))
    dirs.push(dirA, dirB)
    await store.archive({
      sessionId: 'grpA',
      cwd: dirA,
      messages: [
        user('共享关键词 ALPHAONLY'),
      ],
      from: 0,
      to: 1,
    })
    await store.archive({
      sessionId: 'grpB',
      cwd: dirB,
      messages: [
        user('共享关键词 ALPHAONLY'),
      ],
      from: 0,
      to: 1,
    })
    // 旧数据:没有 cwd,任何组都应能看到
    await store.archive({
      sessionId: 'legacy',
      messages: [
        user('共享关键词 ALPHAONLY'),
      ],
      from: 0,
      to: 1,
    })

    const inA = await store.search('ALPHAONLY', { cwd: dirA })
    expect(inA.map(h => h.sessionId).sort()).toEqual(['grpA', 'legacy'])

    const inB = await store.search('ALPHAONLY', { cwd: dirB })
    expect(inB.map(h => h.sessionId).sort()).toEqual(['grpB', 'legacy'])

    // 不传 cwd 时保持旧行为,全部可见
    const all = await store.search('ALPHAONLY')
    expect(all).toHaveLength(3)
  })

  it('saveSummary 写 md 并把指针回填索引', async () => {
    const { store } = await makeStore()
    const segment = await store.archive({
      sessionId: 's3',
      messages: [
        user('任务'),
      ],
      from: 0,
      to: 1,
    })
    const path = await store.saveSummary(segment, '摘要正文')

    expect(path).toContain('0001-summary.md')
    const md = await readFile(path, 'utf8')
    expect(md).toContain('摘要正文')
    expect(md).toContain(segment.id)
    const [entry] = await store.index()
    expect(entry!.summaryPath).toBe(path)
  })

  it('索引损坏按空处理,不抛错', async () => {
    const { root, store } = await makeStore()
    await writeFile(join(root, 'index.json'), '{broken', 'utf8')
    expect(await store.index()).toEqual([])
  })

  it('同一会话序号递增', async () => {
    const { store } = await makeStore()
    await store.archive({
      sessionId: 's4',
      messages: [
        user('一'),
      ],
      from: 0,
      to: 1,
    })
    const second = await store.archive({
      sessionId: 's4',
      messages: [
        user('二'),
      ],
      from: 0,
      to: 1,
    })
    expect(second.id).toBe('s4#0002')
  })
})
