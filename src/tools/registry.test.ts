import type { ToolContext, ToolSpec } from './types'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { echoTool } from './echo'
import { defineTool, ToolRegistry } from './registry'

const ctx: ToolContext = { cwd: '/sandbox', env: {} }

const boomTool = defineTool({
  name: 'boom',
  description: 'always crashes',
  schema: z.object({}),
  requiredPermission: 'readonly',
  async execute() {
    throw new Error('exploded')
  },
})

function registryWith(...tools: ToolSpec[]): ToolRegistry {
  const registry = new ToolRegistry()
  for (const tool of tools)
    registry.register(tool)
  return registry
}

describe('toolRegistry', () => {
  it('rejects duplicate registration', () => {
    const registry = registryWith(echoTool)
    expect(() => registry.register(echoTool)).toThrow(/already registered/)
  })

  it('returns a structured error for unknown tools', async () => {
    const registry = registryWith(echoTool)
    const result = await registry.execute('nope', '{}', ctx)

    expect(result.isError).toBe(true)
    expect(result.output).toContain('unknown tool "nope"')
  })

  it('reports invalid JSON input', async () => {
    const registry = registryWith(echoTool)
    const result = await registry.execute('echo', '{oops', ctx)

    expect(result.isError).toBe(true)
    expect(result.output).toContain('invalid JSON')
  })

  it('validates input against the zod schema', async () => {
    const registry = registryWith(echoTool)
    const result = await registry.execute('echo', JSON.stringify({ message: '' }), ctx)

    expect(result.isError).toBe(true)
    expect(result.output).toContain('invalid input')
  })

  it('executes a valid tool and returns its output', async () => {
    const registry = registryWith(echoTool)
    const result = await registry.execute('echo', JSON.stringify({ message: 'pong' }), ctx)

    expect(result).toEqual({ output: 'pong' })
  })

  it('converts tool crashes into structured errors', async () => {
    const registry = registryWith(boomTool)
    const result = await registry.execute('boom', '{}', ctx)

    expect(result.isError).toBe(true)
    expect(result.output).toContain('crashed')
    expect(result.output).toContain('exploded')
  })

  it('defaults unregistered tools to dangerFullAccess', () => {
    const registry = registryWith(echoTool)

    expect(registry.requiredFor('echo')).toBe('readonly')
    expect(registry.requiredFor('ghost')).toBe('dangerFullAccess')
  })

  it('derives JSON schema and honors the allowed whitelist', () => {
    const registry = registryWith(echoTool, boomTool)

    const all = registry.definitions()
    expect(all.map(d => d.name)).toEqual(['echo', 'boom'])

    const echoDef = all.find(d => d.name === 'echo')
    const schema = echoDef?.inputSchema as { type?: string, required?: string[] }
    expect(schema?.type).toBe('object')
    expect(schema?.required).toEqual(['message'])

    expect(registry.definitions(new Set(['boom'])).map(d => d.name)).toEqual(['boom'])
    expect(registry.definitions(new Set())).toHaveLength(0)
  })

  it('hides deferred tools until searchAndLoad matches them', () => {
    const registry = registryWith(echoTool)
    registry.register(boomTool, { deferred: true })

    expect(registry.isDeferred('boom')).toBe(true)
    expect(registry.definitions().map(d => d.name)).toEqual(['echo'])
    expect(registry.names()).toContain('boom')
    expect(registry.requiredFor('boom')).toBe('readonly')

    const miss = registry.searchAndLoad('完全不相关')
    expect(miss.loaded).toHaveLength(0)
    expect(registry.definitions().map(d => d.name)).toEqual(['echo'])

    const hit = registry.searchAndLoad('crash boom')
    expect(hit.loaded.map(d => d.name)).toEqual(['boom'])
    expect(registry.isDeferred('boom')).toBe(false)
    expect(registry.definitions().map(d => d.name)).toEqual(['echo', 'boom'])
  })

  it('falls back to a loose schema when toJSONSchema is not possible', () => {
    const registry = new ToolRegistry()
    registry.register(defineTool({
      name: 'passthrough',
      description: 'custom schema tool',
      schema: z.custom<Record<string, unknown>>(value => typeof value === 'object' && value !== null),
      requiredPermission: 'readonly',
      async execute() {
        return { output: 'ok' }
      },
    }))

    const def = registry.definitions()[0]
    const schema = def?.inputSchema as { type?: string, additionalProperties?: boolean }
    expect(schema?.type).toBe('object')
    expect(schema?.additionalProperties).toBe(true)
  })
})
