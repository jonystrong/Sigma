/**
 * window.sigma 桥的镜像类型:与 desktop/preload/index.ts 保持一致。
 * 引擎侧契约经 import type 引入(构建时擦除,不进产物)。
 */
import type { EngineEvent, EngineSnapshot, ModelListInfo, ModelProfile, ModelProfilesInfo, SendMessageResult } from '../../../src/agent/types'
import type { AgentEvent, AgentMessage, TokenUsage, TurnSummary } from '../../../src/core/types'
import type { PermissionMode, PermissionRequest } from '../../../src/permissions/types'
import type { SessionSearchHit, SessionSummary } from '../../../src/session/store'

export type {
  AgentEvent,
  AgentMessage,
  EngineEvent,
  EngineSnapshot,
  ModelListInfo,
  ModelProfile,
  ModelProfilesInfo,
  PermissionMode,
  PermissionRequest,
  SendMessageResult,
  SessionSearchHit,
  SessionSummary,
  TokenUsage,
  TurnSummary,
}

/** 文件选择器返回的单个文件(仅路径与文件名) */
export interface PickedFile {
  path: string
  name: string
}

/** 附件读取结果:文本按 utf8 截断到上限,超出由 truncated 标注 */
export interface FileContent extends PickedFile {
  truncated: boolean
  content: string
}

/** 会话组的展示信息:自定义名 + 置顶时间 */
export interface GroupMeta {
  name?: string
  pinnedAt?: number
}

export type GroupMetaMap = Record<string, GroupMeta>

export interface SigmaBridge {
  snapshot: () => Promise<EngineSnapshot>
  send: (text: string) => Promise<SendMessageResult>
  abort: () => Promise<void>
  newSession: (cwd?: string) => Promise<void>
  listSessions: () => Promise<SessionSummary[]>
  history: () => Promise<AgentMessage[]>
  searchSessions: (query: string) => Promise<SessionSearchHit[]>
  resumeSession: (id: string) => Promise<void>
  removeSession: (id: string) => Promise<void>
  listModelProfiles: () => Promise<ModelProfilesInfo>
  saveModelProfile: (profile: ModelProfile) => Promise<void>
  removeModelProfile: (id: string) => Promise<void>
  activateModelProfile: (id: string, modelId?: string) => Promise<void>
  fetchProviderModels: (input: { baseURL: string, apiKey: string }) => Promise<string[]>
  setFallbackModel: (id: string) => Promise<void>
  windowControl: (action: 'minimize' | 'toggle-maximize' | 'close') => void
  editAction: (action: 'undo' | 'redo' | 'cut' | 'copy' | 'paste') => void
  runCommand: (raw: string) => Promise<{ handled: boolean }>
  getPermissionMode: () => Promise<PermissionMode>
  setPermissionMode: (mode: PermissionMode) => Promise<void>
  pickFiles: () => Promise<PickedFile[]>
  readFileContent: (path: string) => Promise<FileContent>
  pickDirectory: () => Promise<string | null>
  setWorkingDirectory: (dir: string) => Promise<void>
  showCredentialsFolder: () => Promise<void>
  getCredentialsPath: () => Promise<string>
  setCredentialsPath: (path: string) => Promise<void>
  pickCredentialsFile: () => Promise<string | null>
  getGroupMeta: () => Promise<GroupMetaMap>
  setGroupMeta: (cwd: string, meta: GroupMeta | null) => Promise<GroupMetaMap>
  openPath: (path: string) => Promise<void>
  getModels: () => Promise<ModelListInfo>
  addModel: (id: string) => Promise<void>
  removeModel: (id: string) => Promise<void>
  switchModel: (id: string) => Promise<void>
  saveCredentials: (input: { authToken?: string, apiKey?: string, baseURL?: string }) => Promise<void>
  resolvePermission: (requestId: string, allow: boolean) => void
  persist: () => Promise<void>
  onEngineEvent: (callback: (event: EngineEvent) => void) => () => void
}

declare global {
  interface Window {
    sigma: SigmaBridge
  }
}

export function sigma(): SigmaBridge {
  return window.sigma
}

/** 聊天日志的条目联合:事件流到 UI 的唯一表达 */
export type ChatEntry
  = | { kind: 'user', text: string }
    | { kind: 'assistant', text: string }
    | { kind: 'thinking', text: string }
    | { kind: 'tool', name: string, inputPreview: string }
    | { kind: 'toolResult', name: string, ok: boolean, duration: string, preview: string }
    | { kind: 'info', text: string }
    | { kind: 'error', text: string }
    | { kind: 'summary', text: string }
