import type { AgentEvent } from '../core/types'
import { describe, expect, it } from 'vitest'
import { createEventBridge, UiStore } from './ui-store'

describe('uiStore', () => {
  it('pushes history entries and exposes state to subscribers', () => {
    const store = new UiStore()
    const seen: number[] = []
    store.subscribe((state) => {
      seen.push(state.history.length)
    })

    store.print('第一行')
    store.push({ kind: 'user', text: '你好' })

    expect(store.getState().history.map(e => e.kind)).toEqual(['info', 'user'])
    expect(seen).toEqual([1, 2])
  })

  it('accumulates streaming and flushes segments into history', () => {
    const store = new UiStore()
    store.appendThinking('想一想')
    store.appendStreaming('你好')
    store.appendStreaming('世界')
    store.flushSegments()

    const kinds = store.getState().history.map(e => e.kind)
    expect(kinds).toEqual(['thinking', 'assistant'])
    expect(store.getState().streaming).toBe('')
    expect(store.getState().thinking).toBe('')
  })

  it('ask resolves through submitAnswer', () => {
    const store = new UiStore()
    store.ask('序号?').then((answer) => {
      expect(answer).toBe('2')
    })
    expect(store.getState().question?.question).toBe('序号?')
    store.submitAnswer('2')
    expect(store.getState().question).toBeNull()
  })

  it('confirm resolves permission decisions and supports cancel', async () => {
    const store = new UiStore()
    const pending = store.confirm({
      tool: 'bash',
      inputSummary: 'ls',
      required: 'dangerFullAccess',
      active: 'workspaceWrite',
    })

    store.cancelPendingPermission()
    await expect(pending).resolves.toEqual({ decision: 'deny', reason: '用户中断' })
    expect(store.getState().permission).toBeNull()

    const second = store.confirm({
      tool: 'bash',
      inputSummary: 'ls',
      required: 'dangerFullAccess',
      active: 'workspaceWrite',
    })
    const current = store.getState().permission
    current?.resolve({ decision: 'allow' })
    await expect(second).resolves.toEqual({ decision: 'allow' })
  })

  it('confirmChoice resolves option, other and cancel decisions', async () => {
    const store = new UiStore()
    const request = {
      question: '选一个',
      options: [
        { id: 'a', label: 'A', recommended: true },
        { id: 'b', label: 'B' },
      ],
    }

    const first = store.confirmChoice(request)
    expect(store.getState().choice?.request).toEqual(request)
    const firstPending = store.getState().choice
    store.setChoice(null)
    firstPending?.resolve({ kind: 'option', optionId: 'a' })
    await expect(first).resolves.toEqual({ kind: 'option', optionId: 'a' })
    expect(store.getState().choice).toBeNull()

    const second = store.confirmChoice(request)
    const secondPending = store.getState().choice
    store.setChoice(null)
    secondPending?.resolve({ kind: 'other', text: '我自己来' })
    await expect(second).resolves.toEqual({ kind: 'other', text: '我自己来' })

    const third = store.confirmChoice(request)
    store.cancelPendingChoice()
    await expect(third).resolves.toEqual({ kind: 'cancel' })
  })
})

describe('eventBridge', () => {
  it('streams text and thinking deltas', () => {
    const store = new UiStore()
    const bridge = createEventBridge(store)
    const events: AgentEvent[] = [
      { type: 'thinking_delta', text: '推理' },
      { type: 'text_delta', text: '答案' },
    ]
    for (const event of events)
      bridge(event)

    expect(store.getState().thinking).toBe('推理')
    expect(store.getState().streaming).toBe('答案')
  })

  it('flushes segments and logs tools around tool calls', () => {
    const store = new UiStore()
    const bridge = createEventBridge(store)
    bridge({ type: 'text_delta', text: '我先查一下' })
    bridge({
      type: 'tool_use',
      id: 't1',
      name: 'read_file',
      input: { path: 'a.txt' },
    })
    bridge({
      type: 'tool_result',
      toolUseId: 't1',
      name: 'read_file',
      isError: false,
      durationMs: 1500,
      preview: '文件内容',
    })

    const kinds = store.getState().history.map(e => e.kind)
    expect(kinds).toEqual(['assistant', 'tool', 'toolResult'])
    expect(store.getState().spinnerLabel).toBe('思考中')
  })
})
