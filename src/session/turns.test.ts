import type { AgentMessage } from '../core/types'
import { describe, expect, it } from 'vitest'
import { computeTurns, findTurn } from './turns'

function userText(text: string): AgentMessage {
  return {
    role: 'user',
    content: [
      { type: 'text', text },
    ],
  }
}

function assistantText(text: string): AgentMessage {
  return {
    role: 'assistant',
    content: [
      { type: 'text', text },
    ],
  }
}

function toolResultUser(): AgentMessage {
  return {
    role: 'user',
    content: [
      {
        type: 'tool_result',
        toolUseId: 't1',
        output: 'ok',
        isError: false,
      },
    ],
  }
}

function assistantToolUse(): AgentMessage {
  return {
    role: 'assistant',
    content: [
      {
        type: 'tool_use',
        id: 't1',
        name: 'bash',
        input: {},
      },
    ],
  }
}

describe('computeTurns', () => {
  it('按用户文本消息切轮,覆盖全部消息', () => {
    const messages = [
      userText('第一问'),
      assistantText('第一答'),
      userText('第二问'),
      assistantText('第二答'),
    ]
    expect(computeTurns(messages)).toEqual([
      {
        index: 1,
        startIndex: 0,
        endIndex: 1,
        userText: '第一问',
      },
      {
        index: 2,
        startIndex: 2,
        endIndex: 3,
        userText: '第二问',
      },
    ])
  })

  it('tool_result 消息不算新轮,归属当前轮', () => {
    const messages = [
      userText('跑个工具'),
      assistantToolUse(),
      toolResultUser(),
      assistantText('工具跑完了'),
    ]
    const turns = computeTurns(messages)
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({
      index: 1,
      startIndex: 0,
      endIndex: 3,
      userText: '跑个工具',
    })
  })

  it('中断留下的无回复用户消息也是完整一轮(可被撤回)', () => {
    const messages = [
      userText('第一问'),
      assistantText('第一答'),
      userText('没回答的第二问'),
    ]
    expect(computeTurns(messages)).toEqual([
      {
        index: 1,
        startIndex: 0,
        endIndex: 1,
        userText: '第一问',
      },
      {
        index: 2,
        startIndex: 2,
        endIndex: 2,
        userText: '没回答的第二问',
      },
    ])
  })

  it('多行用户输入合并为 userText', () => {
    const messages = [
      userText('第一行'),
      assistantText('答'),
    ]
    const turns = computeTurns([
      {
        role: 'user',
        content: [
          { type: 'text', text: '第一行' },
          { type: 'text', text: '第二行' },
        ],
      },
      ...messages.slice(1),
    ])
    expect(turns[0]?.userText).toBe('第一行\n第二行')
  })

  it('空会话没有轮次', () => {
    expect(computeTurns([])).toEqual([])
  })
})

describe('findTurn', () => {
  it('按序号找到轮次,越界抛错', () => {
    const turns = computeTurns([
      userText('a'),
      assistantText('b'),
    ])
    expect(findTurn(turns, 1).startIndex).toBe(0)
    expect(() => findTurn(turns, 2)).toThrow('找不到第 2 轮对话')
  })
})
