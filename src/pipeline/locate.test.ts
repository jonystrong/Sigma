// @env node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LevelThresholds, locateTarget, similarity } from './locate'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sigma-locate-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('similarity', () => {
  it('同名词得分高于不相关词', () => {
    expect(similarity('engine.ts', 'engine.ts')).toBe(1)
    expect(similarity('engine.ts', 'loop.ts')).toBeLessThan(0.5)
  })
})

describe('locateTarget', () => {
  it('第 1 级:用户给的路径存在就直接返回', async () => {
    const file = join(root, 'a.ts')
    await writeFile(file, 'export {}')

    const result = await locateTarget('a.ts', { cwd: root })

    expect(result.found).toBe(true)
    expect(result.level).toBe(1)
    expect(result.path).toBe(file)
  })

  it('第 2 级:最外层目录名相似时递归进去找', async () => {
    await mkdir(join(root, 'memory'), { recursive: true })
    await writeFile(join(root, 'memory', 'memory-store.ts'), 'export {}')

    const result = await locateTarget('memory store', { cwd: root })

    expect(result.found).toBe(true)
    expect(result.level).toBe(2)
    expect(result.path?.endsWith(join('memory', 'memory-store.ts'))).toBe(true)
    expect(result.candidates.length).toBeGreaterThan(0)
  })

  it('第 3 级:深层目录靠全树扫描命中', async () => {
    await mkdir(join(root, 'a', 'b', 'c'), { recursive: true })
    await writeFile(join(root, 'a', 'b', 'c', 'gate.ts'), 'export {}')

    const result = await locateTarget('gate.ts', { cwd: root })

    expect(result.found).toBe(true)
    expect(result.level).toBeLessThanOrEqual(3)
    expect(result.path?.endsWith('gate.ts')).toBe(true)
  })

  it('第 3 级也收历史记忆里的路径', async () => {
    const file = join(root, 'remote-copy.md')
    await writeFile(file, '# 记录')

    const result = await locateTarget('完全对不上的名字', {
      cwd: root,
      memoryHits: [
        file,
      ],
    })

    expect(result.found).toBe(true)
    expect(result.path).toBe(file)
  })

  it('第 4 级:全都没命中时返回候选与未命中原因,不瞎猜路径', async () => {
    await writeFile(join(root, 'other.ts'), 'export {}')

    const result = await locateTarget('missing/thing.ts', { cwd: root })

    expect(result.found).toBe(false)
    expect(result.level).toBe(4)
    expect(result.path).toBeUndefined()
    expect(result.candidates[0]?.why).toContain('不存在')
  })
})

describe('levelThresholds', () => {
  it('阈值固定:第 2 级 0.5、第 3 级 0.6', () => {
    expect(LevelThresholds.level2).toBe(0.5)
    expect(LevelThresholds.level3).toBe(0.6)
  })
})
