import type { ToolContext } from './types'
// @env node
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { globTool } from './glob'

async function sandbox(): Promise<ToolContext> {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-glob-'))
  await writeFile(join(dir, 'a.ts'), 'x', 'utf8')
  await mkdir(join(dir, 'sub'), { recursive: true })
  await writeFile(join(dir, 'sub', 'b.ts'), 'y', 'utf8')
  await writeFile(join(dir, 'notes.md'), 'z', 'utf8')
  return { cwd: dir, env: {} }
}

describe('globTool', () => {
  it('matches nested patterns', async () => {
    const ctx = await sandbox()
    const result = await globTool.execute({ pattern: '**/*.ts' }, ctx)

    const payload = JSON.parse(result.output) as { count: number, matches: string[] }
    expect(payload.count).toBe(2)
    expect(payload.matches.some(m => m.includes('a.ts'))).toBe(true)
    expect(payload.matches.some(m => m.includes('b.ts'))).toBe(true)
  })

  it('filters by extension', async () => {
    const ctx = await sandbox()
    const result = await globTool.execute({ pattern: '*.md' }, ctx)
    const payload = JSON.parse(result.output) as { count: number }
    expect(payload.count).toBe(1)
  })

  it('supports a custom base directory', async () => {
    const ctx = await sandbox()
    const result = await globTool.execute({ pattern: '*.ts', base: 'sub' }, ctx)
    const payload = JSON.parse(result.output) as { matches: string[] }
    expect(payload.matches[0]).toContain('b.ts')
  })
})
