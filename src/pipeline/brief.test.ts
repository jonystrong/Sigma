import { describe, expect, it } from 'vitest'
import { ingestBrief } from './brief'

describe('ingestBrief', () => {
  it('目标取第一条有效行,约束与验收分开收', () => {
    const brief = ingestBrief([
      '# 给引擎加断点续跑',
      '- 要求:中断后能从中断点继续',
      '- 不要动 permissions 目录',
      '完成标准:pnpm ci 全绿',
    ].join('\n'))

    expect(brief.goal).toContain('给引擎加断点续跑')
    expect(brief.acceptance.some(item => item.includes('中断后能从中断点继续'))).toBe(true)
    expect(brief.acceptance.some(item => item.includes('完成标准'))).toBe(true)
    expect(brief.constraints.some(item => item.includes('不要动'))).toBe(true)
    // 约束不该被当成验收条件重复收一遍
    expect(brief.acceptance.some(item => item.includes('不要动'))).toBe(false)
  })

  it('没有可识别的验收条件时退化为目标本身', () => {
    const brief = ingestBrief('把这个函数改成异步')

    expect(brief.acceptance).toEqual([
      '把这个函数改成异步',
    ])
    expect(brief.ambiguities).toEqual([])
  })

  it('诉求过短时登记阻塞性歧义', () => {
    const brief = ingestBrief('改')

    expect(brief.ambiguities.length).toBeGreaterThan(0)
  })

  it('附件与 URL 都算显式输入', () => {
    const brief = ingestBrief('看下这三个文件哪里报错,参考 https://example.com/doc', {
      attachments: [
        '/tmp/a.ts',
      ],
    })

    expect(brief.inputs[0]).toEqual({ kind: 'attachment', value: '/tmp/a.ts' })
    expect(brief.inputs.some(input => input.kind === 'url')).toBe(true)
  })
})
