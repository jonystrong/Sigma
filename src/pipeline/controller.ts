// @env node
import type { CheckpointStore } from './checkpoint'
import type { TraceSink } from './trace'
import type {
  Checkpoint,
  InterruptMode,
  Phase,
  PlanBridge,
  PlanStep,
  PlanStepInput,
  Sensitivity,
  StepPatch,
  StepStatus,
  TaskBrief,
  TurnPlan,
} from './types'
import { defaultStepInputs, ingestBrief } from './brief'
import { planHash } from './checkpoint'
import { NULL_TRACE } from './trace'
import { MAX_PLAN_STEPS } from './types'

export interface TurnControllerOptions {
  sessionId: string
  /** 工作目录可能随会话切换:传函数,别在构造时烤死 */
  cwd: string | (() => string)
  checkpoints?: CheckpointStore
  trace?: TraceSink
  /** 计划/阶段变化:UI 步骤时间线靠这个回调拿快照 */
  onPlan?: (plan: TurnPlan) => void
  onNotice?: (text: string, level: 'info' | 'warn') => void
}

/** 步骤 id 只保证回合内唯一,跨回合靠 turnId 区分 */
function stepId(index: number): string {
  return `s${index + 1}`
}

interface StepSeed {
  title: string
  intent?: string
  doneWhen: string[]
  inputs?: string[]
  risk?: Sensitivity
}

function toStep(input: StepSeed, index: number): PlanStep {
  return {
    id: stepId(index),
    title: input.title,
    intent: input.intent ?? input.title,
    doneWhen: input.doneWhen.length > 0
      ? input.doneWhen
      : [
          input.title,
        ],
    inputs: input.inputs ?? [],
    risk: input.risk ?? 'reversible',
    status: 'pending',
    evidence: [],
  }
}

/**
 * 一个回合的流水线状态机:计划、阶段、步骤状态、断点、trace 都归它管。
 * 它是宿主侧对象,不是工具:模型只能通过 plan_write 读写计划,不能碰断点与 trace。
 */
export class TurnController implements PlanBridge {
  plan: TurnPlan | null = null
  private turn: string = ''
  private paused = false
  private interruptMode: InterruptMode | null = null

  constructor(private readonly options: TurnControllerOptions) {}

  get turnId(): string {
    return this.turn
  }

  get trace(): TraceSink {
    return this.options.trace ?? NULL_TRACE
  }

  private cwd(): string {
    return typeof this.options.cwd === 'function'
      ? this.options.cwd()
      : this.options.cwd
  }

  get interrupted(): InterruptMode | null {
    return this.interruptMode
  }

  /** ingest → plan:把 message 压成 brief,并给出兜底计划(模型可用 plan_write 覆盖) */
  begin(userInput: string, attachments?: string[]): TurnPlan {
    this.turn = `t-${Date.now().toString(36)}`
    this.paused = false
    this.interruptMode = null
    const brief: TaskBrief = ingestBrief(userInput, {
      cwd: this.cwd(),
      attachments: attachments ?? [],
    })
    this.plan = {
      turnId: this.turn,
      brief,
      steps: defaultStepInputs(brief).map(toStep),
      phase: 'ingest',
    }
    void this.trace.record({
      turnId: this.turn,
      kind: 'phase',
      phase: 'ingest',
      payload: {
        goal: brief.goal,
        acceptance: brief.acceptance,
        inputs: brief.inputs.length,
        ambiguities: brief.ambiguities.length,
      },
    })
    this.moveTo('plan')
    return this.snapshot()
  }

  /** plan_write:模型重写计划时整体替换,旧步骤状态一律作废(不继承隐式状态) */
  write(steps: PlanStepInput[]): TurnPlan {
    if (!this.plan)
      throw new Error('还没有开始回合,无法写计划')
    const limited = steps.slice(0, MAX_PLAN_STEPS)
    const previous = new Map(this.plan.steps.map(step => [step.title, step]))
    this.plan.steps = limited.map((input, index) => {
      const step = toStep(input, index)
      const old = previous.get(step.title)
      if (old && old.status === 'done')
        step.status = 'done'
      return step
    })
    this.plan.currentStepId = undefined
    void this.trace.record({
      turnId: this.turn,
      kind: 'step',
      phase: this.plan.phase,
      payload: {
        action: 'plan',
        steps: this.plan.steps.map(step => step.title),
      },
    })
    return this.snapshot()
  }

  update(stepIdToPatch: string, patch: StepPatch): TurnPlan {
    const step = this.plan?.steps.find(item => item.id === stepIdToPatch)
    if (!step)
      throw new Error(`没有步骤 ${stepIdToPatch}`)
    if (patch.status)
      this.applyStatus(step, patch.status)
    if (patch.evidence) {
      for (const item of patch.evidence) {
        if (!step.evidence.includes(item))
          step.evidence.push(item)
      }
    }
    if (patch.reused)
      step.reused = patch.reused
    void this.trace.record({
      turnId: this.turn,
      kind: 'step',
      phase: this.plan?.phase ?? 'plan',
      stepId: step.id,
      status: step.status,
      payload: {
        title: step.title,
        evidence: step.evidence,
        reused: step.reused,
      },
    })
    return this.snapshot()
  }

  startStep(id: string): void {
    if (!this.plan)
      return
    this.plan.currentStepId = id
    const step = this.plan.steps.find(item => item.id === id)
    if (step && step.status !== 'done')
      this.applyStatus(step, 'running')
    this.moveTo('act')
  }

  /** 暂停:当前步骤挂到"等用户",不是失败;续跑时它会回到 running */
  markWaitingStep(): void {
    if (!this.plan)
      return
    const current = this.plan.steps.find(step => step.id === this.plan?.currentStepId)
    if (current && current.status !== 'done')
      this.applyStatus(current, 'waiting-user')
    this.options.onPlan?.(this.snapshot())
  }

  /** 步骤全部收尾:trace 里补一条,让"某步没做完就跑完回合"变成可查的异常 */
  closeOpenSteps(): string[] {
    if (!this.plan)
      return []
    const open = this.plan.steps.filter(step => step.status === 'running' || step.status === 'pending')
    for (const step of open) {
      this.applyStatus(step, step.status === 'running'
        ? 'failed'
        : 'skipped')
    }
    return open.map(step => step.id)
  }

  moveTo(phase: Phase): void {
    if (!this.plan)
      return
    this.plan.phase = phase
    void this.trace.record({
      turnId: this.turn,
      kind: 'phase',
      phase,
      stepId: this.plan.currentStepId,
    })
    this.options.onPlan?.(this.snapshot())
  }

  note(kind: 'tool' | 'gate' | 'handoff' | 'memory' | 'verify' | 'thinking', payload: unknown, stepId?: string): void {
    void this.trace.record({
      turnId: this.turn,
      kind,
      phase: this.plan?.phase ?? 'act',
      ...(stepId
        ? { stepId }
        : this.plan?.currentStepId
          ? { stepId: this.plan.currentStepId }
          : {}),
      payload,
    })
  }

  shouldPause(): boolean {
    return this.paused
  }

  requestPause(mode: InterruptMode = 'pause'): void {
    this.paused = true
    this.interruptMode = mode
  }

  /** 中断已经落成断点:清标记,避免下一次回合一上来就停 */
  clearPause(): void {
    this.paused = false
    this.interruptMode = null
  }

  async saveCheckpoint(
    messagesLength: number,
    partialText?: { stepId: string, text: string },
  ): Promise<Checkpoint | null> {
    if (!this.plan || !this.options.checkpoints)
      return null
    const checkpoint: Checkpoint = {
      version: 1,
      sessionId: this.options.sessionId,
      turnId: this.turn,
      phase: this.plan.phase,
      ...(this.plan.currentStepId
        ? { stepId: this.plan.currentStepId }
        : {}),
      messagesLength,
      planHash: planHash(this.plan),
      plan: this.snapshot(),
      ...(partialText
        ? { partial: partialText }
        : {}),
      createdAt: new Date().toISOString(),
      mode: this.interruptMode === 'pause'
        ? 'paused'
        : 'cancelled',
    }
    await this.options.checkpoints.save(checkpoint)
    void this.trace.record({
      turnId: this.turn,
      kind: 'interrupt',
      phase: this.plan.phase,
      ...(this.plan.currentStepId
        ? { stepId: this.plan.currentStepId }
        : {}),
      status: 'waiting-user',
      payload: { mode: checkpoint.mode, messagesLength },
    })
    return checkpoint
  }

  async clearCheckpoint(): Promise<void> {
    await this.options.checkpoints?.clear(this.options.sessionId)
  }

  /** 从断点恢复:计划原样接回,当前步骤回到 running,阶段回退到 act */
  restore(checkpoint: Checkpoint): TurnPlan {
    if (!checkpoint.plan)
      throw new Error('断点里没有计划快照,无法续跑')
    this.turn = checkpoint.plan.turnId
    this.plan = checkpoint.plan
    this.paused = false
    this.interruptMode = null
    const current = this.plan.steps.find(step => step.id === checkpoint.stepId)
    if (current && current.status !== 'done')
      this.applyStatus(current, 'running')
    this.plan.currentStepId = current?.id
    void this.trace.record({
      turnId: this.turn,
      kind: 'interrupt',
      phase: this.plan.phase,
      ...(current
        ? { stepId: current.id }
        : {}),
      payload: { action: 'resume', from: checkpoint.createdAt },
    })
    this.options.onPlan?.(this.snapshot())
    return this.snapshot()
  }

  snapshot(): TurnPlan {
    if (!this.plan)
      throw new Error('回合尚未开始')
    return JSON.parse(JSON.stringify(this.plan)) as TurnPlan
  }

  read(): TurnPlan | null {
    return this.plan
      ? this.snapshot()
      : null
  }

  private applyStatus(step: PlanStep, status: StepStatus): void {
    step.status = status
  }
}
