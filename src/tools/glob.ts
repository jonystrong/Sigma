// @env node
import { glob } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'
import { truncateWithNote } from './fs-utils'
import { defineTool } from './registry'

const MAX_MATCHES = 200

export const globTool = defineTool({
  name: 'glob',
  description: [
    'Find files by glob pattern (e.g. "src/**/*.ts", "*.json").',
    'Use: locating files by name/layout before reading them. Do NOT use for content search (use grep).',
    'Base directory defaults to the current working directory.',
    'Output: JSON {count, matches}; capped at 200 entries.',
  ].join(' '),
  schema: z.object({
    pattern: z.string().min(1).describe('Glob pattern, relative to base'),
    base: z.string().optional().describe('Base directory, absolute or relative to cwd (default: cwd)'),
  }),
  requiredPermission: 'readonly',
  sensitivity: 'reversible',
  async execute(input, ctx) {
    const base = resolve(ctx.cwd, input.base ?? '.')
    const matches: string[] = []
    try {
      for await (const entry of glob(input.pattern, { cwd: base })) {
        matches.push(entry)
        if (matches.length >= MAX_MATCHES)
          break
      }
    }
    catch (err) {
      return {
        output: JSON.stringify({
          error: 'glob_failed',
          reason: err instanceof Error
            ? err.message
            : String(err),
        }),
        isError: true,
      }
    }

    const joined = matches.join('\n')
    const { text, truncated } = truncateWithNote(joined)
    return {
      output: JSON.stringify({
        count: matches.length,
        matches: truncated
          ? `${text}\n[matches 已截断]`
          : matches,
      }),
      meta: { count: matches.length },
    }
  },
})
