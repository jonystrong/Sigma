import type { z } from 'zod'
import type { PermissionMode } from '../permissions/types'

export interface ToolContext {
  cwd: string
  signal?: AbortSignal
  env: Record<string, string>
}

export interface ToolResult {
  /** 给模型看的输出(通常是结构化 JSON 字符串);meta 不进模型上下文 */
  output: string
  isError?: boolean
  meta?: Record<string, unknown>
}

export interface ToolSpec<S extends z.ZodType = z.ZodType> {
  name: string
  /** 写给模型:何时用/何时不用/输出格式 */
  description: string
  schema: S
  requiredPermission: PermissionMode
  execute: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolResult>
}
