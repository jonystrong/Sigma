// @env node
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadCredentials } from './store'

describe('credentialsStore', () => {
  it('parses authToken with optional baseURL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-cred-'))
    const path = join(dir, 'credentials.json')
    await writeFile(path, JSON.stringify({ authToken: 'sk-token', baseURL: 'https://gw.example.com/api/anthropic' }), 'utf8')

    const { credentials, warning } = await loadCredentials(path)
    expect(warning).toBeUndefined()
    expect(credentials).toEqual({ authToken: 'sk-token', baseURL: 'https://gw.example.com/api/anthropic' })
  })

  it('accepts apiKey variant', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-cred-'))
    const path = join(dir, 'credentials.json')
    await writeFile(path, JSON.stringify({ apiKey: 'sk-ant-1' }), 'utf8')

    const { credentials } = await loadCredentials(path)
    expect(credentials).toEqual({ apiKey: 'sk-ant-1' })
  })

  it('returns null for a missing file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-cred-'))
    const { credentials, warning } = await loadCredentials(join(dir, 'credentials.json'))
    expect(credentials).toBeNull()
    expect(warning).toBeUndefined()
  })

  it('reports corrupt or auth-less files honestly without values', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-cred-'))

    const broken = join(dir, 'broken.json')
    await writeFile(broken, '{oops', 'utf8')
    const corrupt = await loadCredentials(broken)
    expect(corrupt.credentials).toBeNull()
    expect(corrupt.warning).toContain('不是合法 JSON')

    const authless = join(dir, 'authless.json')
    await writeFile(authless, JSON.stringify({ baseURL: 'https://gw.example.com' }), 'utf8')
    const missing = await loadCredentials(authless)
    expect(missing.credentials).toBeNull()
    expect(missing.warning).toContain('authToken/apiKey')
  })
})
