import type { AgentMessage } from '../core/types'
import type { UsageTracker } from '../core/usage'
import type { Session } from '../session/types'
import type { CompactionConfig } from './types'

export { ModelSummarizer } from './model-summarizer'
export type { CompactionConfig } from './types'

export const DEFAULT_MAX_MESSAGES = 80
export const DEFAULT_MAX_INPUT_TOKENS = 150000
const KEEP_RECENT = 4

/**
 * 双阈值判定(消息数 & 累计 input tokens 都满足才压,防小会话误压),
 * 产物是一条 system 续接消息 + 最近 KEEP_RECENT 条原文。
 * 切点只会落在"纯文本用户消息"上,保证保留侧对 API 仍是合法前缀
 * (不会出现无主 tool_result、或 assistant 开头的历史)。
 */
export async function maybeAutoCompact(
  session: Session,
  config?: CompactionConfig,
  usage?: UsageTracker,
): Promise<boolean> {
  if (!config)
    return false
  if (session.messages.length < config.maxMessages)
    return false
  if ((usage?.snapshot().inputTokens ?? 0) < config.maxInputTokens)
    return false
  if (session.messages.length <= KEEP_RECENT)
    return false

  const boundary = findCompactionBoundary(session.messages, KEEP_RECENT)
  if (boundary <= 0)
    return false

  const old = session.messages.slice(0, boundary)
  const kept = session.messages.slice(boundary)
  const summary = await config.summarizer.summarize(old)

  session.messages = [
    {
      role: 'system',
      content: [
        { type: 'text', text: `本会话已被压缩继续。此前对话摘要:\n\n${summary}` },
      ],
    },
    ...kept,
  ]
  return true
}

/** 保留侧必须以"纯文本 user 消息"开头;找不到合法切点时返回 -1(本轮跳过压缩) */
export function findCompactionBoundary(messages: AgentMessage[], keep: number): number {
  let start = Math.max(0, messages.length - keep)
  while (start < messages.length) {
    const message = messages[start]
    if (message && message.role === 'user' && message.content.every(b => b.type === 'text'))
      return start
    start++
  }
  return -1
}
