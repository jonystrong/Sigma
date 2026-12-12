// @env node
// M0 冒烟:mock 驱动跑一遍完整 turn,人工核对事件流与会话结构
import process from 'node:process'
import { runTurn } from '../src/core/loop'
import { UsageTracker } from '../src/core/usage'
import { MockModelClient } from '../src/model/mock'
import { createSession } from '../src/session/types'
import { echoTool } from '../src/tools/echo'
import { ToolRegistry } from '../src/tools/registry'

const registry = new ToolRegistry()
registry.register(echoTool)
const session = createSession()

const summary = await runTurn(session, '验证 echo 工具链路', {
  model: new MockModelClient([
    {
      text: '好的,我先调用 echo 工具验证链路。\n',
      toolUse: {
        id: 't1',
        name: 'echo',
        input: { message: 'hello from Sigma M0' },
      },
    },
    { text: '工具返回正常,M0 链路验证完成。' },
  ]),
  modelId: 'mock-1',
  system: 'You are Sigma, a personal agent CLI.',
  maxTokens: 1024,
  tools: registry,
  permissions: {
    mode: 'workspaceWrite',
    requiredFor: name => registry.requiredFor(name),
  },
  usage: new UsageTracker(),
  context: {
    cwd: process.cwd(),
    env: {},
  },
  onEvent: (event) => {
    if (event.type === 'text_delta') {
      process.stdout.write(event.text)
    }
    else {
      console.log(`\n[event] ${JSON.stringify(event)}`)
    }
  },
})

console.log('\n[summary]', JSON.stringify(summary, null, 2))
console.log('[messages]', session.messages.length)
