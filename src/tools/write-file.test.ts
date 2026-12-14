import type { ToolContext } from './types'
// @env node
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeFileTool } from './write-file'

async function sandbox(): Promise<ToolContext> {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-write-'))
  return { cwd: dir, env: {} }
}

describe('writeFileTool', () => {
  it('creates nested files and reports bytes', async () => {
    const ctx = await sandbox()

    const result = await writeFileTool.execute({ path: 'a/b/c.txt', content: '内容' }, ctx)
    expect(result.isError).toBeFalsy()
    expect(JSON.parse(result.output)).toMatchObject({ ok: true, bytes: 6 })
    expect(result.meta?.change).toMatchObject({
      path: join(ctx.cwd, 'a/b/c.txt'),
      before: '',
      after: '内容',
      status: 'created',
    })

    const written = await readFile(join(ctx.cwd, 'a/b/c.txt'), 'utf8')
    expect(written).toBe('内容')
  })

  it('overwrites existing files atomically without leaving tmp residue', async () => {
    const ctx = await sandbox()
    await writeFile(join(ctx.cwd, 'f.txt'), 'old', 'utf8')

    const result = await writeFileTool.execute({ path: 'f.txt', content: 'new content' }, ctx)
    expect(result.meta?.change).toMatchObject({
      before: 'old',
      after: 'new content',
      status: 'modified',
    })

    expect(await readFile(join(ctx.cwd, 'f.txt'), 'utf8')).toBe('new content')
    expect(await readdir(ctx.cwd)).not.toContain(expect.stringMatching(/\.tmp$/))
  })

  it('rejects paths escaping the workspace', async () => {
    const ctx = await sandbox()

    const outside = await writeFileTool.execute({ path: '../outside.txt', content: 'x' }, ctx)
    expect(outside.isError).toBe(true)
    expect(JSON.parse(outside.output)).toMatchObject({ error: 'path_escapes_workspace' })

    const absolute = await writeFileTool.execute({ path: 'C:/Windows/evil.txt', content: 'x' }, ctx)
    expect(absolute.isError).toBe(true)
  })

  it('still allows absolute paths inside the workspace', async () => {
    const ctx = await sandbox()
    const nested = join(ctx.cwd, 'deep')
    await mkdir(nested, { recursive: true })

    const result = await writeFileTool.execute({
      path: join(nested, 'ok.txt'),
      content: 'fine',
    }, ctx)
    expect(result.isError).toBeFalsy()
  })
})
