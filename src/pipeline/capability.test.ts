import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CAPABILITY_THRESHOLD, describeCapabilities, matchCapabilities, probeCapabilities } from './capability'

async function skill(dir: string, name: string, description: string): Promise<void> {
  await mkdir(join(dir, name), { recursive: true })
  await writeFile(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`, 'utf8')
}

describe('probeCapabilities', () => {
  it('扫出本地 skill 的名字与描述,同名只留一个', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sigma-cap-'))
    const a = join(root, 'a')
    const b = join(root, 'b')
    await skill(a, 'resume-career-development', '基于真实经历优化简历')
    await skill(b, 'resume-career-development', '重复的同名 skill')
    await skill(a, 'pdf', 'PDF 读取创建转换')
    const report = await probeCapabilities({
      cwd: root,
      toolNames: [
        'read_file',
        'write_file',
      ],
      skillDirs: [
        a,
        b,
      ],
    })
    expect(report.skills.map(item => item.name).sort()).toEqual([
      'pdf',
      'resume-career-development',
    ])
    expect(report.skills.find(item => item.name === 'resume-career-development')?.description).toBe('基于真实经历优化简历')
    expect(report.tools).toEqual([
      'read_file',
      'write_file',
    ])
  })

  it('目录不存在时返回空表而不是抛错', async () => {
    const report = await probeCapabilities({
      cwd: await mkdtemp(join(tmpdir(), 'sigma-cap-')),
      toolNames: [],
      skillDirs: [
        join(tmpdir(), 'sigma-not-exist-dir'),
      ],
    })
    expect(report.skills).toEqual([])
  })
})

describe('matchCapabilities', () => {
  const report = {
    tools: [
      'read_file',
      'web_search',
    ],
    skills: [
      { name: 'resume-career-development', description: '简历优化 职业发展', path: '/x/SKILL.md' },
      { name: 'pdf', description: 'PDF 读取与创建', path: '/y/SKILL.md' },
    ],
    mcps: [
      'playwright',
    ],
  }

  it('按需求命中 skill,并给出分数', () => {
    const hits = matchCapabilities(report, '优化简历')
    expect(hits[0]?.kind).toBe('skill')
    expect(hits[0]?.name).toBe('resume-career-development')
    expect(hits[0]?.score).toBeGreaterThanOrEqual(CAPABILITY_THRESHOLD)
  })

  it('命中已注册工具时不建议自建', () => {
    const hits = matchCapabilities(report, 'web search')
    expect(hits.some(hit => hit.kind === 'tool' && hit.name === 'web_search')).toBe(true)
  })

  it('没有可复用项时返回空数组,并如实说没有', () => {
    const hits = matchCapabilities(report, '光谱仪校准')
    expect(hits).toEqual([])
    expect(describeCapabilities(hits)).toContain('没有可复用')
  })
})
