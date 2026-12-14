// @env node
import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { resolveInsideWorkspace, writeAtomic } from './fs-utils'
import { defineTool } from './registry'

export const editFileTool = defineTool({
  name: 'edit_file',
  description: [
    'Replace exact text inside an existing file (atomic write).',
    'Use: small precise edits. For wholesale rewrites prefer write_file.',
    'oldText must match exactly (including whitespace) and appear exactly once, or pass replaceAll.',
    'Paths must stay inside the current working directory.',
    'Output: JSON {ok, path, replacements}. Errors: file_not_found / text_not_found / text_ambiguous / path_escapes_workspace.',
  ].join(' '),
  schema: z.object({
    path: z.string().min(1).describe('File path, absolute or relative to cwd; must be inside the workspace'),
    oldText: z.string().min(1).describe('Exact text to replace'),
    newText: z.string().describe('Replacement text (empty string deletes)'),
    replaceAll: z.boolean().optional().describe('Replace every occurrence instead of requiring exactly one'),
  }),
  requiredPermission: 'workspaceWrite',
  sensitivity: 'sensitive',
  async execute(input, ctx) {
    const resolved = resolveInsideWorkspace(ctx, input.path)
    if (!resolved.ok) {
      return {
        output: JSON.stringify({ error: resolved.error, path: input.path }),
        isError: true,
      }
    }
    const target = resolved.path

    const info = await stat(target).catch(() => null)
    if (!info || info.isDirectory()) {
      return {
        output: JSON.stringify({ error: 'file_not_found', path: target }),
        isError: true,
      }
    }

    const content = await readFile(target, 'utf8')
    const occurrences = content.split(input.oldText).length - 1
    if (occurrences === 0) {
      return {
        output: JSON.stringify({ error: 'text_not_found', path: target }),
        isError: true,
      }
    }
    if (occurrences > 1 && !input.replaceAll) {
      return {
        output: JSON.stringify({
          error: 'text_ambiguous',
          path: target,
          occurrences,
          hint: '提供更长的 oldText 或传 replaceAll: true',
        }),
        isError: true,
      }
    }

    const updated = input.replaceAll
      ? content.split(input.oldText).join(input.newText)
      : content.replace(input.oldText, input.newText)

    await writeAtomic(target, updated)
    const replacements = input.replaceAll ? occurrences : 1
    return {
      output: JSON.stringify({ ok: true, path: target, replacements }),
      meta: {
        path: target,
        replacements,
        change: {
          path: target,
          before: content,
          after: updated,
          status: 'modified',
        },
      },
    }
  },
})
