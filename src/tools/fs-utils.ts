import type { ToolContext } from './types'
// @env node
import { randomBytes } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

const MAX_OUTPUT_CHARS = 30000

export type WorkspacePath
  = | { ok: true, path: string }
    | { ok: false, error: string }

/**
 * 模型给出的 path 是不可信输出:词法 confinement,绝对/相对路径都收敛到工作区内。
 * read 类工具不做此限制(只读无害),write/edit 类必须经过这里。
 */
export function resolveInsideWorkspace(ctx: ToolContext, inputPath: string): WorkspacePath {
  const target = isAbsolute(inputPath)
    ? inputPath
    : resolve(ctx.cwd, inputPath)
  const rel = relative(resolve(ctx.cwd), target)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    return { ok: false, error: 'path_escapes_workspace' }
  return { ok: true, path: target }
}

/** 原子写(tmp+rename);崩溃不留半个文件 */
export async function writeAtomic(target: string, content: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(tmp, content, 'utf8')
  await rename(tmp, target)
}

export function truncateWithNote(text: string, max = MAX_OUTPUT_CHARS): { text: string, truncated: boolean } {
  if (text.length <= max)
    return { text, truncated: false }
  return { text: `${text.slice(0, max)}\n[已截断:仅显示前 ${max} 字符]`, truncated: true }
}
