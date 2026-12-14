export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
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
    | { type: 'tool_result', toolUseId: string, name: string, isError: boolean, durationMs: number, preview?: string }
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
}
