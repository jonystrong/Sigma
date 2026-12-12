import type { ToolContext } from './types'
// @env node
import { Buffer } from 'node:buffer'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readFileTool } from './read-file'

async function sandbox(): Promise<ToolContext> {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-read-'))
  return { cwd: dir, env: {} }
}

describe('readFileTool', () => {
  it('reads a text file', async () => {
    const ctx = await sandbox()
    await writeFile(join(ctx.cwd, 'note.txt'), '第一行\nsecond line', 'utf8')

    const result = await readFileTool.execute({ path: 'note.txt' }, ctx)
    expect(result.isError).toBeFalsy()
    expect(result.output).toBe('第一行\nsecond line')
    expect(result.meta).toMatchObject({ truncated: false })
  })

  it('accepts absolute paths', async () => {
    const ctx = await sandbox()
    const target = join(ctx.cwd, 'abs.txt')
    await writeFile(target, 'abs', 'utf8')

    const result = await readFileTool.execute({ path: target }, ctx)
    expect(result.output).toBe('abs')
  })

  it('returns structured errors for missing paths and directories', async () => {
    const ctx = await sandbox()

    const missing = await readFileTool.execute({ path: 'ghost.txt' }, ctx)
    expect(missing.isError).toBe(true)
    expect(JSON.parse(missing.output)).toMatchObject({ error: 'not_found' })

    const dir = await readFileTool.execute({ path: '.' }, ctx)
    expect(dir.isError).toBe(true)
    expect(JSON.parse(dir.output)).toMatchObject({ error: 'is_directory' })
  })

  it('rejects binary files', async () => {
    const ctx = await sandbox()
    await writeFile(join(ctx.cwd, 'blob.bin'), Buffer.from([0x4C, 0x00, 0x01, 0x02]))

    const result = await readFileTool.execute({ path: 'blob.bin' }, ctx)
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.output)).toMatchObject({ error: 'binary_file' })
  })

  it('truncates long files with an explicit note', async () => {
    const ctx = await sandbox()
    await writeFile(join(ctx.cwd, 'big.txt'), 'a'.repeat(40000), 'utf8')

    const result = await readFileTool.execute({ path: 'big.txt' }, ctx)
    expect(result.meta).toMatchObject({ truncated: true })
    expect(result.output).toContain('已截断')
    expect(result.output.length).toBeLessThan(40000)
  })
})
