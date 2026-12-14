// @env node
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConfig, saveConfig } from './store'

describe('configStore', () => {
  it('saves and loads config with atomic merge', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-cfg-'))
    const path = join(dir, 'config.json')

    await saveConfig({ model: 'glm-5.3-flash' }, path)
    await saveConfig({ permissionMode: 'readonly' }, path)

    const { config } = await loadConfig(path)
    expect(config.model).toBe('glm-5.3-flash')
    expect(config.permissionMode).toBe('readonly')
    expect(await readFile(path, 'utf8')).toContain('model')
  })

  it('creates parent directories and tolerates missing file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-cfg-'))
    const path = join(dir, 'nested', 'config.json')

    const empty = await loadConfig(path)
    expect(empty.config).toEqual({})

    await saveConfig({ model: 'x' }, path)
    expect((await loadConfig(path)).config.model).toBe('x')
  })

  it('treats a corrupt config as empty with a warning', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-cfg-'))
    const path = join(dir, 'config.json')
    await writeFile(path, '{broken', 'utf8')

    const { config, warning } = await loadConfig(path)
    expect(config).toEqual({})
    expect(warning).toContain('损坏')
  })
})
