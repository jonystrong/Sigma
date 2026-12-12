import type { ToolResult } from '../tools/types'
// @env node
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { FunctionHookRunner, ShellHookRunner } from './runner'

const hasBash = spawnSync('bash', ['-c', 'true'], { windowsHide: true }).status === 0

const sampleResult: ToolResult = { output: '原始输出', isError: false }

describe('functionHookRunner', () => {
  it('runs matching pre hooks and stops at first deny', async () => {
    const calls: string[] = []
    const runner = new FunctionHookRunner([
      {
        match: tool => tool === 'bash',
        run: async () => {
          calls.push('first')
          return { action: 'deny', reason: '拦截' }
        },
      },
      {
        run: async () => {
          calls.push('second')
          return { action: 'allow' }
        },
      },
    ])

    const decision = await runner.runPre('bash', {})
    expect(decision).toEqual({ action: 'deny', reason: '拦截' })
    expect(calls).toEqual(['first'])
  })

  it('post hooks can mark errors', async () => {
    const runner = new FunctionHookRunner([], [
      {
        run: async () => ({ action: 'markError', reason: '策略违规' }),
      },
    ])
    expect(await runner.runPost('echo', {}, sampleResult)).toEqual({ action: 'markError', reason: '策略违规' })
  })
})

describe('shellHookRunner', () => {
  it.runIf(hasBash)('exit 0 allows the call', async () => {
    const runner = new ShellHookRunner([
      { event: 'pre', command: 'exit 0' },
    ])
    expect(await runner.runPre('bash', { cmd: 'ls' })).toEqual({ action: 'allow' })
  })

  it.runIf(hasBash)('exit 2 denies and carries stderr as the reason', async () => {
    const runner = new ShellHookRunner([
      { event: 'pre', command: 'echo 禁止运行 >&2; exit 2' },
    ])
    const decision = await runner.runPre('bash', { cmd: 'rm' })
    expect(decision).toEqual({ action: 'deny', reason: '禁止运行' })
  })

  it.runIf(hasBash)('receives the JSON payload on stdin', async () => {
    const checkPayload = 'node -e "let d=\'\';process.stdin.on(\'data\',c=>d+=c);process.stdin.on(\'end\',()=>{try{const p=JSON.parse(d);process.exit(p.input&&p.input.cmd?0:2)}catch{process.exit(2)}})"'
    const runner = new ShellHookRunner([
      {
        event: 'pre',
        command: checkPayload,
        tools: ['bash'],
      },
    ])
    // payload 缺 cmd → 退出 2;带上 cmd → 放行
    expect((await runner.runPre('bash', {})).action).toBe('deny')
    expect((await runner.runPre('bash', { cmd: 'ls' })).action).toBe('allow')
  })

  it.runIf(hasBash)('other exit codes are warnings (allow)', async () => {
    const runner = new ShellHookRunner([
      { event: 'pre', command: 'exit 1' },
    ])
    expect(await runner.runPre('bash', {})).toEqual({ action: 'allow' })
  })

  it.runIf(hasBash)('post exit 2 marks the result as an error', async () => {
    const runner = new ShellHookRunner([
      { event: 'post', command: 'echo 结果异常 >&2; exit 2' },
    ])
    const decision = await runner.runPost('echo', {}, sampleResult)
    expect(decision).toEqual({ action: 'markError', reason: '结果异常' })
  })
})
