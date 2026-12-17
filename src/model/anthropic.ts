import type { AgentEvent, AgentMessage, ContentBlock, TokenUsage } from '../core/types'
import type { ModelClient, ModelRequest } from './types'
// @env node
import Anthropic from '@anthropic-ai/sdk'

export interface AnthropicClientConfig {
  /** Anthropic API 密钥(x-api-key 头,部分网关使用) */
  apiKey?: string
  /** Bearer 令牌(Authorization 头,网关常用) */
  authToken?: string
  /** 模型网关地址 */
  baseURL?: string
  /** 完整 URL:baseURL 直接作为请求地址,路由原样使用、不再拼接 /v1/messages */
  fullURL?: boolean
  /** 认证字段:API_KEY 用 x-api-key,其余(AUTH_TOKEN)用 Bearer */
  authField?: 'AUTH_TOKEN' | 'API_KEY'
  maxRetries?: number
}

export const DEFAULT_MODEL = 'claude-opus-5-5'
/** 流式请求给足输出空间(128K 上限需流式);避免 max_tokens 截断 */
export const DEFAULT_MAX_TOKENS = 64000
const DEFAULT_EFFORT = 'high'

/**
 * 官方 SDK 适配:「流式给眼睛、终态给逻辑」。
 * 原始事件逐个转成 text/thinking 增量推给 UI,finalMessage() 取完整块后
 * 产出 tool_use / usage / message_stop。缺 message_stop 的路径由 loop 抛错兜底。
 */
export class AnthropicClient implements ModelClient {
  private client: Anthropic
  /** 完整请求地址;非空时覆盖 SDK 默认的 /v1/messages 路径 */
  private fullURL: string
  /** 逐请求覆盖的认证头:API_KEY 时清掉 Bearer、改用 x-api-key */
  private authHeaders: Record<string, string | null>

  constructor(config: AnthropicClientConfig = {}) {
    this.client = new Anthropic({
      ...(config.apiKey
        ? { apiKey: config.apiKey }
        : {}),
      ...(config.authToken
        ? { authToken: config.authToken }
        : {}),
      ...(config.baseURL
        ? { baseURL: config.baseURL }
        : {}),
      ...(config.maxRetries != null
        ? { maxRetries: config.maxRetries }
        : {}),
    })
    this.fullURL = config.fullURL && config.baseURL
      ? config.baseURL
      : ''
    this.authHeaders = config.authField === 'API_KEY'
      ? { 'authorization': null, 'x-api-key': config.apiKey ?? '' }
      : {}
  }

  async* stream(req: ModelRequest): AsyncIterable<AgentEvent> {
    const { systemExtra, rest } = takeLeadingSystem(req.messages)
    const system = [req.system, ...systemExtra].filter(Boolean).join('\n\n')

    const stream = this.client.messages.stream({
      model: req.model,
      max_tokens: req.maxTokens,
      ...(system
        ? { system }
        : {}),
      messages: toApiMessages(rest),
      tools: req.tools.map(tool => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
      })),
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: DEFAULT_EFFORT },
      cache_control: { type: 'ephemeral' },
    }, {
      ...(this.fullURL
        ? { path: this.fullURL }
        : {}),
      ...(Object.keys(this.authHeaders).length > 0
        ? { headers: this.authHeaders }
        : {}),
      signal: req.signal,
    })

    for await (const chunk of stream) {
      if (chunk.type === 'content_block_delta') {
        const event = deltaToEvent(chunk.delta)
        if (event)
          yield event
      }
    }

    const final = await stream.finalMessage()
    if (final.stop_reason === 'refusal') {
      const category = final.stop_details?.category ?? 'unknown'
      throw new Error(`model refused the request (category: ${category}); turn discarded`)
    }

    for (const block of final.content) {
      if (block.type === 'tool_use') {
        yield {
          type: 'tool_use',
          id: block.id,
          name: block.name,
          input: block.input,
        }
      }
    }

    yield {
      type: 'usage',
      usage: toTokenUsage(final.usage),
    }
    yield { type: 'message_stop' }
  }
}

function deltaToEvent(delta: Anthropic.ContentBlockDeltaEvent['delta']): AgentEvent | null {
  switch (delta.type) {
    case 'text_delta':
      return { type: 'text_delta', text: delta.text }
    case 'thinking_delta':
      return { type: 'thinking_delta', text: delta.thinking }
    case 'signature_delta':
      return { type: 'signature_delta', signature: delta.signature }
    default:
      return null
  }
}

/**
 * 压缩产物是 messages[0] 上的 system 续接消息;Messages API 不允许首条为 system,
 * 这里把它合并进 system 参数,其余消息原样下发。
 */
function takeLeadingSystem(messages: AgentMessage[]): { systemExtra: string[], rest: AgentMessage[] } {
  const systemExtra: string[] = []
  const rest = [...messages]
  while (rest[0]?.role === 'system') {
    const message = rest.shift()
    if (!message)
      break
    for (const block of message.content) {
      if (block.type === 'text')
        systemExtra.push(block.text)
    }
  }
  return { systemExtra, rest }
}

function toApiMessages(messages: AgentMessage[]): Anthropic.MessageParam[] {
  // system 角色的 content 联合类型与块消息不兼容;M1 不会产生 system 消息,整体收窄。
  // 运行中注入(injectMessage)会在 tool_use/tool_result 序列之间插入独立 user 消息,
  // Messages API 要求 user/assistant 严格交替,这里把连续同角色的块合并进同一条再下发。
  const params: Anthropic.MessageParam[] = []
  for (const message of messages) {
    const role = message.role as Anthropic.MessageParam['role']
    const content = message.content.map(toApiBlock).filter(block => block !== null)
    const last = params[params.length - 1]
    if (last && last.role === role) {
      const blocks = last.content as Anthropic.ContentBlockParam[]
      blocks.push(...content)
    }
    else {
      params.push({ role, content } as Anthropic.MessageParam)
    }
  }
  return params
}

function toApiBlock(block: ContentBlock): Anthropic.ContentBlockParam | null {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text }
    case 'thinking':
      // 缺 signature 的 thinking 块无法通过 preserved-thinking 校验,只能弃置
      return block.signature
        ? { type: 'thinking', thinking: block.text, signature: block.signature }
        : null
    case 'tool_use':
      return {
        type: 'tool_use',
        id: block.id,
        name: block.name,
        input: block.input as Anthropic.ToolUseBlockParam['input'],
      }
    case 'tool_result':
      return {
        type: 'tool_result',
        tool_use_id: block.toolUseId,
        content: block.output,
        is_error: block.isError,
      }
  }
}

function toTokenUsage(usage: Anthropic.Usage): TokenUsage {
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens || undefined,
    cacheCreationTokens: usage.cache_creation_input_tokens || undefined,
  }
}
