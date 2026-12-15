// @env node
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildSystemPrompt, collectInstructionFiles } from './build'

describe('collectInstructionFiles', () => {
  it('collects instruction files root-first along the ancestor chain', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sigma-prompt-'))
    const nested = join(root, 'deep', 'deeper')
    await mkdir(nested, { recursive: true })
    await writeFile(join(root, 'AGENTS.md'), 'root 级指令', 'utf8')
    await writeFile(join(nested, 'AGENTS.md'), 'nested 级指令', 'utf8')

    const result = await collectInstructionFiles(nested)
    const rootIndex = result.indexOf('root 级指令')
    const nestedIndex = result.indexOf('nested 级指令')

    expect(rootIndex).toBeGreaterThanOrEqual(0)
    expect(nestedIndex).toBeGreaterThanOrEqual(0)
    expect(rootIndex).toBeLessThan(nestedIndex)
    expect(result).toContain('项目指令文件')
  })

  it('dedupes identical content by hash and skips missing files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sigma-prompt-'))
    const nested = join(root, 'sub')
    await mkdir(nested, { recursive: true })
    await writeFile(join(root, 'CLAUDE.md'), '相同内容', 'utf8')
    await writeFile(join(nested, 'AGENTS.md'), '相同内容', 'utf8')

    const result = await collectInstructionFiles(nested)
    expect((result.match(/相同内容/g) ?? []).length).toBe(1)
  })

  it('truncates oversized files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sigma-prompt-'))
    await writeFile(join(root, 'AGENTS.md'), `x${'很长的指令'.repeat(1000)}`, 'utf8')

    const result = await collectInstructionFiles(root)
    expect(result).toContain('[已截断]')
    expect(result.length).toBeLessThan(13000)
  })
})

describe('buildSystemPrompt', () => {
  it('contains static rules, boundary and dynamic sections', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'sigma-prompt-'))
    const prompt = await buildSystemPrompt({
      cwd,
      toolNames: ['read_file', 'bash'],
    })

    expect(prompt).toContain('__DYNAMIC_BOUNDARY__')
    expect(prompt).toContain('Sigma')
    expect(prompt).toContain(`当前目录:${cwd}`)
    expect(prompt).toContain('已加载工具:read_file, bash')
    expect(prompt).toContain('git:')
    expect(prompt).toContain('ask_user')
    expect(prompt).toContain('recommended:true')
    expect(prompt).toContain('「其他」自由输入')
  })
})
