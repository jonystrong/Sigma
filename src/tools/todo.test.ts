import type { ToolContext } from './types'
// @env node
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { todoListTool, todoWriteTool } from './todo'

async function sandbox(): Promise<ToolContext> {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-todo-'))
  return {
    cwd: dir,
    env: { SIGMA_DIR: dir },
  }
}

describe('todoTools', () => {
  it('adds, lists, completes and removes', async () => {
    const ctx = await sandbox()

    const added = await todoWriteTool.execute({ action: 'add', text: '写 M2 测试' }, ctx)
    expect(added.isError).toBeFalsy()
    const items = JSON.parse(added.output) as { items: Array<{ id: number, text: string, done: boolean }> }
    expect(items.items).toHaveLength(1)
    const id = items.items[0]?.id ?? 0

    const listed = await todoListTool.execute({}, ctx)
    expect(JSON.parse(listed.output).items).toHaveLength(1)

    await todoWriteTool.execute({ action: 'done', id }, ctx)
    const afterDone = JSON.parse((await todoListTool.execute({}, ctx)).output) as { items: Array<{ done: boolean }> }
    expect(afterDone.items[0]?.done).toBe(true)

    await todoWriteTool.execute({ action: 'remove', id }, ctx)
    const afterRemove = JSON.parse((await todoListTool.execute({}, ctx)).output) as { items: unknown[] }
    expect(afterRemove.items).toHaveLength(0)
  })

  it('validates inputs structurally', async () => {
    const ctx = await sandbox()

    const noText = await todoWriteTool.execute({ action: 'add' }, ctx)
    expect(noText.isError).toBe(true)

    const badId = await todoWriteTool.execute({ action: 'done', id: 99 }, ctx)
    expect(JSON.parse(badId.output)).toMatchObject({ error: 'not_found' })
  })

  it('treats a corrupted store honestly', async () => {
    const ctx = await sandbox()
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(ctx.env.SIGMA_DIR ?? '', 'todos.json'), '{broken', 'utf8')

    const listed = await todoListTool.execute({}, ctx)
    const payload = JSON.parse(listed.output) as { items: unknown[], warning?: string }
    expect(payload.items).toEqual([])
    expect(payload.warning).toContain('损坏')
  })
})
