// @env node
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { defineTool } from './registry'

export const writeFileTool = defineTool({
  name: 'write_file',
  description: [
    'Create or overwrite a text file with the given content (atomic tmp+rename write).',
    'Use: writing new files or replacing a file wholesale.',
    'Paths are resolved against the current working directory and MUST stay inside it; escaping paths are rejected.',
    'Do NOT use for binary content.',
    'Output: JSON {ok, path, bytes}.',
  ].join(' '),
  schema: z.object({
    path: z.string().min(1).describe('File path, absolute or relative to cwd; must be inside the workspace'),
    content: z.string().describe('Full file content to write'),
  }),
  requiredPermission: 'workspaceWrite',
  sensitivity: 'sensitive',
  async execute(input, ctx) {
    const target = isAbsolute(input.path)
      ? input.path
      : resolve(ctx.cwd, input.path)

    // 模型给出的 path 是不可信输出:词法检查 confinement,防止越出工作区
    const rel = relative(resolve(ctx.cwd), target)
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      return {
        output: JSON.stringify({ error: 'path_escapes_workspace', path: target }),
        isError: true,
      }
    }

    // 写入前抓原文,供工具栏生成逐行 diff;读失败按新建文件处理
    const before = await readFile(target, 'utf8').catch(() => null)
    await mkdir(dirname(target), { recursive: true })

    const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(tmp, input.content, 'utf8')
    await rename(tmp, target)

    return {
      output: JSON.stringify({
        ok: true,
        path: target,
        bytes: Buffer.byteLength(input.content, 'utf8'),
      }),
      meta: {
        path: target,
        change: {
          path: target,
          before: before ?? '',
          after: input.content,
          status: before === null
            ? 'created'
            : 'modified',
        },
      },
    }
  },
})
