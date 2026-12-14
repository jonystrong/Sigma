import type { PermissionMode, PermissionRequest } from '../permissions/types'

/**
 * 治理层类型(R1 受控边界)。
 * 这里只放"谁可以做、做到什么程度"的判定数据,不放任何 IO 实现。
 */

/** 动作敏感度:决定这个动作能不能由模型按下按钮 */
export type Sensitivity = 'reversible' | 'sensitive' | 'irreversible'

/** 敏感度偏序:合并工具声明与命令分类时取更高的一档 */
const SENSITIVITY_RANK: Record<Sensitivity, number> = {
  reversible: 1,
  sensitive: 2,
  irreversible: 3,
}

export function maxSensitivity(a: Sensitivity, b: Sensitivity): Sensitivity {
  return SENSITIVITY_RANK[a] >= SENSITIVITY_RANK[b]
    ? a
    : b
}

/**
 * 交给用户执行的完整指令。
 * 出现 handoff 意味着"这件事不由 agent 做",模型必须等用户回报结果。
 */
export interface Handoff {
  /** 完整可复制的命令/操作,绝不截断 */
  command: string
  cwd: string
  /** 为什么要交给你执行 */
  why: string
  /** 跑完应该看到什么(便于用户回报) */
  expected: string
  risk: Sensitivity
}

/**
 * 全自动授权:只能由 UI 二次确认产生,带作用域与到期时间。
 * 没有有效 grant 时,`allow` 模式退化为"每次都问"。
 */
export interface AutoModeGrant {
  scope: 'turn' | 'session' | 'tool'
  /** 限定放行的工具集;空/缺省表示全部 */
  tools?: string[]
  /** 到期自动降级(ISO 时间) */
  expiresAt?: string
  /** 只允许 UI 确认产生;斜杠命令、模型都不得伪造 */
  grantedBy: 'ui-confirm'
  reason: string
}

export type GateVerdict
  = | { action: 'run' }
    | { action: 'ask', request: PermissionRequest }
    | { action: 'handoff', handoff: Handoff }
    | { action: 'deny', reason: string }

/** 审计事件:append-only,永不记录 token/密钥 */
export interface AuditEvent {
  ts: string
  kind: 'permission' | 'grant' | 'handoff' | 'mode'
  tool?: string
  sensitivity?: Sensitivity
  decision?: 'run' | 'ask' | 'handoff' | 'deny' | 'allow' | 'reject'
  mode?: PermissionMode
  /** 入参摘要(前 200 字符),用于事后定位是哪次调用 */
  inputDigest?: string
}

export interface AuditSink {
  record: (event: AuditEvent) => Promise<void>
}
