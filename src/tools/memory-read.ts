import type { MemoryStore } from '../memory/types'
import type { ToolSpec } from './types'
import { z } from 'zod'
import { defineTool } from './registry'

/** 单次最多回吐的字符数:够模型核对事实,又不至于把上下文直接塞爆 */
const MAX_OUTPUT_CHARS = 24000

/**
 * 按指针取回归档原文:这是压缩后唯一的"地基"。
 * 输出给模型的是原文文本(带下标),不是二次摘要;二次摘要会再次引入幻觉。
 */
export function createMemoryReadTool(store: MemoryStore): ToolSpec {
  return defineTool({
    name: 'memory_read',
    description: [
      'Read archived original messages by pointer (from memory_search 的 segmentId).',
      'Use: 需要核对具体命令输出、文件路径、用户原话时;按 range 分段读大段归档。',
      'Output: JSON {segmentId, range, text, truncated}。',
    ].join(' '),
    schema: z.object({
      segmentId: z.string().min(1).describe('形如 "<sessionId>#0003"'),
      from: z.number().int().min(0).optional().describe('归档内起始下标(含),默认 0'),
      to: z.number().int().min(1).optional().describe('归档内结束下标(不含),默认到末尾'),
    }),
    requiredPermission: 'readonly',
    sensitivity: 'reversible',
    async execute(input) {
      const messages = await store.read(input.segmentId, input.from != null || input.to != null
        ? [input.from ?? 0, input.to ?? Number.MAX_SAFE_INTEGER]
        : undefined)

      const text = messages.map((message, index) => {
        const body = message.content.map((block) => {
          if (block.type === 'text')
            return block.text
          if (block.type === 'thinking')
            return `[思考] ${block.text}`
          if (block.type === 'tool_use')
            return `[调用 ${block.name}] ${JSON.stringify(block.input)}`
          return `[结果${block.isError
            ? '(失败)'
            : ''}] ${block.output}`
        }).join('\n')
        return `#${index} ${message.role}\n${body}`
      }).join('\n\n')

      const truncated = text.length > MAX_OUTPUT_CHARS
      return {
        output: JSON.stringify({
          segmentId: input.segmentId,
          range: [input.from ?? 0, input.to ?? messages.length],
          text: truncated
            ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n…[已截断,请用 from/to 分段读取]`
            : text,
          truncated,
        }),
        meta: { messages: messages.length, truncated },
      }
    },
  })
}
