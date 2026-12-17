import type { Sensitivity } from '../governance/types'

export type { Sensitivity } from '../governance/types'

/**
 * 七阶段流水线(R3):每个回合按固定顺序推进,阶段与步骤状态都进 trace,
 * 用户中断时按断点保存,下次从中断点续跑。
 */
export type Phase = 'ingest' | 'plan' | 'locate' | 'capability' | 'act' | 'verify-step' | 'verify-turn'

export const PHASE_LABEL: Record<Phase, string> = {
  'ingest': '理解诉求',
  'plan': '拆分步骤',
  'locate': '定位输入',
  'capability': '查找可用能力',
  'act': '执行',
  'verify-step': '校验步骤',
  'verify-turn': '比对诉求',
}

export type StepStatus = 'pending' | 'running' | 'waiting-user' | 'done' | 'failed' | 'suspended' | 'skipped'

export const STEP_STATUS_LABEL: Record<StepStatus, string> = {
  'pending': '待执行',
  'running': '进行中',
  'waiting-user': '等用户',
  'done': '完成',
  'failed': '失败',
  'suspended': '挂起',
  'skipped': '跳过',
}

/** 步骤上限:超过就合轮,不硬塞(硬塞出来的步骤没人能逐条核对) */
export const MAX_PLAN_STEPS = 12

export interface BriefInput {
  kind: 'path' | 'url' | 'text' | 'attachment'
  value: string
}

/** ingest 阶段产物:先把用户诉求压成可核对的摘要,后面 verify-turn 逐条对 */
export interface TaskBrief {
  goal: string
  constraints: string[]
  inputs: BriefInput[]
  /** 非空才允许收尾:没有验收条件的回合无法判断做没做对 */
  acceptance: string[]
  /** 阻塞性歧义:非空时只问不做 */
  ambiguities: string[]
}

export interface LocateCandidate {
  path: string
  score: number
  why: string
}

export interface LocateResult {
  found: boolean
  path?: string
  level: 1 | 2 | 3 | 4
  candidates: LocateCandidate[]
}

interface SuspendedInfo {
  reason: 'input_not_found' | 'blocked_by_user'
  candidates: LocateCandidate[]
}

export interface PlanStep {
  id: string
  title: string
  /** 这步要达成什么 */
  intent: string
  /** 可逐条核对的验收条件,非空 */
  doneWhen: string[]
  inputs: string[]
  risk: Sensitivity
  status: StepStatus
  /** 复用的 skill / 工具 / CLI;空表示自建 */
  reused?: string
  suspended?: SuspendedInfo
  /** 工具调用 id / 文件行号 / 校验输出 */
  evidence: string[]
}

export interface TurnPlan {
  turnId: string
  brief: TaskBrief
  steps: PlanStep[]
  phase: Phase
  currentStepId?: string
}

export type InterruptMode = 'pause' | 'cancel' | 'discard'

export interface Checkpoint {
  version: 1
  sessionId: string
  turnId: string
  phase: Phase
  stepId?: string
  /** 恢复对齐:必须是当前 messages 的前缀长度 */
  messagesLength: number
  /** 计划结构 hash,防"计划换了还续跑" */
  planHash: string
  /** 计划快照:续跑要接着走同一批步骤,光有 hash 只能验不能续 */
  plan?: TurnPlan
  partial?: { stepId: string, text: string }
  createdAt: string
  mode?: 'paused' | 'cancelled'
}

/** 工具侧读写的计划桥:工具不直接持有 controller,只拿这一个窄接口 */
export interface PlanBridge {
  read: () => TurnPlan | null
  write: (steps: PlanStepInput[]) => TurnPlan
  update: (stepId: string, patch: StepPatch) => TurnPlan
  /** 挂起项在后续步骤被命中:接回队列并记证据;返回被接回的步骤 id */
  resolveSuspended?: (target: string, hit: { path: string, score: number }) => string | null
  /** 这步已经校验过几次(第三次还不过就升级) */
  attemptsOf?: (stepId: string) => number
  /** 写回一步的校验结论 */
  recordVerification?: (verification: StepVerification) => TurnPlan
  /** 写回整轮的诉求比对结论 */
  recordVerdict?: (verdict: TurnVerdict) => void
}

export interface PlanStepInput {
  title: string
  intent?: string
  doneWhen: string[]
  inputs?: string[]
  risk?: Sensitivity
}

export interface StepPatch {
  status?: StepStatus
  evidence?: string[]
  reused?: string
}

export interface SyntaxFinding {
  path: string
  status: 'ok' | 'error' | 'unavailable'
  detail?: string
}

export interface DoneWhenClaim {
  condition: string
  satisfied: boolean
  evidence?: string
}

export interface VerifiedCondition {
  condition: string
  satisfied: boolean
  evidence?: string
}

/** verify-step 产物:语法一层、doneWhen 一层,两层都过才算这步做完 */
export interface StepVerification {
  stepId: string
  ok: boolean
  attempts: number
  syntax: SyntaxFinding[]
  doneWhen: VerifiedCondition[]
  notes: string[]
  /** 修了两轮还不过:不许自己再试,交用户判断 */
  escalated: boolean
}

export type TurnClaimStatus = 'done' | 'missing' | 'deviation' | 'unverified'

export interface TurnClaim {
  acceptance: string
  status: TurnClaimStatus
  evidence?: string
}

/** verify-turn 产物:用户原始诉求逐条对回来,有缺项就必须升级 */
export interface TurnVerdict {
  done: string[]
  missing: string[]
  deviations: string[]
  unverified: string[]
  escalated: boolean
  summary: string
}
