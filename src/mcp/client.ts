import type { RegisterOptions, ToolRegistry } from '../tools/registry'
// @env node
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { defineTool } from '../tools/registry'

export interface McpServerConfig {
  command: string
  args?: string[]
}

export interface McpConnectResult {
  server: string
  tools: string[]
}

/** MCP 工具入参不做客户端改写:透传给服务器校验;toJSONSchema 由注册表兜底 */
const passthroughSchema = z.custom<Record<string, unknown>>(value => typeof value === 'object' && value !== null)

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时(${ms}ms)`)), ms)
  })
  try {
    return await Promise.race([promise, timeout])
  }
  finally {
    if (timer)
      clearTimeout(timer)
  }
}

/**
 * 连接一个 stdio MCP 服务器并把它的工具注册为 mcp__<server>__<tool>。
 * 启动/握手失败抛错,由调用方记为显式 unsupported,绝不崩溃主进程。
 * MCP 工具能力未知:requiredPermission 保守取最高档。
 */
export async function connectMcpServer(
  name: string,
  config: McpServerConfig,
  registry: ToolRegistry,
  registerOptions?: RegisterOptions,
  timeoutMs = 10000,
): Promise<McpConnectResult> {
  const client = new Client({ name: 'sigma', version: '0.1.0' })
  const transport = new StdioClientTransport({ command: config.command, args: config.args ?? [] })

  try {
    await withTimeout(client.connect(transport), timeoutMs, `MCP "${name}" 连接`)
    const { tools } = await withTimeout(client.listTools(), timeoutMs, `MCP "${name}" 工具列表`)

    for (const tool of tools) {
      const fullName = `mcp__${name}__${tool.name}`
      registry.register(defineTool({
        name: fullName,
        description: tool.description ?? `MCP tool ${tool.name}`,
        schema: passthroughSchema,
        requiredPermission: 'dangerFullAccess',
        async execute(input) {
          const result = await client.callTool(
            { name: tool.name, arguments: input },
            undefined,
            { timeout: 60000 },
          )
          const content = (result.content ?? []) as Array<{ type: string, text?: string }>
          const text = content.map(c => c.type === 'text' && c.text
            ? c.text
            : `<${c.type}>`).join('\n')
          return { output: text || '(空结果)', isError: result.isError === true }
        },
      }), registerOptions)
    }

    return {
      server: name,
      tools: tools.map(t => `mcp__${name}__${t.name}`),
    }
  }
  catch (err) {
    throw new Error(`MCP "${name}" 连接失败: ${err instanceof Error
      ? err.message
      : String(err)}`)
  }
}

export function parseMcpConfig(json: unknown): Record<string, McpServerConfig> {
  const config = (json ?? {}) as { mcpServers?: Record<string, McpServerConfig> }
  const servers: Record<string, McpServerConfig> = {}
  for (const [name, value] of Object.entries(config.mcpServers ?? {})) {
    if (typeof value?.command === 'string')
      servers[name] = { command: value.command, args: value.args }
  }
  return servers
}
