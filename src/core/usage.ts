import type { TokenUsage } from './types'

/**
 * 累计用量账本。每条 assistant 消息都会内嵌 usage 并喂给 tracker,
 * 因此恢复会话时可以由消息重建(M2 提供 fromSession),auto-compact 阈值跨会话仍然正确。
 */
export class UsageTracker {
  private inputTokens = 0
  private outputTokens = 0
  private cacheReadTokens = 0
  private cacheCreationTokens = 0

  add(usage: TokenUsage): void {
    this.inputTokens += usage.inputTokens
    this.outputTokens += usage.outputTokens
    this.cacheReadTokens += usage.cacheReadTokens ?? 0
    this.cacheCreationTokens += usage.cacheCreationTokens ?? 0
  }

  snapshot(): TokenUsage {
    return {
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      cacheReadTokens: this.cacheReadTokens || undefined,
      cacheCreationTokens: this.cacheCreationTokens || undefined,
    }
  }
}
