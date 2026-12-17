import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TurnController } from '../pipeline/controller'
import { findCapabilityTool } from './find-capability'

async function skill(dir: string, name: string, description: string): Promise<void> {
  await mkdir(join(dir, name), { recursive: true })
  await writeFile(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`, 'utf8')
}

async function fixture(): Promise<{ cwd: string, skills: string, bridge: TurnController }> {
  const cwd = await mkdtemp(join(tmpdir(), 'sigma-find-cap-'))
  const skills = join(cwd, 'skills')
  await skill(skills, 'resume-career-development', '基于真实经历优化简历')
  const bridge = new TurnController({ sessionId: 'test', cwd })
  bridge.begin('帮我优化简历')
  bridge.write([
    {
      title: '优化简历',
      doneWhen: ['简历里有量化结果'],
    },
  ])
  return { cwd, skills, bridge }
}

describe('findCapabilityTool', () => {
  it('命中可复用 skill 时自动把证据写进当前步骤', async () => {
    const { cwd, skills, bridge } = await fixture()
    const result = await findCapabilityTool.execute(
      { need: '优化简历' },
      {
        cwd,
        env: {},
        plan: bridge,
        capabilities: {
          toolNames: [],
          skillDirs: [
            skills,
          ],
        },
      },
    )
    const parsed = JSON.parse(result.output) as {
      hits: Array<{ kind: string, name: string }>
      recordedOn?: string
    }
    expect(parsed.hits[0]?.name).toBe('resume-career-development')
    const step = bridge.read()?.steps[0]
    expect(parsed.recordedOn).toBe(step?.id)
    expect(step?.reused).toBe('skill:resume-career-development')
    expect(step?.evidence?.[0]).toContain('find_capability:resume-career-development')
  })

  it('没有命中时保持步骤干净,不写假证据', async () => {
    const { cwd, skills, bridge } = await fixture()
    const result = await findCapabilityTool.execute(
      { need: '光谱仪校准' },
      {
        cwd,
        env: {},
        plan: bridge,
        capabilities: {
          toolNames: [],
          skillDirs: [
            skills,
          ],
        },
      },
    )
    const parsed = JSON.parse(result.output) as { hits: unknown[], recordedOn?: string }
    expect(parsed.hits).toEqual([])
    expect(parsed.recordedOn).toBeUndefined()
    expect(bridge.read()?.steps[0]?.reused).toBeUndefined()
  })
})
