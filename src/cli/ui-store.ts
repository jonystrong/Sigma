import type { AgentEvent } from '../core/types'
import type { ChoiceDecision, ChoicePrompter, ChoiceRequest } from '../interaction/types'
import type { PermissionPrompter, PermissionRequest, PrompterDecision } from '../permissions/types'

export interface BannerInfo {
  model: string
  mode: string
  cwd: string
  sessionId: string
  branch: string
  /** 凭证来源标签:credentials.json / ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN / 未配置 */
  credential: string
  toolCount: number
  deferredCount: number
}

export type HistoryEntry
  = | { kind: 'user', text: string }
    | { kind: 'assistant', text: string }
    | { kind: 'thinking', text: string }
    | { kind: 'tool', name: string, inputPreview: string }
    | { kind: 'toolResult', name: string, ok: boolean, duration: string, preview?: string }
    | { kind: 'info', text: string }
    | { kind: 'error', text: string }
    | { kind: 'summary', text: string }
    | { kind: 'banner', info: BannerInfo }

export interface PendingPermission {
  request: PermissionRequest
  resolve: (decision: PrompterDecision) => void
}

export interface PendingChoice {
  request: ChoiceRequest
  resolve: (decision: ChoiceDecision) => void
}

export interface PendingQuestion {
  question: string
  submit: (answer: string) => void
  /** 输入打码(令牌等敏感值以 ● 显示) */
  mask?: boolean
}

export interface UiState {
  history: HistoryEntry[]
  /** 正在流式的 assistant 文本(空串 = 无) */
  streaming: string
  /** 正在流式的 thinking(空串 = 无) */
  thinking: string
  spinnerLabel: string | null
  busy: boolean
  permission: PendingPermission | null
  choice: PendingChoice | null
  question: PendingQuestion | null
}

/**
 * 命令式 core(agent loop / 命令)与 Ink 响应式渲染之间的桥:
 * loop 通过 onEvent / prompter 写 store,React 组件订阅 store 渲染。
 */
export class UiStore {
  private state: UiState = {
    history: [],
    streaming: '',
    thinking: '',
    spinnerLabel: null,
    busy: false,
    permission: null,
    choice: null,
    question: null,
  }

  private listeners = new Set<(state: UiState) => void>()

  getState(): UiState {
    return this.state
  }

  subscribe(listener: (state: UiState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private update(patch: Partial<UiState>): void {
    this.state = {
      ...this.state,
      ...patch,
    }
    for (const listener of this.listeners)
      listener(this.state)
  }

  push(entry: HistoryEntry): void {
    this.update({
      history: [...this.state.history, entry],
    })
  }

  print(text: string): void {
    this.push({ kind: 'info', text })
  }

  appendStreaming(delta: string): void {
    this.update({ streaming: this.state.streaming + delta })
  }

  appendThinking(delta: string): void {
    this.update({ thinking: this.state.thinking + delta })
  }

  /** 把累积的流式文本/思考段落固化进历史 */
  flushSegments(): void {
    const patch: Partial<UiState> = {}
    const history = [...this.state.history]
    if (this.state.thinking) {
      history.push({ kind: 'thinking', text: this.state.thinking })
      patch.thinking = ''
    }
    if (this.state.streaming) {
      history.push({ kind: 'assistant', text: this.state.streaming })
      patch.streaming = ''
    }
    patch.history = history
    this.update(patch)
  }

  setBusy(busy: boolean): void {
    this.update({ busy })
  }

  setSpinner(label: string | null): void {
    this.update({ spinnerLabel: label })
  }

  setPermission(pending: PendingPermission | null): void {
    this.update({ permission: pending })
  }

  setChoice(pending: PendingChoice | null): void {
    this.update({ choice: pending })
  }

  setQuestion(pending: PendingQuestion | null): void {
    this.update({ question: pending })
  }

  /** 交互式提问(y/N 之外的行输入,如 /resume 的序号选择、/login 的令牌输入) */
  ask(question: string, options?: { mask?: boolean }): Promise<string> {
    return new Promise((resolve) => {
      this.setQuestion({
        question,
        submit: resolve,
        ...(options?.mask
          ? { mask: true }
          : {}),
      })
    })
  }

  submitAnswer(answer: string): void {
    const pending = this.state.question
    if (!pending)
      return
    this.setQuestion(null)
    pending.submit(answer)
  }

  confirm(request: PermissionRequest): Promise<PrompterDecision> {
    return new Promise((resolve) => {
      this.setPermission({ request, resolve })
    })
  }

  cancelPendingPermission(): void {
    const pending = this.state.permission
    if (pending) {
      this.setPermission(null)
      pending.resolve({ decision: 'deny', reason: '用户中断' })
    }
  }

  /** 多方案选择:数字键选一项,O 键自由输入,Esc 取消 */
  confirmChoice(request: ChoiceRequest): Promise<ChoiceDecision> {
    return new Promise((resolve) => {
      this.setChoice({ request, resolve })
    })
  }

  cancelPendingChoice(): void {
    const pending = this.state.choice
    if (pending) {
      this.setChoice(null)
      pending.resolve({ kind: 'cancel' })
    }
  }
}

function formatDuration(ms: number): string {
  return ms < 1000
    ? `${ms}ms`
    : `${(ms / 1000).toFixed(1)}s`
}

/** loop 事件 → store 更新;渲染层只看 store */
export function createEventBridge(store: UiStore): (event: AgentEvent) => void {
  return (event) => {
    switch (event.type) {
      case 'text_delta':
        store.appendStreaming(event.text)
        break
      case 'thinking_delta':
        store.appendThinking(event.text)
        break
      case 'tool_use':
        store.flushSegments()
        store.push({
          kind: 'tool',
          name: event.name,
          inputPreview: JSON.stringify(event.input).slice(0, 200),
        })
        store.setSpinner(`执行 ${event.name}`)
        break
      case 'tool_result':
        store.push({
          kind: 'toolResult',
          name: event.name,
          ok: !event.isError,
          duration: formatDuration(event.durationMs),
          preview: event.preview?.replace(/\s+/g, ' ').slice(0, 80),
        })
        store.setSpinner('思考中')
        break
      case 'usage':
      case 'message_stop':
        break
    }
  }
}

/** loop 的 PermissionPrompter 适配:决定权交给 UI 层的 y/N 交互 */
export class InkPrompter implements PermissionPrompter {
  constructor(private readonly store: UiStore) {}

  decide(request: PermissionRequest): Promise<PrompterDecision> {
    return this.store.confirm(request)
  }

  cancelPending(): void {
    this.store.cancelPendingPermission()
  }
}

/** loop 的 ChoicePrompter 适配:决定权交给终端里的方案选择框 */
export class InkChoicePrompter implements ChoicePrompter {
  constructor(private readonly store: UiStore) {}

  ask(request: ChoiceRequest): Promise<ChoiceDecision> {
    return this.store.confirmChoice(request)
  }

  cancelPending(): void {
    this.store.cancelPendingChoice()
  }
}
