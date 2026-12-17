import type { TraceInput } from './trace'
import { describe, expect, it } from 'vitest'
import { MemoryCheckpointStore } from './checkpoint'
import { TurnController } from './controller'

function makeController(trace: TraceInput[] = []) {
  const checkpoints = new MemoryCheckpointStore()
  const controller = new TurnController({
    sessionId: 'sess-1',
    cwd: () => '/sandbox',
    checkpoints,
    trace: {
      record: async (event) => {
        trace.push(event)
      },
    },
  })
  return { controller, checkpoints, trace }
}

describe('turnController', () => {
  it('begin 先做 ingest 再做 plan,并给一步兜底计划', () => {
    const { controller, trace } = makeController()
    const plan = controller.begin('把 loop 拆成两段\n要求:行为不变')

    expect(plan.brief.goal).toContain('把 loop 拆成两段')
    expect(plan.brief.acceptance.some(item => item.includes('行为不变'))).toBe(true)
    expect(plan.steps).toHaveLength(1)
    expect(plan.steps[0]?.doneWhen.length).toBeGreaterThan(0)
    expect(plan.phase).toBe('plan')
    expect(trace.map(item => item.kind)).toEqual(['phase', 'phase'])
  })

  it('plan_write 覆盖计划,已完成的同名步骤保留状态', () => {
    const { controller } = makeController()
    controller.begin('做三件事')
    const title = controller.read()?.steps[0]?.title ?? ''
    controller.recordVerification({
      stepId: 's1',
      ok: true,
      attempts: 1,
      syntax: [],
      doneWhen: [],
      notes: [],
      escalated: false,
    })
    const first = controller.update('s1', { status: 'done' })
    expect(first.steps[0]?.status).toBe('done')

    const rewritten = controller.write([
      {
        title,
        doneWhen: ['ok'],
      },
      {
        title: '第二步',
        doneWhen: ['ok'],
      },
    ])

    expect(rewritten.steps).toHaveLength(2)
    expect(rewritten.steps[0]?.status).toBe('done')
    expect(rewritten.steps[1]?.status).toBe('pending')
  })

  it('没校验就标 done 会被拒绝(假完成进不来)', () => {
    const { controller } = makeController()
    controller.begin('做三件事')
    expect(() => controller.update('s1', { status: 'done' })).toThrow(/verify_step/)
  })

  it('挂起项被后续命中时接回队列并记下路径', () => {
    const { controller } = makeController()
    controller.begin('改 memory store')
    const plan = controller.write([
      {
        title: '改 memory store',
        doneWhen: ['测试通过'],
        inputs: ['memory store'],
      },
      {
        title: '跑测试',
        doneWhen: ['绿'],
      },
    ])
    const suspended = plan.steps[0]
    if (!suspended)
      throw new Error('缺少步骤')
    controller.update(suspended.id, { status: 'suspended' })
    const resolved = controller.resolveSuspended('memory store', { path: '/repo/src/memory/store.ts', score: 0.92 })
    expect(resolved).toBe(suspended.id)
    const after = controller.read()?.steps.find(item => item.id === suspended.id)
    expect(after?.suspended).toBeUndefined()
    expect(after?.reused).toBe('/repo/src/memory/store.ts')
    expect(after?.evidence[0]).toContain('memory/store.ts')
  })

  it('计划最多 12 步,超出直接截断', () => {
    const { controller } = makeController()
    controller.begin('很多事')
    const many = Array.from({ length: 20 }, (_, index) => ({
      title: `步骤 ${index}`,
      doneWhen: ['ok'],
    }))

    expect(controller.write(many).steps).toHaveLength(12)
  })

  it('暂停时写断点:计划快照与半截文本都在里面', async () => {
    const { controller, checkpoints } = makeController()
    controller.begin('改点东西')
    controller.startStep('s1')
    controller.requestPause('pause')

    const checkpoint = await controller.saveCheckpoint(20, { stepId: 's1', text: '正在改 engine.ts' })

    expect(checkpoint?.mode).toBe('paused')
    expect(checkpoint?.messagesLength).toBe(20)
    expect(checkpoint?.partial?.text).toContain('engine.ts')
    expect((await checkpoints.load('sess-1'))?.planHash).toBe(checkpoint?.planHash)
  })

  it('restore 接回计划,当前步骤回到 running', () => {
    const { controller } = makeController()
    controller.begin('改点东西')
    controller.update('s1', { status: 'waiting-user' })
    const checkpoint = controller.snapshot()
    const saved = {
      version: 1 as const,
      sessionId: 'sess-1',
      turnId: checkpoint.turnId,
      phase: 'act' as const,
      stepId: 's1',
      messagesLength: 4,
      planHash: 'x',
      plan: checkpoint,
      createdAt: new Date().toISOString(),
    }

    const restored = controller.restore(saved)

    expect(restored.steps[0]?.status).toBe('running')
    expect(controller.shouldPause()).toBe(false)
  })

  it('closeOpenSteps 把没做完的步骤如实标成 failed/skipped', () => {
    const { controller } = makeController()
    controller.begin('两件事')
    controller.write([
      {
        title: 'a',
        doneWhen: ['ok'],
      },
      {
        title: 'b',
        doneWhen: ['ok'],
      },
    ])
    controller.startStep('s1')

    const closed = controller.closeOpenSteps()
    const statuses = controller.snapshot().steps.map(step => step.status)

    expect(closed).toEqual(['s1', 's2'])
    expect(statuses).toEqual(['failed', 'skipped'])
  })
})
