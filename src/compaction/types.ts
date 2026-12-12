import type { AgentMessage } from '../core/types'

export interface Summarizer {
  /** 把旧消息压成一段摘要文本(启发式或模型实现,M4 落地) */
  summarize: (messages: AgentMessage[]) => Promise<string>
}

export interface CompactionConfig {
  /** 触发压缩需要的最小消息数 */
  maxMessages: number
  /** 触发压缩需要的最小累计 input tokens(阈值判断用估算,成本展示用真实 usage) */
  maxInputTokens: number
  summarizer: Summarizer
}
