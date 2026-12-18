/**
 * window.sigma 桥的镜像类型:与 desktop/preload/index.ts 保持一致。
 * 引擎侧契约经 import type 引入(构建时擦除,不进产物)。
 */
import type { AuthField, ChoiceDecision, ChoiceRequest, EngineEvent, EngineSnapshot, FileChange, FileChangeRecord, GrantRequestDetail, InjectMessageResult, ModelListInfo, ModelProfile, ModelProfilesInfo, UpstreamFormat } from '../../../src/agent/types'
import type { AgentEvent, AgentMessage } from '../../../src/core/types'
import type { PermissionMode, PermissionRequest } from '../../../src/permissions/types'
import type { Checkpoint, InterruptMode, TurnPlan } from '../../../src/pipeline/types'
import type { SessionSearchHit, SessionSummary } from '../../../src/session/store'
import type { EngineTurn } from '../../../src/session/turns'

export type {
  AgentEvent,
  AgentMessage,
  AuthField,
  ChoiceDecision,
  ChoiceRequest,
  EngineEvent,
  EngineSnapshot,
  EngineTurn,
  FileChange,
  FileChangeRecord,
  GrantRequestDetail,
  ModelListInfo,
  ModelProfile,
  ModelProfilesInfo,
  PermissionMode,
  PermissionRequest,
  SessionSearchHit,
  SessionSummary,
  TurnPlan,
  UpstreamFormat,
}

export type { TurnPlan } from '../../../src/pipeline/types'

/** 文件选择器返回的单个文件(仅路径与文件名) */
export interface PickedFile {
  path: string
  name: string
}

/** 附件读取结果:文本按 utf8 截断到上限,超出由 truncated 标注 */
export interface FileContent extends PickedFile {
  truncated: boolean
  content: string
  /** 图片/二进制附件没有正文,只在消息里附路径 */
  binary?: boolean
  isImage?: boolean
  /** 小图的 data URL,仅用于输入框缩略图 */
  preview?: string
  /** 已保存到会话附件目录(切换会话/移除时需要删缓存) */
  cached?: boolean
}

/** 保存后的会话附件信息 */
interface SavedAttachment {
  path: string
  name: string
  mimeType: string
  size: number
  isImage: boolean
  binary: boolean
  content: string
  truncated: boolean
  preview?: string
}

/** 会话组的展示信息:自定义名 + 置顶时间 */
export interface GroupMeta {
  name?: string
  pinnedAt?: number
}

export type GroupMetaMap = Record<string, GroupMeta>

/** 工作区文件树节点(path 为绝对路径,供渲染层按路径打开预览) */
export interface WorkspaceEntry {
  name: string
  path: string
  kind: 'file' | 'directory'
  size?: number
  children?: WorkspaceEntry[]
}

export interface WorkspaceTree {
  root: string
  entries: WorkspaceEntry[]
  /** 超过节点上限时截断,提示用户 */
  truncated: boolean
  ignored: string[]
}

/** 工作区文件预览结果;二进制文件只有提示没有正文 */
export interface WorkspaceFileContent {
  path: string
  name: string
  content: string
  truncated: boolean
  isBinary: boolean
}

/** 工作区媒体预览结果:图片/视频以 data URL 返回;格式不支持或超出大小上限时抛错 */
export interface WorkspaceMediaContent {
  path: string
  name: string
  mime: string
  size: number
  dataUrl: string
}

/** ~/.sigma/themes 下的自定义样式主题条目 */
export interface UserThemeMeta {
  id: string
  name: string
}

/** 自定义样式主题文件内容(css 为原始文件正文,注入前经 sanitizeThemeCss 清洗) */
interface UserThemeFile extends UserThemeMeta {
  css: string
}

/** 打开浏览器预览的结果:URL / 本地 index.html / 兜底打开目录 */
interface PreviewOpenResult {
  kind: 'url' | 'file' | 'folder'
  target: string
}

/** 一次工具写入产生的变更记录:引擎按会话持久化,重启后仍可回看 */
export type { FileChangeRecord }

export interface SigmaBridge {
  snapshot: (sessionId?: string) => Promise<EngineSnapshot>
  send: (text: string) => Promise<SendMessageResult>
  /** 向运行中的会话注入一条用户消息(不中断当前任务);空闲会话返回 ok:false */
  inject: (text: string, sessionId?: string) => Promise<InjectMessageResult>
  abort: (sessionId?: string, mode?: InterruptMode) => Promise<void>
  /** 从断点续跑:断点与当前上下文对不上时返回 stale,由用户决定下一步 */
  resumeFromCheckpoint: (sessionId?: string) => Promise<SendMessageResult>
  listCheckpoints: () => Promise<Checkpoint[]>
  runningSessions: () => Promise<string[]>
  newSession: (cwd?: string | null) => Promise<void>
  listSessions: () => Promise<SessionSummary[]>
  history: (sessionId?: string) => Promise<AgentMessage[]>
  listTurns: (sessionId?: string) => Promise<EngineTurn[]>
  rewindToTurn: (index: number) => Promise<void>
  forkFromTurn: (index: number) => Promise<void>
  searchSessions: (query: string) => Promise<SessionSearchHit[]>
  listFileChanges: (sessionId?: string) => Promise<FileChangeRecord[]>
  clearFileChanges: (sessionId?: string) => Promise<void>
  resumeSession: (id: string) => Promise<void>
  removeSession: (id: string) => Promise<void>
  listModelProfiles: () => Promise<ModelProfilesInfo>
  saveModelProfile: (profile: ModelProfile) => Promise<void>
  removeModelProfile: (id: string) => Promise<void>
  activateModelProfile: (id: string, modelId?: string) => Promise<void>
  fetchProviderModels: (input: { baseURL: string, apiKey: string, fullURL?: boolean, authField?: AuthField }) => Promise<string[]>
  setFallbackModel: (id: string) => Promise<void>
  windowControl: (action: 'minimize' | 'toggle-maximize' | 'close') => void
  editAction: (action: 'undo' | 'redo' | 'cut' | 'copy' | 'paste') => void
  runCommand: (raw: string) => Promise<{ handled: boolean }>
  getPermissionMode: () => Promise<PermissionMode>
  setPermissionMode: (mode: PermissionMode) => Promise<void>
  pickFiles: () => Promise<PickedFile[]>
  readFileContent: (path: string) => Promise<FileContent>
  saveAttachment: (input: { name: string, mimeType: string, data: string }) => Promise<SavedAttachment>
  removeAttachment: (path: string) => Promise<void>
  pickDirectory: () => Promise<string | null>
  setWorkingDirectory: (dir: string) => Promise<void>
  showCredentialsFolder: () => Promise<void>
  getCredentialsPath: () => Promise<string>
  setCredentialsPath: (path: string) => Promise<void>
  pickCredentialsFile: () => Promise<string | null>
  getGroupMeta: () => Promise<GroupMetaMap>
  setGroupMeta: (cwd: string, meta: GroupMeta | null) => Promise<GroupMetaMap>
  openPath: (path: string) => Promise<void>
  listWorkspaceFiles: (sessionId?: string) => Promise<WorkspaceTree>
  readWorkspaceFile: (path: string, sessionId?: string) => Promise<WorkspaceFileContent>
  readWorkspaceMedia: (path: string, sessionId?: string) => Promise<WorkspaceMediaContent>
  listUserThemes: () => Promise<UserThemeMeta[]>
  readUserTheme: (id: string) => Promise<UserThemeFile>
  openWorkspaceTerminal: (sessionId?: string) => Promise<void>
  openBrowserPreview: (url?: string, sessionId?: string) => Promise<PreviewOpenResult>
  resolveBrowserPreview: (url?: string, sessionId?: string) => Promise<PreviewOpenResult>
  getModels: () => Promise<ModelListInfo>
  addModel: (id: string) => Promise<void>
  removeModel: (id: string) => Promise<void>
  switchModel: (id: string) => Promise<void>
  saveCredentials: (input: { authToken?: string, apiKey?: string, baseURL?: string }) => Promise<void>
  resolvePermission: (requestId: string, allow: boolean) => void
  resolveChoice: (requestId: string, decision: ChoiceDecision) => void
  resolveAutoModeGrant: (requestId: string, allow: boolean, ttlMinutes?: number) => void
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

/** 聊天日志的条目联合:事件流到 UI 的唯一表达;turn 是所属轮次序号(锚点/操作按钮用) */
export type ChatEntry
  = | { kind: 'user', text: string, turn?: number }
    | { kind: 'assistant', text: string, turn?: number }
    | { kind: 'thinking', text: string, turn?: number }
    | { kind: 'tool', name: string, inputPreview: string, turn?: number, toolUseId?: string }
    | { kind: 'toolResult', name: string, ok: boolean, duration: string, preview: string, turn?: number, toolUseId?: string, changeId?: string }
    | { kind: 'info', text: string }
    | { kind: 'error', text: string }
    | { kind: 'summary', text: string }
