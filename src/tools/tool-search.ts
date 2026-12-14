import type { ToolRegistry } from './registry'
import type { ToolSpec } from './types'
import { z } from 'zod'
import { defineTool } from './registry'

/** ToolSearch 风格的延迟工具检索:命中即载入,返回其定义供模型直接调用 */
export function createToolSearchTool(registry: ToolRegistry): ToolSpec {
  return defineTool({
    name: 'tool_search',
    description: [
      'Search deferred tools by keyword and load matching ones for immediate use.',
      'Use: when you need a tool that is not in your current tool list (todo, web_search, node_repl, mcp__* ...).',
      'Output: JSON {loaded: [{name, description}], remaining: [names still deferred]}.',
    ].join(' '),
    schema: z.object({
      query: z.string().min(1).describe('Keywords, e.g. "todo" or "web search"'),
    }),
    requiredPermission: 'readonly',
    sensitivity: 'reversible',
    async execute(input) {
      const { loaded, candidates } = registry.searchAndLoad(input.query)
      return {
        output: JSON.stringify({
          loaded,
          remaining: candidates,
          hint: loaded.length > 0
            ? '已载入,可直接调用'
            : '未命中;可换关键词再试或直接使用现有工具',
        }),
        meta: { loaded: loaded.length },
      }
    },
  })
}
