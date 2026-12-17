import type { PlanStep, TaskBrief } from './types'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSyntaxChecker, describeVerdict, verifyStep, verifyTurn } from './verify'

function step(patch: Partial<PlanStep> = {}): PlanStep {
  return {
    id: 's1',
    title: '改 engine.ts',
    intent: '把门接进去',
    doneWhen: [
      'typecheck 通过',
    ],
    inputs: [],
    risk: 'reversible',
    status: 'running',
    evidence: [],
    ...patch,
  }
}

function brief(patch: Partial<TaskBrief> = {}): TaskBrief {
  return {
    goal: '给引擎加门',
    constraints: [],
    inputs: [],
    acceptance: [
      '敏感操作必须经过门',
    ],
    ambiguities: [],
    ...patch,
  }
}

describe('createSyntaxChecker', () => {
  it('json 解析失败算语法错误,成功算通过', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-syntax-'))
    const good = join(dir, 'good.json')
    const bad = join(dir, 'bad.json')
    await writeFile(good, '{"a":1}', 'utf8')
    await writeFile(bad, '{"a":', 'utf8')
    const findings = await createSyntaxChecker(() => dir).check(['good.json', bad])
    expect(findings.find(item => item.path === good)?.status).toBe('ok')
    expect(findings.find(item => item.path === bad)?.status).toBe('error')
  })

  it('没有内置检查器的后缀如实报 unavailable,不假装通过', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sigma-syntax-'))
    const file = join(dir, 'a.ts')
    await writeFile(file, 'const a: number = 1', 'utf8')
    const findings = await createSyntaxChecker(() => dir).check([file])
    expect(findings[0]?.status).toBe('unavailable')
  })
})

describe('verifyStep', () => {
  it('语法错误直接判失败,doneWhen 满足也没用', () => {
    const result = verifyStep({
      step: step(),
      claims: [
        { condition: 'typecheck 通过', satisfied: true, evidence: 'pnpm typecheck 退出码 0' },
      ],
      syntax: [
        { path: '/repo/a.ts', status: 'error', detail: 'Unexpected token' },
      ],
    })
    expect(result.ok).toBe(false)
    expect(result.notes.some(note => note.includes('语法错误'))).toBe(true)
    expect(result.escalated).toBe(false)
  })

  it('doneWhen 没有核验结论就不算过', () => {
    const result = verifyStep({
      step: step(),
      claims: [],
    })
    expect(result.ok).toBe(false)
    expect(result.notes[0]).toContain('没有核验结论')
  })

  it('声称满足但缺证据要点名,但不改判', () => {
    const result = verifyStep({
      step: step(),
      claims: [
        { condition: 'typecheck 通过', satisfied: true },
      ],
    })
    expect(result.ok).toBe(true)
    expect(result.notes.some(note => note.includes('没给证据'))).toBe(true)
  })

  it('第三次还不过就升级给用户', () => {
    const final = verifyStep({
      step: step(),
      claims: [],
      attempts: 2,
    })
    expect(final.escalated).toBe(true)
    expect(final.attempts).toBe(3)
  })
})

describe('verifyTurn', () => {
  it('逐条对诉求:做到进 done,没做的进 missing', () => {
    const verdict = verifyTurn({
      brief: brief({
        acceptance: [
          '敏感操作必须经过门',
          '审计要落盘',
        ],
      }),
      steps: [
        step({
          status: 'done',
          evidence: ['gate.ts:88'],
        }),
      ],
      claims: [
        { acceptance: '敏感操作必须经过门', status: 'done', evidence: 'gate.test.ts 全绿' },
      ],
    })
    expect(verdict.done).toEqual([
      '敏感操作必须经过门',
    ])
    expect(verdict.unverified).toEqual([
      '审计要落盘',
    ])
    expect(verdict.escalated).toBe(true)
  })

  it('偏差单独归类,不和缺失混在一起', () => {
    const verdict = verifyTurn({
      brief: brief(),
      steps: [],
      claims: [
        { acceptance: '敏感操作必须经过门', status: 'deviation' },
      ],
    })
    expect(verdict.deviations).toEqual([
      '敏感操作必须经过门',
    ])
    expect(verdict.missing).toEqual([])
  })

  it('未完成步骤与缺证据的步骤都要报出来', () => {
    const verdict = verifyTurn({
      brief: brief(),
      steps: [
        step({ id: 's1', title: '改门', status: 'failed' }),
        step({
          id: 's2',
          title: '写审计',
          status: 'done',
          evidence: [],
        }),
      ],
      claims: [
        { acceptance: '敏感操作必须经过门', status: 'done' },
      ],
    })
    expect(verdict.unverified).toContain('步骤未完成:改门')
    expect(verdict.unverified).toContain('步骤完成但没有证据:写审计')
  })

  it('全部做到时 escalated 为 false', () => {
    const verdict = verifyTurn({
      brief: brief(),
      steps: [
        step({
          status: 'done',
          evidence: ['gate.test.ts'],
        }),
      ],
      claims: [
        { acceptance: '敏感操作必须经过门', status: 'done', evidence: 'gate.test.ts' },
      ],
    })
    expect(verdict.escalated).toBe(false)
    expect(describeVerdict(verdict)).toContain('已逐条比对')
  })
})
