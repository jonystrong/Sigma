import type { AgentMessage } from '../core/types'
import type { Session } from './types'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
// @env node
import process from 'node:process'
import { z } from 'zod'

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
  messages: z.array(messageSchema),
})

export function defaultSessionsDir(): string {
  return join(homedir(), '.sigma', 'sessions')
}

function sessionFileName(session: Session): string {
  return `${session.id}.json`
}

/** 原子写(tmp+rename);崩溃不留半个文件 */
export async function saveSession(session: Session, dir = defaultSessionsDir()): Promise<string> {
  await mkdir(dir, { recursive: true })
  const target = join(dir, sessionFileName(session))
  const tmp = `${target}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify({ ...session, version: 1 }, null, 2), 'utf8')
  await rename(tmp, target)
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
    messages: data.messages as AgentMessage[],
  }
}

export interface SessionSummary {
  file: string
  id: string
  createdAt: string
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
