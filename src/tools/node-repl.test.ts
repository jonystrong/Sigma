import type { ToolContext } from './types'
// @env node
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { nodeReplTool } from './node-repl'

async function sandbox(): Promise<ToolContext> {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-node-'))
  return { cwd: dir, env: {} }
}

describe('nodeReplTool', () => {
  it('evaluates a snippet and captures stdout', async () => {
    const ctx = await sandbox()
    const result = await nodeReplTool.execute({ code: 'console.log(1 + 1)' }, ctx)

    expect(result.isError).toBeFalsy()
    const payload = JSON.parse(result.output) as { stdout: string, exitCode: number }
    expect(payload.stdout.trim()).toBe('2')
    expect(payload.exitCode).toBe(0)
  })

  it('supports ESM imports', async () => {
    const ctx = await sandbox()
    const result = await nodeReplTool.execute({ code: 'import { Buffer } from \'node:buffer\'; console.log(Buffer.byteLength(\'abc\'))' }, ctx)
    expect((JSON.parse(result.output) as { stdout: string }).stdout.trim()).toBe('3')
  })

  it('reports syntax errors as errors with stderr', async () => {
    const ctx = await sandbox()
    const result = await nodeReplTool.execute({ code: 'const const broken' }, ctx)

    expect(result.isError).toBe(true)
    expect((JSON.parse(result.output) as { stderr: string }).stderr).toContain('SyntaxError')
  })

  it('kills on timeout', async () => {
    const ctx = await sandbox()
    const result = await nodeReplTool.execute({ code: 'setInterval(() => {}, 10000)', timeoutMs: 500 }, ctx)

    expect(result.isError).toBe(true)
    expect(JSON.parse(result.output)).toMatchObject({ interrupted: true, reason: 'timeout' })
  })
})
