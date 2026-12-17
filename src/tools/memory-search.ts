import type { MemoryStore } from '../memory/types'
import type { ToolSpec } from './types'
import { z } from 'zod'
import { defineTool } from './registry'

/**
 * 记忆检索:上下文里没有的事实,先用它查归档原文,再决定要不要问用户。
 * 命中的 segmentId 直接喂给 memory_read 取全文。
 */
export function createMemorySearchTool(store: MemoryStore): ToolSpec {
  return defineTool({
    name: 'memory_search',
    description: [
      'Search archived conversation memory (原文,不是摘要) by keyword.',
      'Use: 当你需要的细节在当前上下文(含压缩摘要)里找不到、或不确定之前是否讨论过时,先查这里,再问用户。',
      'Output: JSON {hits: [{segmentId, range, score, snippet}], hint}.',
    ].join(' '),
    schema: z.object({
      query: z.string().min(1).describe('关键词;用具体名词/路径/报错文本,不要整句'),
      limit: z.number().int().min(1).max(10).optional().describe('返回条数,默认 5'),
      sessionId: z.string().optional().describe('只查某个会话的归档'),
    }),
    requiredPermission: 'readonly',
    sensitivity: 'reversible',
    async execute(input, ctx) {
      const hits = await store.search(input.query, {
        ...(input.limit != null
          ? { limit: input.limit }
          : {}),
        ...(input.sessionId
          ? { sessionId: input.sessionId }
          : {}),
        // 检索按当前会话工作目录隔离,避免串进其他工作组的历史记忆
        ...(ctx.cwd
          ? { cwd: ctx.cwd }
          : {}),
      })
      return {
        output: JSON.stringify({
          hits,
          hint: hits.length > 0
            ? '用 memory_read 按 segmentId 取原文;只引用原文里真实存在的内容'
            : '没有命中。可以换关键词再查一次,仍没有就明确告诉用户"记忆里没有",不要猜。',
        }),
        meta: { hits: hits.length },
      }
    },
  })
}
