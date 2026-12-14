import type { AgentMessage } from '../core/types'
// @env node
import { randomUUID } from 'node:crypto'

/**
 * 会话模型。持久化/严格校验加载在 M2 落地;loop 只读写 messages。
 * usage 内嵌在 assistant 消息上,是跨会话恢复用量账本的根据。
 */
export interface Session {
  version: 1
  id: string
  createdAt: string
  /** 会话所属工作目录(会话分组的依据);旧文件可能没有 */
  cwd?: string
  /** 会话标题:取首条用户消息压缩生成;空表示未生成 */
  title?: string
  messages: AgentMessage[]
}

export function createSession(cwd?: string): Session {
  return {
    version: 1,
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    ...(cwd
      ? { cwd }
      : {}),
    messages: [],
  }
}
