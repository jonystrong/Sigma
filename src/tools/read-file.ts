// @env node
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { defineTool } from './registry'

const MAX_OUTPUT_CHARS = 30000
const MAX_FILE_BYTES = 5 * 1024 * 1024
const BINARY_SNIFF_BYTES = 8000

export const readFileTool = defineTool({
  name: 'read_file',
  description: [
    'Read a text file from disk and return its content.',
    'Use: inspecting source files, configs or notes before acting on them.',
    'The path is absolute or relative to the current working directory.',
    'Do NOT use for directories (list them with bash), binary files (rejected), or files over 5 MB.',
    'Output: raw file content; long files are truncated with an explicit note.',
  ].join(' '),
  schema: z.object({
    path: z.string().min(1).describe('File path, absolute or relative to cwd'),
  }),
  requiredPermission: 'readonly',
  sensitivity: 'reversible',
  async execute(input, ctx) {
    const target = isAbsolute(input.path)
      ? input.path
      : resolve(ctx.cwd, input.path)

    const info = await stat(target).catch(() => null)
    if (!info) {
      return {
        output: JSON.stringify({ error: 'not_found', path: target }),
        isError: true,
      }
    }
    if (info.isDirectory()) {
      return {
        output: JSON.stringify({ error: 'is_directory', path: target }),
        isError: true,
      }
    }
    if (info.size > MAX_FILE_BYTES) {
      return {
        output: JSON.stringify({ error: 'file_too_large', path: target, size: info.size }),
        isError: true,
      }
    }

    const buffer = await readFile(target)
    if (buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      return {
        output: JSON.stringify({ error: 'binary_file', path: target }),
        isError: true,
      }
    }

    let text = buffer.toString('utf8')
    const truncated = text.length > MAX_OUTPUT_CHARS
    if (truncated)
      text = text.slice(0, MAX_OUTPUT_CHARS)

    return {
      output: truncated
        ? `${text}\n\n[已截断:仅显示前 ${MAX_OUTPUT_CHARS} 字符,完整文件 ${buffer.length} 字节]`
        : text,
      meta: { path: target, bytes: buffer.length, truncated },
    }
  },
})
