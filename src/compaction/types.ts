import type { AgentMessage } from '../core/types'
import type { MemorySegment, MemoryStore } from '../memory/types'

export interface Summarizer {
  /**
   * 把旧消息压成一段摘要文本(启发式或模型实现)。
   * segment 是已经冻结的原文指针:摘要里必须带上它,模型才能回查。
   */
  summarize: (messages: AgentMessage[], segment?: MemorySegment) => Promise<string>
}

export interface CompactionConfig {
  /** 触发压缩需要的最小消息数 */
  maxMessages: number
  /** 触发压缩需要的最小累计 input tokens(阈值判断用估算,成本展示用真实 usage) */
  maxInputTokens: number
  summarizer: Summarizer
  /**
   * 记忆库。R2 归档优先:没有记忆库就不压缩(宁可不压,不能销毁原文)。
   */
  memory?: MemoryStore
  /**
   * 会话当前工作目录:归档时写入,供 memory_search 按工作组隔离。
   * 支持函数以便工作目录切换后仍取到当前值。
   */
  cwd?: string | (() => string)
}
