import type { z } from 'zod'
import type { Sensitivity } from '../governance/types'
import type { PermissionMode } from '../permissions/types'
import type { PlanBridge } from '../pipeline/types'

/** 能力探测的输入快照:由宿主在注册时填,工具自己不去翻注册表 */
export interface CapabilityContext {
  toolNames: string[]
  mcpNames?: string[]
  skillDirs?: string[]
}

export interface ToolContext {
  cwd: string
  signal?: AbortSignal
  env: Record<string, string>
  /**
   * 当前回合的计划桥:只有 plan_write 会用。
   * 工具拿不到 controller,也就改不了断点与 trace。
   */
  plan?: PlanBridge
  /** 本地已有什么(skill/工具/MCP):find_capability 据此判断该复用还是自建 */
  capabilities?: CapabilityContext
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
  /**
   * 动作敏感度:irreversible 一律不由模型执行(移交用户)。
   * 未声明按 sensitive 处理(保守默认);bash/node_repl 还会按命令内容再升级。
   */
  sensitivity?: Sensitivity
  /**
   * 交互型工具:执行前必须把决策交给用户(如多方案选择)。
   * 边界门对这类工具直接放行:弹窗本身就是用户的确认,不该再问一次权限。
   */
  interactive?: 'choice'
  execute: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolResult>
}
