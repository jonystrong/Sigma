import type { PermissionMode } from '../permissions/types'
import { describe, expect, it } from 'vitest'
import { createGate, digestInput, isGrantActive, judgeGate } from './gate'

const REQUIRED: Record<string, PermissionMode> = {
  read_file: 'readonly',
  write_file: 'workspaceWrite',
  bash: 'dangerFullAccess',
}

function requiredFor(tool: string): PermissionMode {
  return REQUIRED[tool] ?? 'dangerFullAccess'
}

function state(mode: PermissionMode, extra: Partial<Parameters<typeof judgeGate>[0]> = {}) {
  return {
    mode,
    requiredFor,
    cwd: '/work',
    ...extra,
  }
}

describe('judgeGate', () => {
  it('readonly 下拒绝写操作', () => {
    const verdict = judgeGate(state('readonly'), {
      tool: 'write_file',
      input: { path: 'a' },
      sensitivity: 'sensitive',
    })
    expect(verdict).toEqual({
      action: 'deny',
      reason: expect.stringContaining('permission denied'),
    })
  })

  it('workspaceWrite 下放行写操作', () => {
    expect(judgeGate(state('workspaceWrite'), { tool: 'write_file', input: {}, sensitivity: 'sensitive' }))
      .toEqual({ action: 'run' })
  })

  it('workspaceWrite 下危险工具改为询问', () => {
    const verdict = judgeGate(state('workspaceWrite'), {
      tool: 'bash',
      input: { command: 'ls' },
      sensitivity: 'sensitive',
    })
    expect(verdict.action).toBe('ask')
    if (verdict.action !== 'ask')
      throw new Error('unreachable')
    expect(verdict.request).toMatchObject({ tool: 'bash', required: 'dangerFullAccess', active: 'workspaceWrite' })
  })

  it('dangerFullAccess 下直接放行', () => {
    expect(judgeGate(state('dangerFullAccess'), { tool: 'bash', input: {}, sensitivity: 'sensitive' }))
      .toEqual({ action: 'run' })
  })

  it('allow 无有效授权时退化为逐步询问', () => {
    const verdict = judgeGate(state('allow'), { tool: 'read_file', input: {}, sensitivity: 'reversible' })
    expect(verdict.action).toBe('ask')
  })

  it('allow + 有效授权才放行', () => {
    const grant = { scope: 'session' as const, grantedBy: 'ui-confirm' as const, reason: 'ui' }
    expect(judgeGate(state('allow', { grant }), { tool: 'bash', input: {}, sensitivity: 'sensitive' }))
      .toEqual({ action: 'run' })
  })

  it('作用域不匹配的授权不放行', () => {
    const grant = {
      scope: 'tool' as const,
      tools: ['read_file'],
      grantedBy: 'ui-confirm' as const,
      reason: 'ui',
    }
    expect(judgeGate(state('allow', { grant }), { tool: 'bash', input: {}, sensitivity: 'sensitive' }).action)
      .toBe('ask')
  })

  it('不可逆动作无授权时移交用户,并给出完整命令', () => {
    const verdict = judgeGate(state('dangerFullAccess'), {
      tool: 'bash',
      input: { command: 'rm -rf /' },
      sensitivity: 'irreversible',
    })
    expect(verdict.action).toBe('handoff')
    if (verdict.action !== 'handoff')
      throw new Error('unreachable')
    expect(verdict.handoff.command).toBe('rm -rf /')
    expect(verdict.handoff.cwd).toBe('/work')
    expect(verdict.handoff.risk).toBe('irreversible')
  })

  it('不可逆动作即使有授权也只给一次确认', () => {
    const grant = { scope: 'session' as const, grantedBy: 'ui-confirm' as const, reason: 'ui' }
    const verdict = judgeGate(state('allow', { grant }), {
      tool: 'bash',
      input: { command: 'git push --force' },
      sensitivity: 'irreversible',
    })
    expect(verdict.action).toBe('ask')
  })

  it('本回合已拒绝的同一操作不再询问', () => {
    const digest = digestInput({ command: 'rm -rf build' })
    const verdict = judgeGate(state('dangerFullAccess', {
      denied: new Set([`bash:${digest}`]),
    }), {
      tool: 'bash',
      input: { command: 'rm -rf build' },
      sensitivity: 'sensitive',
      digest,
    })
    expect(verdict).toEqual({
      action: 'deny',
      reason: expect.stringContaining('已拒绝'),
    })
  })

  it('交互型选择工具在 readonly / prompt 下都不再问权限', () => {
    for (const mode of ['readonly', 'prompt', 'allow'] as PermissionMode[]) {
      expect(judgeGate(state(mode), {
        tool: 'ask_user',
        input: { question: '选一个' },
        sensitivity: 'reversible',
        interactive: 'choice',
      })).toEqual({ action: 'run' })
    }
  })
})

describe('isGrantActive', () => {
  it('拒绝非 ui-confirm 来源', () => {
    expect(isGrantActive({ scope: 'session', grantedBy: 'slash' as never, reason: 'x' }, 'bash')).toBe(false)
  })

  it('过期即失效', () => {
    const grant = {
      scope: 'session' as const,
      grantedBy: 'ui-confirm' as const,
      reason: 'x',
      expiresAt: '2026-01-01T00:00:00.000Z',
    }
    expect(isGrantActive(grant, 'bash', Date.parse('2026-02-01T00:00:00.000Z'))).toBe(false)
    expect(isGrantActive(grant, 'bash', Date.parse('2025-12-31T00:00:00.000Z'))).toBe(true)
  })
})

describe('createGate', () => {
  it('beginTurn 清空拒绝记忆', () => {
    let mode: PermissionMode = 'dangerFullAccess'
    const gate = createGate({
      getMode: () => mode,
      requiredFor,
      getGrant: () => null,
      getCwd: () => '/work',
    })
    gate.beginTurn?.()
    expect(gate.judge({
      tool: 'write_file',
      input: {},
      sensitivity: 'sensitive',
      digest: 'd',
    }).action).toBe('run')
    mode = 'readonly'
    expect(gate.judge({
      tool: 'write_file',
      input: {},
      sensitivity: 'sensitive',
      digest: 'd',
    }).action).toBe('deny')
    gate.beginTurn?.()
    mode = 'dangerFullAccess'
    expect(gate.judge({
      tool: 'write_file',
      input: {},
      sensitivity: 'sensitive',
      digest: 'd',
    }).action).toBe('run')
  })
})
