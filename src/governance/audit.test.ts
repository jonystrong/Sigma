// @env node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FileAuditSink } from './audit'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('fileAuditSink', () => {
  it('按月份追加 jsonl,一行一条', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sigma-audit-'))
    dirs.push(root)
    const sink = new FileAuditSink(root)

    await sink.record({
      ts: '2026-12-14T01:00:00.000Z',
      kind: 'mode',
      mode: 'workspaceWrite',
      decision: 'allow',
    })
    await sink.record({
      ts: '2026-12-14T02:00:00.000Z',
      kind: 'permission',
      tool: 'bash',
      decision: 'deny',
    })

    const content = await readFile(join(root, 'audit', '2026-12.jsonl'), 'utf8')
    const lines = content.trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0]!).kind).toBe('mode')
    expect(JSON.parse(lines[1]!).tool).toBe('bash')
  })

  it('写盘失败交给 onError,不抛给调用方', async () => {
    const errors: unknown[] = []
    const sink = new FileAuditSink(join(tmpdir(), 'sigma-audit-\u0000bad'), e => errors.push(e))
    await expect(sink.record({ ts: '2026-12-14T01:00:00.000Z', kind: 'mode' })).resolves.toBeUndefined()
    expect(errors).toHaveLength(1)
  })
})
