import type { ToolContext } from './types'
// @env node
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { grepTool } from './grep'

async function sandbox(): Promise<ToolContext> {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-grep-'))
  await writeFile(join(dir, 'code.ts'), 'export const alpha = 1\nexport const beta = 2\n', 'utf8')
  await mkdir(join(dir, 'sub'), { recursive: true })
  await writeFile(join(dir, 'sub', 'more.ts'), 'const gamma = alpha + 1\n', 'utf8')
  return { cwd: dir, env: {} }
}

describe('grepTool', () => {
  it('finds matches across the tree with file:line output', async () => {
    const ctx = await sandbox()
    const result = await grepTool.execute({ pattern: 'alpha' }, ctx)

    expect(result.isError).toBeFalsy()
    const payload = JSON.parse(result.output) as { count: number, lines: string }
    expect(payload.count).toBe(2)
    expect(payload.lines).toContain('code.ts:1:')
    expect(payload.lines).toContain(join('sub', 'more.ts'))
  })

  it('honors the include filter', async () => {
    const ctx = await sandbox()
    const result = await grepTool.execute({ pattern: 'alpha', include: 'more.ts' }, ctx)
    const payload = JSON.parse(result.output) as { count: number }
    expect(payload.count).toBe(1)
  })

  it('reports invalid regexes structurally', async () => {
    const ctx = await sandbox()
    const result = await grepTool.execute({ pattern: '([unclosed' }, ctx)
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.output)).toMatchObject({ error: 'invalid_regex' })
  })

  it('returns empty result for no matches', async () => {
    const ctx = await sandbox()
    const result = await grepTool.execute({ pattern: 'nomatch-xyz' }, ctx)
    const payload = JSON.parse(result.output) as { count: number }
    expect(payload.count).toBe(0)
    expect(result.isError).toBeFalsy()
  })
})
