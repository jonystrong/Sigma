import type { ToolContext } from './types'
// @env node
import { spawnSync } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bashTool } from './bash'

const hasBash = spawnSync('bash', ['-c', 'true'], { windowsHide: true }).status === 0

async function sandbox(env: Record<string, string> = {}): Promise<ToolContext> {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-bash-'))
  return { cwd: dir, env }
}

describe('bashTool', () => {
  it.runIf(hasBash)('captures stdout and zero exit code', async () => {
    const ctx = await sandbox()
    const result = await bashTool.execute({ command: 'echo sigma-test' }, ctx)

    expect(result.isError).toBe(false)
    const payload = JSON.parse(result.output) as { stdout: string, exitCode: number }
    expect(payload.stdout.trim()).toBe('sigma-test')
    expect(payload.exitCode).toBe(0)
  })

  it.runIf(hasBash)('reports non-zero exits as errors with stderr', async () => {
    const ctx = await sandbox()
    const result = await bashTool.execute({ command: 'echo oops >&2; exit 3' }, ctx)

    expect(result.isError).toBe(true)
    const payload = JSON.parse(result.output) as { stdout: string, stderr: string, exitCode: number }
    expect(payload.exitCode).toBe(3)
    expect(payload.stderr).toContain('oops')
  })

  it.runIf(hasBash)('respects the tool context cwd', async () => {
    const ctx = await sandbox()
    const result = await bashTool.execute({ command: 'pwd' }, ctx)

    const payload = JSON.parse(result.output) as { stdout: string }
    expect(payload.stdout).toContain('sigma-bash-')
  })

  it.runIf(hasBash)('passes context env into the shell', async () => {
    const ctx = await sandbox({ SIGMA_TEST_VAR: 'hello-env' })
    const result = await bashTool.execute({ command: 'echo $SIGMA_TEST_VAR' }, ctx)

    expect((JSON.parse(result.output) as { stdout: string }).stdout.trim()).toBe('hello-env')
  })

  it.runIf(hasBash)('kills on timeout and reports an interrupted error', async () => {
    const ctx = await sandbox()
    const result = await bashTool.execute({ command: 'sleep 5', timeoutMs: 500 }, ctx)

    expect(result.isError).toBe(true)
    const payload = JSON.parse(result.output) as { interrupted: boolean, reason: string }
    expect(payload.interrupted).toBe(true)
    expect(payload.reason).toBe('timeout')
  })

  it.runIf(hasBash)('truncates very long output with a note', async () => {
    const ctx = await sandbox()
    const result = await bashTool.execute({ command: 'head -c 40000 /dev/zero | tr "\\0" "a"' }, ctx)

    const payload = JSON.parse(result.output) as { stdout: string, truncated: boolean }
    expect(payload.truncated).toBe(true)
    expect(payload.stdout).toContain('已截断')
  })
})
