// @env node
import type { AgentMessage } from '../core/types'
import type { ArchiveInput, MemoryHit, MemorySegment, MemoryStore } from './types'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { atomicWriteFile } from '../fs/atomic'

/**
 * 文件型记忆库:`<root>/<sessionId>/NNNN-full.json` + `NNNN-summary.md`,
 * 索引 `<root>/index.json`(机器读)与 `<root>/INDEX.md`(人读)。
 *
 * 约定:
 * - 先写原文再写索引:原文没落盘就没有 segment,压缩必须放弃;
 * - 所有写盘走 atomicWriteFile,半个 JSON 不会污染下次读取;
 * - 索引损坏按空处理,但原文文件仍在,可人工重建。
 */
const MAX_SCAN_BYTES = 4 * 1024 * 1024
const SNIPPET_RADIUS = 80

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function topicOf(messages: AgentMessage[], fallback: string): string {
  for (const message of messages) {
    if (message.role !== 'user')
      continue
    for (const block of message.content) {
      if (block.type === 'text' && block.text.trim()) {
        const text = block.text.replace(/\s+/g, ' ').trim()
        return text.length > 60
          ? `${text.slice(0, 60)}…`
          : text
      }
    }
  }
  return fallback
}

function clampSnippet(text: string, index: number): string {
  const start = Math.max(0, index - SNIPPET_RADIUS)
  const end = Math.min(text.length, index + SNIPPET_RADIUS)
  return `${start > 0
    ? '…'
    : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length
    ? '…'
    : ''}`
}

export class FileMemoryStore implements MemoryStore {
  constructor(private readonly root: string) {}

  private fileOf(segmentId: string): string {
    const [sessionId, seq] = segmentId.split('#')
    if (!sessionId || !seq)
      throw new Error(`非法记忆指针:${segmentId}`)
    return join(this.root, sessionId, `${seq}-full.json`)
  }

  private indexPath(): string {
    return join(this.root, 'index.json')
  }

  async index(): Promise<MemorySegment[]> {
    try {
      const parsed = JSON.parse(await readFile(this.indexPath(), 'utf8')) as unknown
      if (!Array.isArray(parsed))
        return []
      return parsed.filter((item): item is MemorySegment =>
        item != null
        && typeof item === 'object'
        && typeof (item as MemorySegment).id === 'string'
        && typeof (item as MemorySegment).sessionId === 'string'
        && typeof (item as MemorySegment).seq === 'number'
        && typeof (item as MemorySegment).rawPath === 'string',
      )
    }
    catch {
      return []
    }
  }

  private async writeIndex(segments: MemorySegment[]): Promise<void> {
    const sorted = [...segments].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.seq - a.seq)
    await atomicWriteFile(this.indexPath(), `${JSON.stringify(sorted, null, 2)}\n`)
    const lines = [
      '# 记忆索引',
      '',
      '| 指针 | 会话 | 消息区间 | 主题 | 时间 |',
      '| --- | --- | --- | --- | --- |',
      ...sorted.map(segment => `| \`${segment.id}\` | ${segment.sessionId.slice(0, 8)} | [${segment.from}, ${segment.to}) | ${segment.topic.replace(/\|/g, '\\|')} | ${segment.createdAt} |`),
      '',
    ]
    await atomicWriteFile(join(this.root, 'INDEX.md'), lines.join('\n'))
  }

  async archive(input: ArchiveInput): Promise<MemorySegment> {
    const slice = input.messages.slice(input.from, input.to)
    if (slice.length === 0)
      throw new Error('归档区间为空')

    const existing = await this.index()
    const seq = Math.max(0, ...existing.filter(s => s.sessionId === input.sessionId).map(s => s.seq)) + 1
    const id = `${input.sessionId}#${String(seq).padStart(4, '0')}`
    const rawPath = join(this.root, input.sessionId, `${String(seq).padStart(4, '0')}-full.json`)
    const raw = `${JSON.stringify(slice, null, 2)}\n`

    // 先写原文;写不成功就没有 segment,压缩必须放弃
    await atomicWriteFile(rawPath, raw)

    const segment: MemorySegment = {
      id,
      sessionId: input.sessionId,
      ...(input.cwd
        ? {
            cwd: resolve(input.cwd),
          }
        : {}),
      seq,
      from: input.from,
      to: input.to,
      messageCount: slice.length,
      sha256: sha256(raw),
      createdAt: new Date().toISOString(),
      topic: input.topic?.trim() || topicOf(slice, `第 ${seq} 段`),
      rawPath,
      bytes: Buffer.byteLength(raw, 'utf8'),
    }
    await this.writeIndex([segment, ...existing])
    return segment
  }

  async saveSummary(segment: MemorySegment, summary: string): Promise<string> {
    const summaryPath = join(this.root, segment.sessionId, `${String(segment.seq).padStart(4, '0')}-summary.md`)
    const body = [
      `# ${segment.id}`,
      '',
      `- 会话:\`${segment.sessionId}\``,
      `- 消息区间:[${segment.from}, ${segment.to}) 共 ${segment.messageCount} 条`,
      `- 原文:\`${segment.rawPath}\``,
      `- 校验:sha256:${segment.sha256.slice(0, 16)}…`,
      `- 时间:${segment.createdAt}`,
      '',
      '## 摘要',
      '',
      summary.trim(),
      '',
    ].join('\n')
    await atomicWriteFile(summaryPath, body)
    const existing = await this.index()
    const next = existing.map(item => item.id === segment.id
      ? { ...item, summaryPath }
      : item)
    await this.writeIndex(next)
    return summaryPath
  }

  async search(query: string, options: { limit?: number, sessionId?: string, cwd?: string } = {}): Promise<MemoryHit[]> {
    const limit = options.limit ?? 5
    const needle = query.trim().toLowerCase()
    if (!needle)
      return []
    const segments = (await this.index()).filter((s) => {
      if (options.sessionId && s.sessionId !== options.sessionId)
        return false
      // 工作组隔离:带 cwd 的段只在同组可见;无 cwd 的旧段保持全局可见(向后兼容)
      if (options.cwd && s.cwd && resolve(s.cwd) !== resolve(options.cwd))
        return false
      return true
    })
    const hits: MemoryHit[] = []
    for (const segment of segments) {
      let text: string
      try {
        text = await readFile(segment.rawPath, 'utf8')
      }
      catch {
        continue
      }
      if (text.length > MAX_SCAN_BYTES)
        continue
      const haystack = text.toLowerCase()
      const at = haystack.indexOf(needle)
      if (at < 0)
        continue
      const occurrences = haystack.split(needle).length - 1
      hits.push({
        segmentId: segment.id,
        sessionId: segment.sessionId,
        range: [segment.from, segment.to],
        score: occurrences,
        snippet: clampSnippet(text, at),
      })
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit)
  }

  async read(segmentId: string, range?: [number, number]): Promise<AgentMessage[]> {
    const raw = JSON.parse(await readFile(this.fileOf(segmentId), 'utf8')) as unknown
    if (!Array.isArray(raw))
      return []
    const messages = raw as AgentMessage[]
    if (!range)
      return messages
    const [from, to] = range
    return messages.slice(Math.max(0, from), Math.max(0, to))
  }
}
