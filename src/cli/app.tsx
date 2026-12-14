import type { ReactNode } from 'react'
import type { PermissionRequest } from '../permissions/types'
import type { BannerInfo, HistoryEntry, UiState, UiStore } from './ui-store'
import { Box, Static, Text, useInput } from 'ink'
import { useEffect, useState, useSyncExternalStore } from 'react'

export type { BannerInfo }

export interface AppCallbacks {
  /** 提交一行输入;返回 true 表示应退出 */
  onSubmit: (text: string) => Promise<boolean>
  /** Ctrl-C:回合中中断,空闲时退出 */
  onAbort: () => void
  onExit: () => void
  /** 状态行内容(会话/消息数/上下文估算/分支) */
  getStatusLine: () => string
}

const SPINNER_FRAMES = [
  '⠋',
  '⠙',
  '⠹',
  '⠸',
  '⠼',
  '⠴',
  '⠦',
  '⠧',
  '⠇',
  '⠏',
]

function credentialLine(label: string): ReactNode {
  const missing = label.startsWith('未配置')
  return (
    <Text color={missing ? 'red' : undefined}>
      {`凭证  ${label}${missing ? '(回合将失败;在 ~/.sigma/credentials.json 写入 authToken/baseURL)' : ''}`}
    </Text>
  )
}

function useUiState(store: UiStore): UiState {
  return useSyncExternalStore(
    onStoreChange => store.subscribe(onStoreChange),
    () => store.getState(),
  )
}

function SpinnerGlyph(): ReactNode {
  const [frame, setFrame] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setFrame(previous => (previous + 1) % SPINNER_FRAMES.length), 80)
    return () => clearInterval(timer)
  }, [])
  return <Text color="cyan">{SPINNER_FRAMES[frame]}</Text>
}

function BannerView({ info }: { info: BannerInfo }): ReactNode {
  const tools = info.deferredCount > 0
    ? `${info.toolCount} 个(${info.deferredCount} 个延迟,tool_search 载入)`
    : `${info.toolCount} 个`
  return (
    <Box borderStyle="round" flexDirection="column" paddingX={1} alignSelf="flex-start">
      <Text bold>{`Sigma · 会话 ${info.sessionId.slice(0, 8)}`}</Text>
      <Text>{`模型  ${info.model}`}</Text>
      <Text>{`权限  ${info.mode}`}</Text>
      <Text>{`目录  ${info.cwd}`}</Text>
      <Text>{`git   ${info.branch}`}</Text>
      {credentialLine(info.credential)}
      <Text>{`工具  ${tools}`}</Text>
      <Text dimColor>命令  /help 查看命令 · /model 切换模型 · /exit 退出</Text>
    </Box>
  )
}

function HistoryRow({ entry }: { entry: HistoryEntry }): ReactNode {
  switch (entry.kind) {
    case 'banner':
      return <BannerView info={entry.info} />
    case 'user':
      return <Text color="cyan">{`❯ ${entry.text}`}</Text>
    case 'assistant':
      return <Text>{entry.text}</Text>
    case 'thinking':
      return <Text dimColor>{`… ${entry.text}`}</Text>
    case 'tool':
      return (
        <Text>
          <Text color="cyan">{`· ${entry.name}`}</Text>
          <Text>{` ${entry.inputPreview}`}</Text>
        </Text>
      )
    case 'toolResult':
      return entry.ok
        ? (
            <Text dimColor>
              {`  ✓ ${entry.name} · ${entry.duration}${entry.preview
                ? ` · ${entry.preview}`
                : ''}`}
            </Text>
          )
        : (
            <Text color="red">
              {`  ✗ ${entry.name} · ${entry.duration}${entry.preview
                ? ` · ${entry.preview}`
                : ''}`}
            </Text>
          )
    case 'info':
      return <Text>{entry.text}</Text>
    case 'error':
      return <Text color="red">{`[错误] ${entry.text}`}</Text>
    case 'summary':
      return <Text dimColor>{`── ${entry.text} ──`}</Text>
  }
}

function PermissionBox({ request }: { request: PermissionRequest }): ReactNode {
  return (
    <Box borderStyle="round" flexDirection="column" paddingX={1} borderColor="yellow" alignSelf="flex-start">
      <Text color="yellow">{`[权限] ${request.tool} 需要 ${request.required}(当前模式 ${request.active})`}</Text>
      <Text>{`  输入: ${request.inputSummary}`}</Text>
      <Text>允许执行? [y/N]</Text>
    </Box>
  )
}

/** 权限确认按键:y / n / Esc;返回是否处于权限确认态 */
function resolvePermissionKeys(store: UiStore, chunk: string, key: { escape?: boolean }): boolean {
  const current = store.getState()
  if (!current.permission)
    return false
  const pending = current.permission
  const lower = chunk.toLowerCase()
  if (lower === 'y') {
    store.setPermission(null)
    pending.resolve({ decision: 'allow' })
  }
  else if (lower === 'n' || key.escape) {
    store.setPermission(null)
    pending.resolve({ decision: 'deny', reason: '用户拒绝' })
  }
  return true
}

function editLine(input: string, append: (next: string) => void, chunk: string, key: { backspace?: boolean, delete?: boolean, ctrl?: boolean, meta?: boolean }): void {
  if (key.backspace || key.delete) {
    append(input.slice(0, -1))
  }
  else if (!key.ctrl && !key.meta && chunk) {
    append(input + chunk)
  }
}

export function SigmaApp(props: {
  store: UiStore
  callbacks: AppCallbacks
}): ReactNode {
  const { store, callbacks } = props
  const state = useUiState(store)
  const [input, setInput] = useState('')
  const busy = state.busy || state.spinnerLabel !== null

  useInput((chunk, key) => {
    const current = store.getState()

    if (resolvePermissionKeys(store, chunk, key))
      return

    if (key.ctrl && chunk === 'c') {
      if (busy)
        callbacks.onAbort()
      else
        callbacks.onExit()
      return
    }

    if (current.question) {
      if (key.return) {
        const answer = input
        setInput('')
        store.submitAnswer(answer)
      }
      else {
        editLine(input, setInput, chunk, key)
      }
      return
    }

    if (busy)
      return

    if (key.return) {
      const text = input
      setInput('')
      void callbacks.onSubmit(text).then((shouldExit) => {
        if (shouldExit)
          callbacks.onExit()
      })
    }
    else {
      editLine(input, setInput, chunk, key)
    }
  })

  return (
    <Box flexDirection="column">
      <Static items={state.history}>
        {(entry, index) => <HistoryRow key={index} entry={entry} />}
      </Static>

      {state.thinking && <Text dimColor>{`… ${state.thinking}`}</Text>}
      {state.streaming && <Text>{state.streaming}</Text>}
      {state.spinnerLabel && (
        <Box>
          <SpinnerGlyph />
          <Text>{` ${state.spinnerLabel}`}</Text>
        </Box>
      )}
      {state.permission && <PermissionBox request={state.permission.request} />}

      <Box>
        {state.question
          ? <Text color="cyan">{state.question.question}</Text>
          : <Text dimColor>{callbacks.getStatusLine()}</Text>}
      </Box>
      <Box>
        <Text color="cyan">❯ </Text>
        <Text>
          {state.question?.mask
            ? '•'.repeat(input.length)
            : input}
        </Text>
        {!busy && <Text>▌</Text>}
      </Box>
    </Box>
  )
}
