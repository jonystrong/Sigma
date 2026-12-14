import type { FileChange } from './sigma'
import { createPatch, diffLines } from 'diff'

export interface DiffStats {
  added: number
  removed: number
}

/** 统计逐行增删;diff 库按行块返回,count 是该块行数 */
export function diffStats(change: Pick<FileChange, 'before' | 'after'>): DiffStats {
  let added = 0
  let removed = 0
  for (const part of diffLines(change.before, change.after)) {
    if (part.added)
      added += part.count ?? part.value.split('\n').length - 1
    else if (part.removed)
      removed += part.count ?? part.value.split('\n').length - 1
  }
  return { added, removed }
}

/** 生成标准 unified diff 文本,供下载成 .patch 文件 */
export function unifiedPatch(change: FileChange): string {
  const name = change.path.replaceAll('\\', '/')
  return createPatch(name, change.before, change.after, `a/${name}`, `b/${name}`, { context: 3 })
}

/** 按扩展名给 vue-diff-next / highlight.js 传语言名;未知语言按纯文本处理 */
export function languageFromPath(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  const aliases: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    vue: 'vue',
    html: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    json: 'json',
    md: 'markdown',
    yml: 'yaml',
    yaml: 'yaml',
    py: 'python',
    rs: 'rust',
    go: 'go',
    java: 'java',
    sh: 'bash',
    ps1: 'powershell',
    sql: 'sql',
    xml: 'xml',
  }
  return aliases[ext] ?? 'plaintext'
}

/** 人类可读的文件大小 */
export function formatBytes(size?: number): string {
  if (size == null)
    return ''
  if (size < 1024)
    return `${size} B`
  if (size < 1024 * 1024)
    return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}
