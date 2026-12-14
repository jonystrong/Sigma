// @env node
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { atomicWriteFile } from './atomic'

describe('atomicWriteFile', () => {
  it('creates parent directories and writes content', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-atomic-'))
    const target = join(dir, 'nested', 'file.json')

    await atomicWriteFile(target, '{"a":1}')
    expect(await readFile(target, 'utf8')).toBe('{"a":1}')
  })

  it('overwrites an existing target and leaves no tmp residue', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-atomic-'))
    const target = join(dir, 'f.json')
    await atomicWriteFile(target, 'old')
    await atomicWriteFile(target, 'new')

    expect(await readFile(target, 'utf8')).toBe('new')
    const { readdir } = await import('node:fs/promises')
    expect((await readdir(dir)).some(name => name.includes('.tmp'))).toBe(false)
  })
})
