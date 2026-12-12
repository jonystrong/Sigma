/** 权限偏序:prompt/allow 是模式修饰符,数值只用于三档真实模式间的比较 */
export const PERMISSION_ORDER = {
  readonly: 1,
  workspaceWrite: 2,
  dangerFullAccess: 3,
  prompt: 4,
  allow: 5,
} as const

export type PermissionMode = keyof typeof PERMISSION_ORDER

export interface PermissionRequest {
  tool: string
  inputSummary: string
  required: PermissionMode
  active: PermissionMode
}

export type PrompterDecision = { decision: 'allow' } | { decision: 'deny', reason: string }

export interface PermissionPrompter {
  decide: (req: PermissionRequest) => Promise<PrompterDecision>
}

/** prompted 区分"用户明确拒绝"与"静默拒绝(模式不够且无人可问)" */
export type PermissionDecision
  = | { allowed: true }
    | { allowed: false, reason: string, prompted: boolean }

export interface PermissionPolicy {
  mode: PermissionMode
  requiredFor: (tool: string) => PermissionMode
}
