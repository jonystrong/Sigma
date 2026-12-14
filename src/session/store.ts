import type { AgentMessage } from '../core/types'
import type { Session } from './types'
import { readdir, readFile, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
// @env node
import { z } from 'zod'
import { atomicWriteFile } from '../fs/atomic'

const tokenUsageSchema = z.strictObject({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number().optional(),
  cacheCreationTokens: z.number().optional(),
})

const contentBlockSchema = z.union([
  z.strictObject({
    type: z.literal('text'),
    text: z.string(),
  }),
  z.strictObject({
    type: z.literal('thinking'),
    text: z.string(),
    signature: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal('tool_use'),
    id: z.string(),
    name: z.string(),
    input: z.unknown(),
  }),
  z.strictObject({
    type: z.literal('tool_result'),
    toolUseId: z.string(),
    output: z.string(),
    isError: z.boolean(),
  }),
])

const messageSchema = z.strictObject({
  role: z.enum(['user', 'assistant', 'system']),
  content: z.array(contentBlockSchema),
  usage: tokenUsageSchema.optional(),
})

const sessionFileSchema = z.strictObject({
  version: z.literal(1),
  id: z.string().min(1),
  createdAt: z.string().min(1),
  cwd: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  messages: z.array(messageSchema),
})

export function defaultSessionsDir(): string {
  return join(homedir(), '.sigma', 'sessions')
}

function sessionFileName(session: Session): string {
  return `${session.id}.json`
}

/** 原子写(tmp+rename,Windows 占用退避/copy 兜底);崩溃不留半个文件 */
export async function saveSession(session: Session, dir = defaultSessionsDir()): Promise<string> {
  const target = join(dir, sessionFileName(session))
  await atomicWriteFile(target, JSON.stringify({ ...session, version: 1 }, null, 2))
  return target
}

/**
 * 严格校验加载:未知字段/角色/块类型一律报错,绝不静默丢弃。
 * 静默丢块会在 resume 后产生 API 400。
 */
export async function loadSessionFile(path: string): Promise<Session> {
  const raw = await readFile(path, 'utf8')
  let json: unknown
  try {
    json = JSON.parse(raw)
  }
  catch (err) {
    throw new Error(`session file is not valid JSON: ${path} (${err instanceof Error
      ? err.message
      : String(err)})`)
  }
  const parsed = sessionFileSchema.safeParse(json)
  if (!parsed.success)
    throw new Error(`session file failed strict validation: ${path} (${parsed.error.message})`)

  const data = parsed.data
  return {
    version: 1,
    id: data.id,
    createdAt: data.createdAt,
    ...(data.cwd
      ? { cwd: data.cwd }
      : {}),
    ...(data.title
      ? { title: data.title }
      : {}),
    messages: data.messages as AgentMessage[],
  }
}

export interface SessionSummary {
  file: string
  id: string
  createdAt: string
  /** 会话所属工作目录(分组依据);旧会话可能没有 */
  cwd?: string
  /** 会话标题(可能未生成) */
  title?: string
  messageCount: number
  preview: string
  modifiedAt: number
}

/** 列出会话(按最近活动排序)。损坏文件跳过并如实标注,不影响其余列表 */
export async function listSessions(dir = defaultSessionsDir()): Promise<SessionSummary[]> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  }
  catch {
    return []
  }

  const summaries: SessionSummary[] = []
  for (const entry of entries) {
    if (!entry.endsWith('.json'))
      continue
    const file = join(dir, entry)
    const info = await stat(file).catch(() => null)
    if (!info)
      continue
    try {
      const raw = JSON.parse(await readFile(file, 'utf8')) as Partial<Session>
      const firstUser = (raw.messages ?? []).find(m => m.role === 'user')
      const firstText = firstUser?.content.find(b => b.type === 'text')
      summaries.push({
        file,
        id: raw.id ?? entry,
        createdAt: raw.createdAt ?? '',
        ...(raw.cwd
          ? { cwd: raw.cwd }
          : {}),
        ...(raw.title
          ? { title: raw.title }
          : {}),
        messageCount: raw.messages?.length ?? 0,
        preview: firstText && firstText.type === 'text'
          ? firstText.text.slice(0, 60)
          : '(无文本)',
        modifiedAt: info.mtimeMs,
      })
    }
    catch {
      summaries.push({
        file,
        id: entry,
        createdAt: '',
        messageCount: -1,
        preview: '(损坏文件,已跳过)',
        modifiedAt: info.mtimeMs,
      })
    }
  }
  return summaries.sort((a, b) => b.modifiedAt - a.modifiedAt)
}

/** 跨会话检索命中:片段含前后文,便于在结果列表里直接看出上下文 */
export interface SessionSearchHit {
  sessionId: string
  title?: string
  cwd?: string
  snippet: string
}

/** 单个内容块的可检索文本;工具块把名称/参数/结果一起纳入 */
function blockText(block: AgentMessage['content'][number]): string {
  switch (block.type) {
    case 'text':
      return block.text
    case 'thinking':
      return block.text
    case 'tool_use':
      return `${block.name} ${JSON.stringify(block.input) ?? ''}`
    case 'tool_result':
      return block.output
  }
}

/** 取命中位置前后各一段,压平空白,便于单行展示 */
function snippetAround(text: string, at: number, length: number): string {
  const flat = text.replace(/\s+/g, ' ')
  const needle = text.slice(at, at + length).replace(/\s+/g, ' ')
  const index = flat.toLowerCase().indexOf(needle.toLowerCase())
  const start = index < 0
    ? 0
    : Math.max(0, index - 30)
  const end = index < 0
    ? Math.min(flat.length, 80)
    : Math.min(flat.length, index + needle.length + 40)
  return `${start > 0
    ? '…'
    : ''}${flat.slice(start, end)}${end < flat.length
    ? '…'
    : ''}`
}

/** 单个会话内的命中:每条消息最多算一处,会话内最多 max 条 */
function hitsInSession(
  raw: Partial<Session>,
  fallbackId: string,
  needle: string,
  max: number,
): SessionSearchHit[] {
  const found: SessionSearchHit[] = []
  for (const message of raw.messages ?? []) {
    if (found.length >= max)
      break
    const block = (message.content ?? [])
      .find(item => blockText(item).toLowerCase().includes(needle))
    if (!block)
      continue
    const text = blockText(block)
    found.push({
      sessionId: raw.id ?? fallbackId,
      ...(raw.title
        ? { title: raw.title }
        : {}),
      ...(raw.cwd
        ? { cwd: raw.cwd }
        : {}),
      snippet: snippetAround(text, text.toLowerCase().indexOf(needle), needle.length),
    })
  }
  return found
}

/**
 * 跨会话全文检索(不区分大小写):每个会话最多 3 条命中,总条数受 limit 约束。
 * 损坏文件跳过,不阻塞其余结果。
 */
export async function searchSessions(query: string, dir = defaultSessionsDir(), limit = 40): Promise<SessionSearchHit[]> {
  const needle = query.trim().toLowerCase()
  if (!needle)
    return []

  let entries: string[]
  try {
    entries = await readdir(dir)
  }
  catch {
    return []
  }

  const hits: SessionSearchHit[] = []
  for (const entry of entries) {
    if (hits.length >= limit)
      break
    if (!entry.endsWith('.json'))
      continue
    let raw: Partial<Session>
    try {
      raw = JSON.parse(await readFile(join(dir, entry), 'utf8')) as Partial<Session>
    }
    catch {
      continue
    }
    hits.push(...hitsInSession(raw, entry.slice(0, -5), needle, 3))
  }
  return hits.slice(0, limit)
}

/** 会话标题:压掉全部多余空白(跨行合并),超长截断(不调模型,零成本) */
export function compressTitle(text: string, max = 24): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (!collapsed)
    return '新会话'
  return collapsed.length > max
    ? `${collapsed.slice(0, max)}…`
    : collapsed
}

export function estimateTokens(messages: AgentMessage[]): number {
  let chars = 0
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'text' || block.type === 'thinking')
        chars += block.text.length
      if (block.type === 'tool_result')
        chars += block.output.length
    }
  }
  return Math.ceil(chars / 4)
}

/** 按 id 删除会话文件;找不到返回 false */
export async function removeSessionById(id: string, dir = defaultSessionsDir()): Promise<boolean> {
  const sessions = await listSessions(dir)
  const target = sessions.find(s => s.id === id)
  if (!target)
    return false
  await unlink(target.file)
  return true
}
