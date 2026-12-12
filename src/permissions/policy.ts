import type {
  PermissionDecision,
  PermissionMode,
  PermissionPolicy,
  PermissionPrompter,
  PermissionRequest,
} from './types'
import { PERMISSION_ORDER } from './types'

/**
 * 纯函数权限判定(无 IO、无状态):
 * 1. allow 模式全放行;
 * 2. prompt 模式一律问 prompter(无 prompter = 拒绝);
 * 3. 三档真实模式按偏序比较放行;
 * 4. workspaceWrite 遇 dangerFullAccess 需求 → 问 prompter;
 * 5. 其余直接拒绝且不提示。
 */
export async function authorize(
  policy: PermissionPolicy,
  tool: string,
  inputSummary = '',
  prompter?: PermissionPrompter,
): Promise<PermissionDecision> {
  const required = policy.requiredFor(tool)
  const active = policy.mode

  if (active === 'allow')
    return { allowed: true }

  if (active === 'prompt')
    return askOrDeny(tool, inputSummary, required, active, prompter)

  if (PERMISSION_ORDER[active] >= PERMISSION_ORDER[required])
    return { allowed: true }

  if (active === 'workspaceWrite' && required === 'dangerFullAccess')
    return askOrDeny(tool, inputSummary, required, active, prompter)

  return {
    allowed: false,
    prompted: false,
    reason: `permission denied: mode "${active}" does not allow "${required}" for tool "${tool}"`,
  }
}

function askOrDeny(
  tool: string,
  inputSummary: string,
  required: PermissionMode,
  active: PermissionMode,
  prompter?: PermissionPrompter,
): Promise<PermissionDecision> {
  if (!prompter) {
    return Promise.resolve({
      allowed: false,
      prompted: false,
      reason: `permission denied: tool "${tool}" requires "${required}" but no prompter is configured`,
    })
  }

  const req: PermissionRequest = { tool, inputSummary, required, active }
  return prompter.decide(req).then((d) => {
    return d.decision === 'allow'
      ? { allowed: true }
      : { allowed: false, prompted: true, reason: d.reason }
  })
}
