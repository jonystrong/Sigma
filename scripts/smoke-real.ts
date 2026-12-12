// @env node
// M1 验收冒烟:真实 API 跑一轮「读文件 → 总结」。需 ANTHROPIC_API_KEY 或 ANTHROPIC_AUTH_TOKEN。
import process from 'node:process'
import { runTurn } from '../src/core/loop'
import { UsageTracker } from '../src/core/usage'
import { AnthropicClient, DEFAULT_MAX_TOKENS, DEFAULT_MODEL } from '../src/model/anthropic'
import { SYSTEM_PROMPT } from '../src/prompts/system'
import { createSession } from '../src/session/types'
import { readFileTool } from '../src/tools/read-file'
import { ToolRegistry } from '../src/tools/registry'

const registry = new ToolRegistry()
registry.register(readFileTool)
const session = createSession()
const tracker = new UsageTracker()

const summary = await runTurn(session, '读取 README.md,然后用一句话总结这个项目是做什么的', {
  model: new AnthropicClient(),
  modelId: process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL,
  system: SYSTEM_PROMPT,
  maxTokens: DEFAULT_MAX_TOKENS,
  tools: registry,
  permissions: {
    mode: 'workspaceWrite',
    requiredFor: name => registry.requiredFor(name),
  },
  usage: tracker,
  context: {
    cwd: process.cwd(),
    env: {},
  },
  onEvent: (event) => {
    if (event.type === 'text_delta')
      process.stdout.write(event.text)
    if (event.type === 'thinking_delta' && event.text)
      process.stdout.write(`\x1B[2m${event.text}\x1B[0m`)
    if (event.type === 'tool_use')
      console.log(`\n· ${event.name} ${JSON.stringify(event.input)}`)
  },
})

console.log(`\n\n[summary] iterations=${summary.iterations} usage=${JSON.stringify(summary.usage)}`)
const assistant = session.messages.find(m => m.role === 'assistant')
console.log(`[messages] ${session.messages.length} 条;assistant usage 内嵌=${assistant?.usage ? 'yes' : 'no'}`)
