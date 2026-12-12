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
  messages: AgentMessage[]
}

export function createSession(): Session {
  return {
    version: 1,
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    messages: [],
  }
}
