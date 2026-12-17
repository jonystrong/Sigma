import type { AgentMessage } from '../core/types'

/**
 * 记忆层契约(R2 归档优先)。
 * 压缩不是"删掉旧消息",而是"把原文冻结到磁盘,再用带指针的摘要替换"。
 */

export interface MemorySegment {
  /** `${sessionId}#0001`,全局唯一,摘要里的指针就是它 */
  id: string
  sessionId: string
  /** 归档时会话所属工作目录:工作组之间检索记忆时据此隔离(旧数据可能缺失) */
  cwd?: string
  /** 会话内递增序号(从 1 开始) */
  seq: number
  /** 归档覆盖的消息下标区间 [from, to) */
  from: number
  to: number
  messageCount: number
  sha256: string
  createdAt: string
  /** 自动推断的主题(取首条用户消息前 60 字),用于 INDEX.md 人读 */
  topic: string
  /** 原文绝对路径 */
  rawPath: string
  /** 摘要 md 绝对路径(写完才有) */
  summaryPath?: string
  bytes: number
}

export interface MemoryHit {
  segmentId: string
  sessionId: string
  range: [number, number]
  score: number
  /** 命中处上下文片段(已压缩空白) */
  snippet: string
}

export interface ArchiveInput {
  sessionId: string
  /** 会话所属工作目录:落进索引供按工作组过滤;缺省表示不限定(旧行为) */
  cwd?: string
  messages: AgentMessage[]
  /** 只归档 [from, to) 这一段 */
  from: number
  to: number
  topic?: string
}

export interface MemoryStore {
  /** 冻结原文并更新索引;失败就是失败,调用方不得继续压缩 */
  archive: (input: ArchiveInput) => Promise<MemorySegment>
  /** 摘要落盘(带指针),失败不影响已经完成的归档 */
  saveSummary: (segment: MemorySegment, summary: string) => Promise<string>
  /** 全量索引(新在前) */
  index: () => Promise<MemorySegment[]>
  /**
   * 关键词检索:扫归档原文,返回命中片段与指针。
   * cwd 用于按工作目录隔离:只返回同组的段;不传则不限定(向后兼容)。
   */
  search: (query: string, options?: { limit?: number, sessionId?: string, cwd?: string }) => Promise<MemoryHit[]>
  /** 按指针取回原文(可只取一段),用于模型自查 */
  read: (segmentId: string, range?: [number, number]) => Promise<AgentMessage[]>
}
