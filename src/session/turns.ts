import type { AgentMessage } from '../core/types'

/**
 * 一轮对话:一条用户文本消息及其后跟的 assistant / 工具消息。
 * 是锚点大纲、会话回滚(撤回)与分支(分叉)的共同依据。
 */
export interface EngineTurn {
  /** 轮序号,从 1 开始 */
  index: number
  /** 本轮首条消息下标(含) */
  startIndex: number
  /** 本轮末条消息下标(含) */
  endIndex: number
  /** 本轮用户输入原文(锚点摘要/分支标题用) */
  userText: string
}

/** 是否开启新轮:含 text 块的 user 消息;纯 tool_result 的 user 消息不算 */
function startsTurn(message: AgentMessage): boolean {
  return message.role === 'user' && message.content.some(b => b.type === 'text')
}

/**
 * 从扁平消息数组切出轮次。轮与轮首尾相接,覆盖全部消息;
 * 首条用户消息之前的消息(异常情况)不归属任何轮。
 */
export function computeTurns(messages: AgentMessage[]): EngineTurn[] {
  const starts: number[] = []
  const userTexts: string[] = []
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!
    if (!startsTurn(message))
      continue
    starts.push(i)
    userTexts.push(message.content
      .filter((b): b is Extract<AgentMessage['content'][number], { type: 'text' }> => b.type === 'text')
      .map(b => b.text)
      .join('\n'))
  }
  return starts.map((startIndex, t) => ({
    index: t + 1,
    startIndex,
    endIndex: (t + 1 < starts.length
      ? starts[t + 1]!
      : messages.length) - 1,
    userText: userTexts[t]!,
  }))
}

/** 按轮序号找轮;找不到抛错(渲染层展示原始错误信息) */
export function findTurn(turns: EngineTurn[], index: number): EngineTurn {
  const turn = turns.find(t => t.index === index)
  if (!turn)
    throw new Error(`找不到第 ${index} 轮对话`)
  return turn
}
