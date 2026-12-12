import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ToolContext } from './types'
// @env node
import { createServer } from 'node:http'
import { afterAll, describe, expect, it } from 'vitest'
import { webFetchTool } from './web-fetch'

const servers: Server[] = []
afterAll(async () => {
  for (const server of servers) {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

async function serveHtml(html: string): Promise<string> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(html)
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/page`
}

describe('webFetchTool', () => {
  it('strips html tags and decodes entities', async () => {
    const url = await serveHtml('<html><head><style>x{}</style><script>alert(1)</script></head><body><h1>标题</h1><p>内容 &amp; 更多</p></body></html>')
    const ctx: ToolContext = {
      cwd: '/s',
      env: { SIGMA_ALLOW_LOCAL_FETCH: '1' },
    }

    const result = await webFetchTool.execute({ url }, ctx)
    const payload = JSON.parse(result.output) as { format: string, text: string, fallbackReason?: string }
    expect(payload.format).toBe('html-stripped')
    expect(payload.text).toContain('标题')
    expect(payload.text).toContain('内容 & 更多')
    expect(payload.text).not.toContain('alert(1)')
    expect(payload.fallbackReason).toBeTruthy()
  })

  it('rejects non-https URLs outside loopback', async () => {
    const ctx: ToolContext = { cwd: '/s', env: {} }
    const result = await webFetchTool.execute({ url: 'http://example.com/x' }, ctx)
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.output)).toMatchObject({ error: 'unsupported_scheme' })
  })

  it('blocks loopback without the local-fetch flag', async () => {
    const url = await serveHtml('<p>hi</p>')
    const ctx: ToolContext = { cwd: '/s', env: {} }
    const result = await webFetchTool.execute({ url }, ctx)
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.output)).toMatchObject({ error: 'unsupported_scheme' })
  })

  it('reports http errors structurally', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(404)
      res.end()
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/missing`
    const ctx: ToolContext = {
      cwd: '/s',
      env: { SIGMA_ALLOW_LOCAL_FETCH: '1' },
    }

    const result = await webFetchTool.execute({ url }, ctx)
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.output)).toMatchObject({ error: 'http_error', status: 404 })
  })
})
