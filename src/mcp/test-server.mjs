// 测试夹具:最小 stdio MCP 服务器,提供一个 ping 工具
import process from 'node:process'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const server = new Server(
  { name: 'test-mcp', version: '0.0.1' },
  {
    capabilities: { tools: {} },
  },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'ping',
      description: 'reply pong with the given message',
      inputSchema: {
        type: 'object',
        properties: {
          msg: { type: 'string' },
        },
      },
    },
  ],
}))

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name === 'ping') {
    return {
      content: [
        { type: 'text', text: `pong: ${JSON.stringify(request.params.arguments ?? {})}` },
      ],
    }
  }
  return {
    content: [
      { type: 'text', text: 'unknown tool' },
    ],
    isError: true,
  }
})

server.connect(new StdioServerTransport()).catch(() => process.exit(1))
