import type { AgentEvent, AgentMessage } from '../core/types'

export interface ModelRequest {
  model: string
  system: string
  messages: AgentMessage[]
  tools: Array<{ name: string, description: string, inputSchema: object }>
  maxTokens: number
  /** 传输层中断信号(Ctrl-C 等),provider 适配器负责接给底层请求 */
  signal?: AbortSignal
}

/**
 * 模型客户端的 provider 中立接口:core 只认这个抽象,不感知 Anthropic/网关差异。
 * 实现必须产出以 message_stop 结尾的事件流。
 */
export interface ModelClient {
  stream: (req: ModelRequest) => AsyncIterable<AgentEvent>
}
