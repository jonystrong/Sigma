import type { AgentMessage } from '../core/types'
import type { UsageTracker } from '../core/usage'
import type { MemorySegment } from '../memory/types'
import type { Session } from '../session/types'
import type { CompactionConfig } from './types'

export { ModelSummarizer } from './model-summarizer'
export type { CompactionConfig } from './types'

export const DEFAULT_MAX_MESSAGES = 80
export const DEFAULT_MAX_INPUT_TOKENS = 150000
const KEEP_RECENT = 4

/**
 * 双阈值判定(消息数 & 累计 input tokens 都满足才压,防小会话误压)。
 * 手动 /compact 传 options.force 跳过双阈值(用户明确要求压缩),其余安全检查照旧。
 *
 * R2 归档优先,顺序不可交换:
 * 1. 先把 [0, boundary) 原文冻结进记忆库 → 拿到指针;
 * 2. 再让摘要器产出摘要(带指针);
 * 3. 最后原子替换 messages。
 * 任何一步失败都放弃本次压缩:宁可上下文变长,也不销毁原文。
 * 产物是一条 system 续接消息 + 最近 KEEP_RECENT 条原文;切点只落在
 * "纯文本用户消息"上,保证保留侧对 API 仍是合法前缀。
 */
export async function maybeAutoCompact(
  session: Session,
  config?: CompactionConfig,
  usage?: UsageTracker,
  options?: { force?: boolean },
): Promise<boolean> {
  if (!config)
    return false
  if (!config.memory)
    return false
  // 双阈值只在自动压缩时生效;手动压缩是用户的明确动作,直接压
  if (!options?.force) {
    if (session.messages.length < config.maxMessages)
      return false
    if ((usage?.snapshot().inputTokens ?? 0) < config.maxInputTokens)
      return false
  }
  if (session.messages.length <= KEEP_RECENT)
    return false

  const boundary = findCompactionBoundary(session.messages, KEEP_RECENT)
  if (boundary <= 0)
    return false

  // 1. 归档(失败即放弃,不吞异常语义:返回值 false 表示"本轮没压")
  let segment: MemorySegment
  try {
    const cwd = typeof config.cwd === 'function'
      ? config.cwd()
      : config.cwd
    segment = await config.memory.archive({
      sessionId: session.id,
      ...(cwd
        ? { cwd }
        : {}),
      messages: session.messages,
      from: 0,
      to: boundary,
    })
  }
  catch {
    return false
  }

  // 2. 摘要
  const old = session.messages.slice(0, boundary)
  let summary: string
  try {
    summary = await config.summarizer.summarize(old, segment)
  }
  catch {
    // 摘要失败:归档已存在但上下文未动,下一轮会重新归档一份(可接受的冗余)
    return false
  }

  // 摘要 md 落盘失败不影响正确性(原文与指针已在),因此只做 best-effort
  void config.memory.saveSummary(segment, summary).catch(() => {})

  // 3. 原子替换
  const kept = session.messages.slice(boundary)
  session.messages = [
    {
      role: 'system',
      content: [
        {
          type: 'text',
          text: [
            `本会话已被压缩继续(归档指针 \`${segment.id}\`,消息 [${segment.from}, ${segment.to}) 的原文已完整保存)。`,
            '需要细节时用 memory_search 检索、memory_read 按指针取回原文;不要凭印象补全。',
            '',
            '此前对话摘要:',
            '',
            summary,
          ].join('\n'),
        },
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
