import type { AgentMessage } from '../core/types'
import type { Session } from './types'
import { mkdir, readdir, readFile, rm, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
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

/** 组目录内的会话文件名:每个会话独占一个 <cwd>/.sigma/<sessionId>/ 目录 */
const GROUP_SESSION_FILE = 'session.json'

function groupSessionDir(cwd: string, sessionId: string): string {
  return join(cwd, '.sigma', sessionId)
}

export function groupSessionFile(cwd: string, sessionId: string): string {
  return join(groupSessionDir(cwd, sessionId), GROUP_SESSION_FILE)
}

/** 文件是否位于组目录的会话子目录内 */
export function isGroupSessionFile(path: string): boolean {
  return basename(path) === GROUP_SESSION_FILE
    && basename(dirname(dirname(path))) === '.sigma'
}

function sessionFileName(session: Session): string {
  return `${session.id}.json`
}

/** 会话文件的兜底 id:全局目录取文件名,组目录取 <sessionId> 子目录名 */
function fallbackIdOf(file: string): string {
  return isGroupSessionFile(file)
    ? basename(dirname(file))
    : basename(file, '.json')
}

/**
 * 汇总两处会话文件:默认目录的 <id>.json + 已注册组目录下 .sigma/<id>/session.json。
 * 组目录来自 config.json 的 sessionGroups(由引擎维护),重复路径去掉。
 */
async function sessionFilesOf(dir: string, groupDirs: string[] = []): Promise<string[]> {
  const files: string[] = []
  const seen = new Set<string>()
  const add = (file: string): void => {
    const key = resolve(file)
    if (!seen.has(key)) {
      seen.add(key)
      files.push(file)
    }
  }
  for (const entry of await readdir(dir).catch(() => [] as string[])) {
    if (entry.endsWith('.json'))
      add(join(dir, entry))
  }
  for (const cwd of groupDirs) {
    const root = join(cwd, '.sigma')
    const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isDirectory())
        add(join(root, entry.name, GROUP_SESSION_FILE))
    }
  }
  return files
}

/** 原子写(tmp+rename,Windows 占用退避/copy 兜底);崩溃不留半个文件 */
export async function saveSessionAt(session: Session, path: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true })
  await atomicWriteFile(path, JSON.stringify({ ...session, version: 1 }, null, 2))
  return path
}

/** 把会话写入组目录(每个会话一个目录),返回实际文件路径 */
export async function saveSessionToGroup(session: Session, cwd: string): Promise<string> {
  return saveSessionAt(session, groupSessionFile(cwd, session.id))
}

/** 原子写(tmp+rename,Windows 占用退避/copy 兜底);崩溃不留半个文件 */
export async function saveSession(session: Session, dir = defaultSessionsDir()): Promise<string> {
  return saveSessionAt(session, join(dir, sessionFileName(session)))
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

/** 读取单个会话文件的概要;损坏文件标注为跳过,不阻塞其余列表 */
async function readSessionSummary(file: string, modifiedAt: number): Promise<SessionSummary> {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8')) as Partial<Session>
    const firstUser = (raw.messages ?? []).find(m => m.role === 'user')
    const firstText = firstUser?.content.find(b => b.type === 'text')
    return {
      file,
      id: raw.id ?? fallbackIdOf(file),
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
      modifiedAt,
    }
  }
  catch {
    return {
      file,
      id: fallbackIdOf(file),
      createdAt: '',
      messageCount: -1,
      preview: '(损坏文件,已跳过)',
      modifiedAt,
    }
  }
}

/** 列出会话(按最近活动排序)。默认目录与已注册组目录一起扫;损坏文件跳过并如实标注 */
export async function listSessions(dir = defaultSessionsDir(), groupDirs: string[] = []): Promise<SessionSummary[]> {
  const byId = new Map<string, SessionSummary>()
  for (const file of await sessionFilesOf(dir, groupDirs)) {
    const info = await stat(file).catch(() => null)
    if (!info)
      continue
    const summary = await readSessionSummary(file, info.mtimeMs)
    // 同一 id 在两处都有文件(迁移残留)时取较新的一份
    const prev = byId.get(summary.id)
    if (!prev || prev.modifiedAt < summary.modifiedAt)
      byId.set(summary.id, summary)
  }
  return [
    ...byId.values(),
  ].sort((a, b) => b.modifiedAt - a.modifiedAt)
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
export async function searchSessions(
  query: string,
  dir = defaultSessionsDir(),
  limit = 40,
  groupDirs: string[] = [],
): Promise<SessionSearchHit[]> {
  const needle = query.trim().toLowerCase()
  if (!needle)
    return []

  const hits: SessionSearchHit[] = []
  const seen = new Set<string>()
  for (const file of await sessionFilesOf(dir, groupDirs)) {
    if (hits.length >= limit)
      break
    let raw: Partial<Session>
    try {
      raw = JSON.parse(await readFile(file, 'utf8')) as Partial<Session>
    }
    catch {
      continue
    }
    const id = raw.id ?? fallbackIdOf(file)
    if (seen.has(id))
      continue
    seen.add(id)
    hits.push(...hitsInSession(raw, id, needle, 3))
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

/** 按 id 删除会话文件:默认目录与组目录一起查,命中全部删掉;找不到返回 false */
export async function removeSessionById(
  id: string,
  dir = defaultSessionsDir(),
  groupDirs: string[] = [],
): Promise<boolean> {
  let removed = false
  for (const file of await sessionFilesOf(dir, groupDirs)) {
    let raw: Partial<Session>
    try {
      raw = JSON.parse(await readFile(file, 'utf8')) as Partial<Session>
    }
    catch {
      // 损坏文件无法确认归属,按兜底 id 判断
      raw = {}
    }
    if ((raw.id ?? fallbackIdOf(file)) !== id)
      continue
    await unlink(file).catch(() => {})
    removed = true
    // 组目录里删掉 <cwd>/.sigma/<sessionId>/ 整个会话目录(含附件缓存)
    if (isGroupSessionFile(file))
      await rm(dirname(file), { recursive: true, force: true }).catch(() => {})
    // 默认目录里的会话缓存是 sessions/<sessionId>/(与 <id>.json 同名目录)
    else
      await rm(join(dir, id), { recursive: true, force: true }).catch(() => {})
  }
  return removed
}

/**
 * 把默认目录里已有(带 cwd)的会话迁移到各自组目录的 .sigma/<sessionId>/ 下。
 * 先写目标再删源文件,任一步失败都保留原文件;cwd 无效或就是默认目录本身时跳过。
 * 返回成功迁移涉及的组目录,调用方负责注册到 config.json。
 */
export async function migrateSessionsToGroups(dir: string): Promise<{ cwds: string[], moved: number, failures: string[] }> {
  const roots = new Set<string>()
  const failures: string[] = []
  let moved = 0
  const entries = await readdir(dir).catch(() => [] as string[])
  for (const entry of entries) {
    if (!entry.endsWith('.json'))
      continue
    const source = join(dir, entry)
    let raw: Partial<Session>
    try {
      raw = JSON.parse(await readFile(source, 'utf8')) as Partial<Session>
    }
    catch {
      continue
    }
    const cwd = raw.cwd
    const id = raw.id ?? basename(entry, '.json')
    if (!cwd || !id || resolve(cwd) === resolve(dir))
      continue
    const info = await stat(cwd).catch(() => null)
    if (!info?.isDirectory())
      continue
    const target = groupSessionFile(cwd, id)
    try {
      await mkdir(dirname(target), { recursive: true })
      await atomicWriteFile(target, JSON.stringify(raw, null, 2))
      await unlink(source)
    }
    catch (err) {
      await unlink(target).catch(() => {})
      failures.push(`${entry}: ${err instanceof Error
        ? err.message
        : String(err)}`)
      continue
    }
    roots.add(resolve(cwd))
    moved++
  }
  const cwds = [...roots]
  return { cwds, moved, failures }
}
