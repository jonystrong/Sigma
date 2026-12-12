import type { PermissionMode, PermissionPolicy, PermissionPrompter, PermissionRequest } from './types'
import { describe, expect, it } from 'vitest'
import { authorize } from './policy'

const REQUIRED_MODES: PermissionMode[] = ['readonly', 'workspaceWrite', 'dangerFullAccess']

function policyOf(mode: PermissionMode, required: PermissionMode): PermissionPolicy {
  return {
    mode,
    requiredFor: () => required,
  }
}

function recordingPrompter(decision: 'allow' | 'deny'): { calls: PermissionRequest[], prompter: PermissionPrompter } {
  const calls: PermissionRequest[] = []
  return {
    calls,
    prompter: {
      async decide(req) {
        calls.push(req)
        return decision === 'allow'
          ? { decision: 'allow' }
          : { decision: 'deny', reason: 'user refused' }
      },
    },
  }
}

describe('authorize', () => {
  it('allow mode grants everything without prompting', async () => {
    for (const required of REQUIRED_MODES) {
      const { calls, prompter } = recordingPrompter('deny')
      await expect(authorize(policyOf('allow', required), 'anyTool', '', prompter)).resolves.toEqual({ allowed: true })
      expect(calls).toHaveLength(0)
    }
  })

  it('dangerFullAccess mode grants everything without prompting', async () => {
    for (const required of REQUIRED_MODES) {
      const { calls, prompter } = recordingPrompter('deny')
      await expect(authorize(policyOf('dangerFullAccess', required), 'anyTool', '', prompter)).resolves.toEqual({ allowed: true })
      expect(calls).toHaveLength(0)
    }
  })

  it('prompt mode asks the prompter for every requirement level', async () => {
    for (const required of REQUIRED_MODES) {
      const allowed = recordingPrompter('allow')
      await expect(authorize(policyOf('prompt', required), 'toolA', 'x=1', allowed.prompter)).resolves.toEqual({ allowed: true })
      expect(allowed.calls).toEqual([
        {
          tool: 'toolA',
          inputSummary: 'x=1',
          required,
          active: 'prompt',
        },
      ])

      const denied = recordingPrompter('deny')
      await expect(authorize(policyOf('prompt', required), 'toolA', '', denied.prompter)).resolves.toEqual({
        allowed: false,
        prompted: true,
        reason: 'user refused',
      })

      await expect(authorize(policyOf('prompt', required), 'toolA')).resolves.toEqual({
        allowed: false,
        prompted: false,
        reason: expect.stringContaining('no prompter is configured'),
      })
    }
  })

  it('workspaceWrite grants readonly and workspaceWrite tools silently', async () => {
    for (const required of ['readonly', 'workspaceWrite'] as const) {
      const { calls, prompter } = recordingPrompter('deny')
      await expect(authorize(policyOf('workspaceWrite', required), 'toolA', '', prompter)).resolves.toEqual({ allowed: true })
      expect(calls).toHaveLength(0)
    }
  })

  it('workspaceWrite escalates dangerFullAccess requirement to the prompter', async () => {
    const allowed = recordingPrompter('allow')
    await expect(authorize(policyOf('workspaceWrite', 'dangerFullAccess'), 'shell', '{"cmd":"ls"}', allowed.prompter))
      .resolves
      .toEqual({ allowed: true })
    expect(allowed.calls).toEqual([
      {
        tool: 'shell',
        inputSummary: '{"cmd":"ls"}',
        required: 'dangerFullAccess',
        active: 'workspaceWrite',
      },
    ])

    const denied = recordingPrompter('deny')
    await expect(authorize(policyOf('workspaceWrite', 'dangerFullAccess'), 'shell', '', denied.prompter)).resolves.toEqual({
      allowed: false,
      prompted: true,
      reason: 'user refused',
    })

    await expect(authorize(policyOf('workspaceWrite', 'dangerFullAccess'), 'shell')).resolves.toEqual({
      allowed: false,
      prompted: false,
      reason: expect.stringContaining('no prompter is configured'),
    })
  })

  it('readonly mode denies higher requirements directly without prompting', async () => {
    for (const required of ['workspaceWrite', 'dangerFullAccess'] as const) {
      const { calls, prompter } = recordingPrompter('allow')
      const decision = await authorize(policyOf('readonly', required), 'toolA', '', prompter)
      expect(decision).toEqual({
        allowed: false,
        prompted: false,
        reason: expect.stringContaining(`does not allow "${required}"`),
      })
      expect(calls).toHaveLength(0)
    }
  })

  it('readonly mode grants readonly tools', async () => {
    await expect(authorize(policyOf('readonly', 'readonly'), 'toolA')).resolves.toEqual({ allowed: true })
  })
})
