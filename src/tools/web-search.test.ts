import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
// @env node
import { createServer } from 'node:http'
import { afterAll, describe, expect, it } from 'vitest'
import { createWebSearchTool } from './web-search'

const servers: Server[] = []
afterAll(async () => {
  for (const server of servers) {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

const FAKE_DDG = `
<html><body>
<table>
<tr><td><a rel="nofollow" class="result-link" href="https://docs.example.com/guide">指南页</a></td></tr>
<tr><td class="result-snippet">这是<b>指南</b>的摘要文本</td></tr>
<tr><td><a rel="nofollow" class="result-link" href="https://blog.example.com/post">博客文章</a></td></tr>
<tr><td class="result-snippet">博客摘要</td></tr>
</table>
</body></html>`

describe('webSearchTool', () => {
  it('parses results from the injected endpoint', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(FAKE_DDG)
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/lite/`

    const tool = createWebSearchTool(endpoint)
    const result = await tool.execute({ query: '测试' }, { cwd: '/s', env: {} })
    const payload = JSON.parse(result.output) as { count: number, results: Array<{ title: string, url: string, snippet: string }> }

    expect(payload.count).toBe(2)
    expect(payload.results[0]).toMatchObject({ title: '指南页', url: 'https://docs.example.com/guide' })
    expect(payload.results[0]?.snippet).toContain('指南')
  })

  it('fails honestly when nothing can be parsed', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<html><body>没有结果结构</body></html>')
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/lite/`

    const tool = createWebSearchTool(endpoint)
    const result = await tool.execute({ query: '测试' }, { cwd: '/s', env: {} })
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.output)).toMatchObject({ error: 'no_results_parsed' })
  })
})
