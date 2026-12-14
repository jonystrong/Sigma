import type { ToolContext } from './types'
// @env node
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { editFileTool } from './edit-file'

async function sandbox(content = 'alpha\nbeta\nalpha\n'): Promise<ToolContext> {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-edit-'))
  await writeFile(join(dir, 'f.txt'), content, 'utf8')
  return { cwd: dir, env: {} }
}

describe('editFileTool', () => {
  it('replaces a unique occurrence', async () => {
    const ctx = await sandbox('alpha\nbeta\n')
    const result = await editFileTool.execute({ path: 'f.txt', oldText: 'beta', newText: 'BETA' }, ctx)

    expect(result.isError).toBeFalsy()
    expect(await readFile(join(ctx.cwd, 'f.txt'), 'utf8')).toBe('alpha\nBETA\n')
    expect(JSON.parse(result.output)).toMatchObject({ ok: true, replacements: 1 })
    expect(result.meta?.change).toMatchObject({
      path: join(ctx.cwd, 'f.txt'),
      before: 'alpha\nbeta\n',
      after: 'alpha\nBETA\n',
      status: 'modified',
    })
  })

  it('rejects ambiguous matches unless replaceAll', async () => {
    const ctx = await sandbox()
    const ambiguous = await editFileTool.execute({ path: 'f.txt', oldText: 'alpha', newText: 'X' }, ctx)
    expect(ambiguous.isError).toBe(true)
    expect(JSON.parse(ambiguous.output)).toMatchObject({ error: 'text_ambiguous', occurrences: 2 })

    await editFileTool.execute({
      path: 'f.txt',
      oldText: 'alpha',
      newText: 'X',
      replaceAll: true,
    }, ctx)
    expect(await readFile(join(ctx.cwd, 'f.txt'), 'utf8')).toBe('X\nbeta\nX\n')
  })

  it('reports missing text and missing files', async () => {
    const ctx = await sandbox()
    const missingText = await editFileTool.execute({ path: 'f.txt', oldText: 'zzz', newText: 'x' }, ctx)
    expect(JSON.parse(missingText.output)).toMatchObject({ error: 'text_not_found' })

    const missingFile = await editFileTool.execute({ path: 'ghost.txt', oldText: 'a', newText: 'b' }, ctx)
    expect(JSON.parse(missingFile.output)).toMatchObject({ error: 'file_not_found' })
  })

  it('refuses paths escaping the workspace', async () => {
    const ctx = await sandbox()
    const result = await editFileTool.execute({ path: '../evil.txt', oldText: 'a', newText: 'b' }, ctx)
    expect(JSON.parse(result.output)).toMatchObject({ error: 'path_escapes_workspace' })
  })
})
