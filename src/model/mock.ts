import type { AgentEvent, TokenUsage } from '../core/types'
import type { ModelClient, ModelRequest } from './types'

export interface MockToolUse {
  id: string
  name: string
  input: unknown
}

export interface MockTurn {
  text?: string
  toolUse?: MockToolUse
  toolUses?: MockToolUse[]
  usage?: TokenUsage
  /** 结尾不发 message_stop,用于模拟流中断(测试 loop 必须抛错) */
  omitStop?: boolean
  /** 本轮直接抛错(模拟模型不存在/网关故障,测试兜底重试) */
  failWith?: string
}

/** 脚本化模型客户端:loop 的全部测试都靠它,不碰网络 */
export class MockModelClient implements ModelClient {
  private cursor = 0

  constructor(private readonly script: MockTurn[]) {}

  async* stream(_req: ModelRequest): AsyncIterable<AgentEvent> {
    const turn = this.script[this.cursor]
    if (!turn)
      throw new Error(`MockModelClient: script exhausted at turn ${this.cursor}`)
    this.cursor++

    if (turn.failWith)
      throw new Error(turn.failWith)

    if (turn.text)
      yield { type: 'text_delta', text: turn.text }

    const uses = turn.toolUses ?? (turn.toolUse
      ? [turn.toolUse]
      : [])
    for (const use of uses) {
      yield {
        type: 'tool_use',
        id: use.id,
        name: use.name,
        input: use.input,
      }
    }

    yield { type: 'usage', usage: turn.usage ?? { inputTokens: 100, outputTokens: 20 } }

    if (!turn.omitStop)
      yield { type: 'message_stop' }
  }
}
