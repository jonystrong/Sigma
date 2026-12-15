import type { PermissionMode, PermissionRequest } from '../permissions/types'
import type { AutoModeGrant, GateVerdict, Handoff, Sensitivity } from './types'
import { PERMISSION_ORDER } from '../permissions/types'

/**
 * 边界门(R1):所有工具调用的唯一入口判定。
 * 纯函数 + 状态注入:不做 IO、不读环境,方便单测和复用。
 */

export interface GateInput {
  tool: string
  input: unknown
  sensitivity: Sensitivity
  /** 入参摘要,用于"同一回合内拒绝后不再反复打扰" */
  digest?: string
  /** 交互型工具:弹窗即用户决策,权限门直接放行 */
  interactive?: 'choice'
}

export interface GateState {
  mode: PermissionMode
  requiredFor: (tool: string) => PermissionMode
  /** 当前有效的全自动授权(无 / 过期 / 作用域不符 → 视为没有) */
  grant?: AutoModeGrant | null
  cwd: string
  /** 本回合已被拒绝的 `${tool}:${digest}` */
  denied?: Set<string>
  now?: () => number
}

export interface Gate {
  judge: (input: GateInput) => GateVerdict
  /** 每回合开始时清空拒绝记忆,避免"一次拒绝锁死整个会话" */
  beginTurn?: () => void
}

export function isGrantActive(
  grant: AutoModeGrant | null | undefined,
  tool: string,
  at: number = Date.now(),
): boolean {
  if (!grant || grant.grantedBy !== 'ui-confirm')
    return false
  if (grant.expiresAt && Date.parse(grant.expiresAt) <= at)
    return false
  if (grant.scope === 'tool' && grant.tools && grant.tools.length > 0 && !grant.tools.includes(tool))
    return false
  return true
}

/** 入参摘要:只用于审计与去重,不参与上下文 */
export function digestInput(input: unknown): string {
  try {
    const text = JSON.stringify(input)
    return text.length > 200
      ? `${text.slice(0, 200)}…`
      : text
  }
  catch {
    return '[unserializable]'
  }
}

function buildHandoff(input: GateInput, cwd: string): Handoff {
  const raw = input.input as { command?: unknown } | null
  const command = typeof raw?.command === 'string'
    ? raw.command
    : `${input.tool} ${digestInput(input.input)}`
  return {
    command,
    cwd,
    why: input.sensitivity === 'irreversible'
      ? '该操作不可逆,按受控边界约定不由 agent 执行'
      : '该操作需要人工在终端完成',
    expected: '在终端成功执行(退出码 0);若失败,请把完整输出贴回来',
    risk: input.sensitivity,
  }
}

function askRequest(state: GateState, input: GateInput, active: PermissionMode): PermissionRequest {
  return {
    tool: input.tool,
    inputSummary: digestInput(input.input),
    required: state.requiredFor(input.tool),
    active,
  }
}

export function judgeGate(state: GateState, input: GateInput): GateVerdict {
  const now = state.now?.() ?? Date.now()
  const required = state.requiredFor(input.tool)
  const grantActive = isGrantActive(state.grant, input.tool, now)

  // 0. 交互型工具(多方案选择):让用户拍板本身就是确认,权限门不重复问
  if (input.interactive === 'choice')
    return { action: 'run' }

  // 1. 本回合已拒绝:不再骚扰用户,直接回绝(带原因)
  if (input.digest && state.denied?.has(`${input.tool}:${input.digest}`))
    return { action: 'deny', reason: '本回合已拒绝过同一操作,需要用户改变主意才能重试' }

  // 2. allow 只有落在有效授权内才算放行,否则退化为每次询问
  const active: PermissionMode = state.mode === 'allow' && !grantActive
    ? 'prompt'
    : state.mode

  // 3. 不可逆:默认移交用户;即使有授权也只给一次明确确认,绝不静默执行
  if (input.sensitivity === 'irreversible') {
    return grantActive
      ? {
          action: 'ask',
          request: askRequest(state, input, active),
        }
      : {
          action: 'handoff',
          handoff: buildHandoff(input, state.cwd),
        }
  }

  // 4. 逐步确认 / 全放行(无授权)
  if (active === 'prompt') {
    return {
      action: 'ask',
      request: askRequest(state, input, active),
    }
  }

  // 5. 模式偏序:当前模式 >= 工具要求即放行
  if (PERMISSION_ORDER[active] >= PERMISSION_ORDER[required])
    return { action: 'run' }

  // 6. workspaceWrite 下遇到危险工具:询问,而不是静默拒绝
  if (active === 'workspaceWrite' && required === 'dangerFullAccess') {
    return {
      action: 'ask',
      request: askRequest(state, input, active),
    }
  }

  // 7. readonly 下遇到写操作:直接拒绝,不给"点一下就过"的入口
  return {
    action: 'deny',
    reason: `permission denied: 当前模式 "${active}" 不允许 "${required}"(工具 ${input.tool})`,
  }
}

export interface CreateGateOptions {
  getMode: () => PermissionMode
  requiredFor: (tool: string) => PermissionMode
  getGrant: () => AutoModeGrant | null
  getCwd: () => string
  now?: () => number
}

/** 有状态的门外壳:一条会话一个,内部持有拒绝记忆 */
export function createGate(options: CreateGateOptions): Gate {
  const denied = new Set<string>()
  return {
    judge(input) {
      return judgeGate({
        mode: options.getMode(),
        requiredFor: options.requiredFor,
        grant: options.getGrant(),
        cwd: options.getCwd(),
        denied,
        now: options.now,
      }, input)
    },
    beginTurn() {
      denied.clear()
    },
  }
}
