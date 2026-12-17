import type { TurnDeps } from '../core/loop'
import type { SessionSummary } from '../session/store'
import type { CommandContext } from './index'
import { describe, expect, it } from 'vitest'
import { UsageTracker } from '../core/usage'
import { MockModelClient } from '../model/mock'
import { createSession } from '../session/types'
import { ToolRegistry } from '../tools/registry'
import { COMMANDS, findCommand, formatCommandHelp, formatResumeRow, parseCommand } from './index'

function stubDeps(): TurnDeps {
  return {
    model: new MockModelClient([]),
    modelId: '初始模型',
    system: 'test',
    maxTokens: 1024,
    tools: new ToolRegistry(),
    permissions: {
      mode: 'workspaceWrite',
      requiredFor: () => 'workspaceWrite',
    },
    usage: new UsageTracker(),
    context: { cwd: '/sandbox', env: {} },
  }
}

function stubContext(overrides: Partial<CommandContext> = {}): CommandContext {
  const session = createSession()
  return {
    session,
    tracker: new UsageTracker(),
    deps: stubDeps(),
    print: () => {},
    exit: () => {},
    clear: () => {},
    resume: async () => {},
    login: async () => {},
    persistModel: async () => {},
    persistModelList: async () => {},
    modelCandidates: ['glm-5.3-flash', 'claude-opus-5-5'],
    requestAutoMode: async () => {},
    continueTurn: async () => {},
    ...overrides,
  }
}

describe('commandTable', () => {
  it('parses slash commands with args', () => {
    expect(parseCommand('/model glm-5.3-flash')).toEqual({
      name: 'model',
      args: ['glm-5.3-flash'],
    })
    expect(parseCommand('/exit')).toEqual({ name: 'exit', args: [] })
    expect(parseCommand('hello')).toBeNull()
    expect(parseCommand('/')).toBeNull()
  })

  it('resolves aliases from the single source table', () => {
    expect(findCommand('quit')).toBe(findCommand('exit'))
    expect(findCommand('nope')).toBeUndefined()
  })

  it('generates help text covering every command', () => {
    const help = formatCommandHelp()
    for (const command of COMMANDS)
      expect(help).toContain(`/${command.name}`)
  })

  it('formats resume rows', () => {
    const summary: SessionSummary = {
      file: 'x.json',
      id: 'abcdefgh1234',
      createdAt: '',
      messageCount: 6,
      preview: '读一下 README',
      modifiedAt: 1,
    }
    const row = formatResumeRow(0, summary)
    expect(row).toContain('abcdefgh')
    expect(row).toContain('6')
    expect(row).toContain('读一下 README')
  })

  it('/model without args shows current and candidates', async () => {
    const ctx = stubContext()
    const model = COMMANDS.find(c => c.name === 'model')
    await model?.run(ctx, [])
    expect(ctx.deps.modelId).toBe('初始模型')
  })

  it('/model switches, persists and auto-joins the list', async () => {
    const persisted: string[] = []
    const lists: string[][] = []
    const ctx = stubContext({
      persistModel: async (id) => {
        persisted.push(id)
      },
      persistModelList: async (models) => {
        lists.push(models)
      },
    })
    const model = COMMANDS.find(c => c.name === 'model')

    await model?.run(ctx, ['glm-4.6'])

    expect(ctx.deps.modelId).toBe('glm-4.6')
    expect(persisted).toEqual(['glm-4.6'])
    expect(lists).toEqual([
      ['glm-5.3-flash', 'claude-opus-5-5', 'glm-4.6'],
    ])
    expect(ctx.modelCandidates).toContain('glm-4.6')
  })

  it('/model add appends a user-defined model to the list', async () => {
    const lists: string[][] = []
    const ctx = stubContext({
      persistModelList: async (models) => {
        lists.push(models)
      },
    })
    const model = COMMANDS.find(c => c.name === 'model')

    await model?.run(ctx, ['add', 'my-gateway/custom-model'])

    expect(lists).toEqual([
      ['glm-5.3-flash', 'claude-opus-5-5', 'my-gateway/custom-model'],
    ])
    expect(ctx.modelCandidates).toContain('my-gateway/custom-model')
    expect(ctx.deps.modelId).toBe('初始模型')
  })

  it('/model add is idempotent and remove drops entries', async () => {
    const ctx = stubContext()
    const model = COMMANDS.find(c => c.name === 'model')

    await model?.run(ctx, ['add', 'glm-5.3-flash'])
    expect(ctx.modelCandidates).toEqual(['glm-5.3-flash', 'claude-opus-5-5'])

    await model?.run(ctx, ['remove', 'claude-opus-5-5'])
    expect(ctx.modelCandidates).toEqual(['glm-5.3-flash'])
    expect(ctx.deps.modelId).toBe('初始模型')
  })

  it('/permissions switches mode with validation', async () => {
    const ctx = stubContext()
    const permissions = COMMANDS.find(c => c.name === 'permissions')

    await permissions?.run(ctx, ['readonly'])
    expect(ctx.deps.permissions.mode).toBe('readonly')

    await permissions?.run(ctx, ['nonsense'])
    expect(ctx.deps.permissions.mode).toBe('readonly')
  })

  it('/continue hands args to the host so it can resume or discard the checkpoint', async () => {
    const seen: Array<string[] | undefined> = []
    const ctx = stubContext({
      continueTurn: async (args) => {
        seen.push(args)
      },
    })
    const cont = findCommand('continue')

    expect(cont).toBe(findCommand('cont'))
    await cont?.run(ctx, [])
    await cont?.run(ctx, ['discard'])
    expect(seen).toEqual([
      [],
      ['discard'],
    ])
  })
})
