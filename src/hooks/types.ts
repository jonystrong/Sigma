import type { ToolResult } from '../tools/types'

export type PreToolUseDecision = { action: 'allow' } | { action: 'deny', reason: string }

/** post-hook 可以把结果改判为错误,或整体替换 */
export type PostToolUseDecision
  = | { action: 'keep' }
    | { action: 'markError', reason?: string }
    | { action: 'replace', result: ToolResult }

/**
 * Pre/PostToolUse hook 接口。实现有两档(M6):
 * TS 函数注册;外部 shell 命令(stdin JSON,退出码 0=放行 / 2=拒绝 / 其他=警告)。
 */
export interface HookRunner {
  runPre: (tool: string, input: unknown) => Promise<PreToolUseDecision>
  runPost: (tool: string, input: unknown, result: ToolResult) => Promise<PostToolUseDecision>
}
