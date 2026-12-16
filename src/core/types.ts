/** 动作敏感度 / 移交指令:定义在治理层,这里只做转出,避免两处漂移 */
import type { Handoff } from '../governance/types'

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
}

export type { Handoff, Sensitivity } from '../governance/types'

/** 文件变更状态:由写入类工具在 meta 中上报,仅供 UI 展示 diff,不进模型上下文 */
export type FileChangeStatus = 'created' | 'modified' | 'deleted'

export interface FileChange {
  /** 工作区内的绝对路径 */
  path: string
  /** 写入前内容;新建文件为空串 */
  before: string
  /** 写入后内容;删除文件为空串 */
  after: string
  status: FileChangeStatus
}

/**
 * 模型产出的统一事件流:渲染层与 loop 都只消费这一种表达。
 * 契约:流必须以 message_stop 结尾,否则视为传输错误。
 */
export type AgentEvent
  = | { type: 'text_delta', text: string }
    | { type: 'thinking_delta', text: string }
    | { type: 'signature_delta', signature: string }
    | { type: 'tool_use', id: string, name: string, input: unknown }
    | { type: 'tool_result', toolUseId: string, name: string, isError: boolean, durationMs: number, preview?: string, meta?: Record<string, unknown> }
    | { type: 'handoff', toolUseId: string, name: string, handoff: Handoff }
    | { type: 'usage', usage: TokenUsage }
    | { type: 'message_stop' }

export type ContentBlock
  = | { type: 'text', text: string }
    | { type: 'thinking', text: string, signature?: string }
    | { type: 'tool_use', id: string, name: string, input: unknown }
    | { type: 'tool_result', toolUseId: string, output: string, isError: boolean }

export interface AgentMessage {
  role: 'user' | 'assistant' | 'system'
  content: ContentBlock[]
  usage?: TokenUsage
}

export interface TurnSummary {
  /** 本轮发起模型调用的次数 */
  iterations: number
  /** 仅本次 turn 的用量(累计值看 UsageTracker) */
  usage: TokenUsage
  autoCompacted: boolean
  stoppedReason?: 'max_turns'
  /** 用户中断:消息停在安全边界,断点由宿主(流水线)保存 */
  interrupted?: 'paused'
}
