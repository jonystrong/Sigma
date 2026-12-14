import type { AgentMessage } from '../core/types'
import type { MemorySegment } from '../memory/types'
import type { Summarizer } from './types'

function blockText(message: AgentMessage): string {
  return message.content.map((b) => {
    if (b.type === 'text' || b.type === 'thinking')
      return b.text
    if (b.type === 'tool_use')
      return `[调用 ${b.name} ${JSON.stringify(b.input).slice(0, 120)}]`
    if (b.type === 'tool_result')
      return `[结果 ${b.output.slice(0, 120)}]`
    return ''
  }).join(' ').trim()
}

function mentionedPaths(messages: AgentMessage[]): string[] {
  const paths = new Set<string>()
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'tool_use' && typeof block.input === 'object' && block.input !== null) {
        const path = (block.input as { path?: unknown }).path
        if (typeof path === 'string')
          paths.add(path)
      }
    }
  }
  return [...paths].slice(0, 12)
}

/** 零成本降级摘要:Scope / 最近用户请求 / 涉及文件 / 时间线 */
export class HeuristicSummarizer implements Summarizer {
  async summarize(messages: AgentMessage[], segment?: MemorySegment): Promise<string> {
    const sections: string[] = []

    if (segment)
      sections.push(`归档指针:${segment.id}(消息 [${segment.from}, ${segment.to}))`)

    const firstUser = messages.find(m => m.role === 'user')
    const firstText = firstUser?.content.find(b => b.type === 'text')
    if (firstText && firstText.type === 'text')
      sections.push(`任务范围(Scope):${firstText.text.slice(0, 200)}`)

    const userTexts = messages.filter(m => m.role === 'user')
    const lastUser = userTexts.at(-1)
    const lastText = lastUser?.content.find(b => b.type === 'text')
    if (lastText && lastText.type === 'text')
      sections.push(`最近用户请求:${lastText.text.slice(0, 200)}`)

    const paths = mentionedPaths(messages)
    if (paths.length > 0)
      sections.push(`涉及文件:${paths.join(', ')}`)

    const timeline = messages.map(m => `- ${m.role}: ${blockText(m).slice(0, 100)}`).filter(l => l.length > 5)
    if (timeline.length > 0)
      sections.push(`时间线:\n${timeline.join('\n')}`)

    return sections.join('\n\n') || '(无可摘要内容)'
  }
}
