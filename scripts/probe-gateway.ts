import type { MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/messages'
// @env node
// 网关兼容性探针:逐项测试 Messages API 参数在当前网关的支持情况(读 ANTHROPIC_* 环境变量)
import Anthropic from '@anthropic-ai/sdk'

const model = 'glm-5.3-flash'
const CANDIDATES = [
  'glm-5.3-flash[1m]',
  'glm-5.3-flash',
  'glm-5.3',
  'glm-4.6',
  'glm-4.5',
]

async function attempt(label: string, extra: Partial<MessageCreateParamsNonStreaming>, probeModel = model): Promise<void> {
  const client = new Anthropic()
  try {
    const message = await client.messages.create({
      model: probeModel,
      max_tokens: 256,
      messages: [
        { role: 'user', content: 'hi' },
      ],
      ...extra,
    })
    const text = message.content.map((b) => {
      return b.type === 'text'
        ? b.text
        : `<${b.type}>`
    }).join(' ')
    console.log(`${label}: OK  stop=${message.stop_reason}  "${text.slice(0, 60)}"`)
  }
  catch (error) {
    const message = error instanceof Error
      ? error.message
      : String(error)
    console.log(`${label}: FAIL  ${message.slice(0, 220)}`)
  }
}

await attempt('bare', {})
for (const candidate of CANDIDATES)
  await attempt(`model=${candidate}`, {}, candidate)
await attempt('stream-like-long-max-tokens', { max_tokens: 8192 })
await attempt('thinking-adaptive', {
  thinking: { type: 'adaptive' },
})
await attempt('thinking-adaptive-display', {
  thinking: { type: 'adaptive', display: 'summarized' },
})
await attempt('output-config-effort', {
  output_config: { effort: 'high' },
})
await attempt('cache-control', {
  cache_control: { type: 'ephemeral' },
})
await attempt('tools', {
  tools: [
    {
      name: 'echo',
      description: 'echo a message',
      input_schema: {
        type: 'object',
        properties: {
          message: { type: 'string' },
        },
        required: ['message'],
      },
    },
  ],
})
