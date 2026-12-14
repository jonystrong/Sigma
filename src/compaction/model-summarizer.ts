import type { AgentMessage } from '../core/types'
import type { MemorySegment } from '../memory/types'
import type { ModelClient } from '../model/types'
import type { Summarizer } from './types'

function transcript(messages: AgentMessage[]): string {
  return messages.map((message) => {
    const text = message.content.map((b) => {
      if (b.type === 'text')
        return b.text
      if (b.type === 'tool_use')
        return `[调用 ${b.name} ${JSON.stringify(b.input).slice(0, 200)}]`
      if (b.type === 'tool_result')
        return `[结果 ${b.output.slice(0, 200)}]`
      return ''
    }).join(' ')
    return `${message.role}: ${text.trim().slice(0, 2000)}`
  }).join('\n').slice(0, 60000)
}

const SUMMARY_SYSTEM = [
  '你是对话压缩器。把给定对话历史压成一段摘要,供 assistant 续接同一任务。',
  '必须保留:任务目标、已完成的关键步骤与结论、涉及文件的路径、尚未完成的下一步。',
  '摘要里必须原样带上用户给出的"归档指针"行,它是回查原文的唯一入口。',
  '不确定的细节不要补全,写"需回查";不要寒暄,不要评论,直接输出摘要正文(中文)。',
].join('\n')

/** 模型摘要:复用同一个 ModelClient 跑一次廉价请求(个人 agent 的推荐默认) */
export class ModelSummarizer implements Summarizer {
  constructor(
    /** getter:跟随 /login 重建的客户端 */
    private readonly getClient: () => ModelClient,
    /** getter:跟随 REPL 的 /model 切换 */
    private readonly getModelId: () => string,
    private readonly maxTokens = 4096,
  ) {}

  async summarize(messages: AgentMessage[], segment?: MemorySegment): Promise<string> {
    const pointer = segment
      ? `归档指针:${segment.id}(消息 [${segment.from}, ${segment.to}),sha256:${segment.sha256.slice(0, 8)})\n\n`
      : ''
    const request = {
      model: this.getModelId(),
      system: SUMMARY_SYSTEM,
      messages: [
        {
          role: 'user' as const,
          content: [
            {
              type: 'text' as const,
              text: `${pointer}${transcript(messages)}`,
            },
          ],
        },
      ],
      tools: [],
      maxTokens: this.maxTokens,
    }

    let text = ''
    let sawStop = false
    for await (const event of this.getClient().stream(request)) {
      if (event.type === 'text_delta')
        text += event.text
      if (event.type === 'message_stop')
        sawStop = true
    }
    if (!sawStop)
      throw new Error('summarizer stream ended without message_stop')

    return text.trim() || '(模型摘要为空)'
  }
}
