// @env node
import type { Checkpoint, TurnPlan } from './types'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkResume, FileCheckpointStore, MemoryCheckpointStore, planHash } from './checkpoint'

function plan(steps: string[] = ['改引擎']): TurnPlan {
  return {
    turnId: 't-1',
    brief: {
      goal: '改引擎',
      constraints: [],
      inputs: [],
      acceptance: [
        '改引擎',
      ],
      ambiguities: [],
    },
    steps: steps.map((title, index) => ({
      id: `s${index + 1}`,
      title,
      intent: title,
      doneWhen: [
        title,
      ],
      inputs: [],
      risk: 'reversible' as const,
      status: 'pending' as const,
      evidence: [],
    })),
    phase: 'act',
  }
}

function checkpointOf(overrides: Partial<Checkpoint> = {}): Checkpoint {
  const turnPlan = plan()
  return {
    version: 1,
    sessionId: 'sess-1',
    turnId: 't-1',
    phase: 'act',
    stepId: 's1',
    messagesLength: 12,
    planHash: planHash(turnPlan),
    plan: turnPlan,
    createdAt: new Date().toISOString(),
    mode: 'paused',
    ...overrides,
  }
}

describe('planHash', () => {
  it('只认步骤骨架:改文案不变,换步骤才变', () => {
    const base = planHash(plan())
    const renamed = planHash(plan())
    expect(base).toBe(renamed)

    const added = planHash(plan(['改引擎', '补测试']))
    expect(added).not.toBe(base)
  })
})

describe('checkResume', () => {
  it('计划与消息长度都对得上才放行', () => {
    const turnPlan = plan()
    expect(checkResume(checkpointOf(), turnPlan, 12)).toEqual({ ok: true })
  })

  it('断点之后又长出消息:提示从当前上下文继续', () => {
    const verdict = checkResume(checkpointOf(), plan(), 15)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok)
      expect(verdict.hint).toBe('continue')
  })

  it('上下文被回滚到比断点还短:拒绝续跑', () => {
    const verdict = checkResume(checkpointOf(), plan(), 3)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok)
      expect(verdict.hint).toBe('rerun')
  })

  it('计划换了:拒绝续跑', () => {
    const verdict = checkResume(checkpointOf(), plan(['换了一件事']), 12)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok)
      expect(verdict.hint).toBe('rerun')
  })
})

describe('fileCheckpointStore', () => {
  let dir = ''

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sigma-cp-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('保存后可读回,clear 之后读不到', async () => {
    const store = new FileCheckpointStore(dir)
    await store.save(checkpointOf())

    const loaded = await store.load('sess-1')
    expect(loaded?.turnId).toBe('t-1')
    expect(loaded?.plan?.steps).toHaveLength(1)

    await store.clear('sess-1')
    expect(await store.load('sess-1')).toBeNull()
  })

  it('脏文件当没有断点,不让半个 JSON 引发续跑', async () => {
    const store = new FileCheckpointStore(dir)
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(dir, 'sess-2.json'), '{"version":1,"sessionId":', 'utf8')

    expect(await store.load('sess-2')).toBeNull()
  })

  it('list 按时间倒序返回全部断点', async () => {
    const store = new FileCheckpointStore(dir)
    await store.save(checkpointOf({ sessionId: 'a', createdAt: '2026-12-01T00:00:00.000Z' }))
    await store.save(checkpointOf({ sessionId: 'b', createdAt: '2026-12-02T00:00:00.000Z' }))

    const all = await store.list()
    expect(all.map(item => item.sessionId)).toEqual(['b', 'a'])
  })
})

describe('memoryCheckpointStore', () => {
  it('同会话只保留最新一条', async () => {
    const store = new MemoryCheckpointStore()
    await store.save(checkpointOf({ turnId: 't-1' }))
    await store.save(checkpointOf({ turnId: 't-2' }))

    const loaded = await store.load('sess-1')
    expect(loaded?.turnId).toBe('t-2')
    expect(await store.list()).toHaveLength(1)
  })
})
