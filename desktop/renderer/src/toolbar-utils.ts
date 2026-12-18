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

/** 产物分类:页面 / 图片 / 视频 / 其余按代码处理 */
export type ArtifactKind = 'page' | 'image' | 'video' | 'code'

const PAGE_EXTENSION: Record<string, true> = { html: true, htm: true }

const IMAGE_EXTENSION: Record<string, true> = {
  png: true,
  jpg: true,
  jpeg: true,
  gif: true,
  webp: true,
  svg: true,
  ico: true,
  bmp: true,
  avif: true,
}

/** 只收录 Chromium <video> 能直接解码的容器;avi/mkv 等不可解码格式如实归入代码/二进制提示 */
const VIDEO_EXTENSION: Record<string, true> = {
  mp4: true,
  webm: true,
  mov: true,
  m4v: true,
}

function extOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot < 0
    ? ''
    : path.slice(dot + 1).toLowerCase()
}

/** 会话产物按扩展名归类:页面走内置浏览器,图片/视频走媒体预览,其余按代码文本预览 */
export function artifactKindOf(path: string): ArtifactKind {
  const ext = extOf(path)
  if (PAGE_EXTENSION[ext])
    return 'page'
  if (IMAGE_EXTENSION[ext])
    return 'image'
  if (VIDEO_EXTENSION[ext])
    return 'video'
  return 'code'
}

/** 媒体预览分类:图片 / 视频;非媒体返回 null(走文本预览) */
export function mediaKindOf(path: string): 'image' | 'video' | null {
  const ext = extOf(path)
  if (IMAGE_EXTENSION[ext])
    return 'image'
  return VIDEO_EXTENSION[ext]
    ? 'video'
    : null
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
