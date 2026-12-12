import process from 'node:process'
// @env node
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ToolRegistry } from '../tools/registry'
import { connectMcpServer } from './client'

const fixture = fileURLToPath(new URL('./test-server.mjs', import.meta.url))

describe('mcpClient', () => {
  it('connects over stdio, registers namespaced tools and executes them', async () => {
    const registry = new ToolRegistry()
    const result = await connectMcpServer('test', {
      command: process.execPath,
      args: [fixture],
    }, registry)

    expect(result.tools).toEqual(['mcp__test__ping'])
    expect(registry.definitions().map(d => d.name)).toContain('mcp__test__ping')

    const response = await registry.execute('mcp__test__ping', JSON.stringify({ msg: 'hi' }), { cwd: '/s', env: {} })
    expect(response.isError).toBeFalsy()
    expect(response.output).toContain('pong')
    expect(response.output).toContain('hi')
  }, 30000)

  it('surfaces spawn failures as explicit errors', async () => {
    const registry = new ToolRegistry()
    await expect(connectMcpServer('bad', { command: 'definitely-not-a-real-binary-xyz' }, registry, undefined, 3000))
      .rejects
      .toThrow(/连接失败/)
  }, 30000)
})
