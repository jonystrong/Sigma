import type { SessionSummary } from '../session/store'
import { describe, expect, it } from 'vitest'
import { COMMANDS, findCommand, formatCommandHelp, formatResumeRow, parseCommand } from './index'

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
})
