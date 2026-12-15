import type { FileChange } from '../core/types'
import type { FileChangeRecord } from './types'

/**
 * 变更记录以单个文件为最小粒度:同一会话同一路径只保留一条。
 * id 由 sessionId + path 决定,引擎持久层与渲染层实时事件共用这套公式,
 * 保证 diff 标签和工具结果能稳定对应到同一条文件记录。
 */
function fileChangeId(sessionId: string, path: string): string {
  return `${sessionId}-file-${encodeURIComponent(path)}`
}

/**
 * 合并同文件变更:保留第一次的 before 作为累计 diff 起点,
 * after / toolUseId / at 取最新,新建文件被后续修改仍标记为新建。
 */
export function mergeFileChange(
  records: FileChangeRecord[],
  sessionId: string,
  toolUseId: string,
  change: FileChange,
  at: number,
): FileChangeRecord {
  const index = records.findIndex(item => item.path === change.path)
  const previous = index >= 0
    ? records[index]!
    : undefined
  const next: FileChangeRecord = {
    id: fileChangeId(sessionId, change.path),
    sessionId,
    toolUseId,
    at,
    path: change.path,
    before: previous?.before ?? change.before,
    after: change.after,
    status: previous?.status === 'created' && change.status === 'modified'
      ? 'created'
      : change.status,
  }
  if (index >= 0)
    records.splice(index, 1)
  records.unshift(next)
  return next
}

/** 单次文件变更操作:同一文件多次编辑时保留每次的 before/after,用于分支会话继承和精确回滚 */
export interface FileChangeOp extends FileChange {
  toolUseId: string
  at: number
}

/** 收集消息中 assistant 发起的所有 tool_use id(判断一次编辑是否属于当前会话窗口) */
export function collectToolUseIds(messages: Array<{ role: string, content: Array<{ type: string, id?: string }> }>): Set<string> {
  const ids = new Set<string>()
  for (const message of messages) {
    if (message.role !== 'assistant')
      continue
    for (const block of message.content) {
      if (block.type === 'tool_use' && typeof block.id === 'string')
        ids.add(block.id)
    }
  }
  return ids
}
