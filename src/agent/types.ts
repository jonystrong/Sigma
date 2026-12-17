import type { AuthField, GroupMeta, ModelProfile } from '../config/store'
import type { AgentEvent, AgentMessage, FileChange, TurnSummary } from '../core/types'
import type { ChoiceDecision, ChoiceRequest } from '../interaction/types'
import type { PermissionMode, PermissionRequest } from '../permissions/types'
import type { SessionSearchHit, SessionSummary } from '../session/store'
import type { EngineTurn } from '../session/turns'

export type { AuthField, GroupMeta, ModelProfile, UpstreamFormat } from '../config/store'
export type { FileChange, FileChangeStatus } from '../core/types'
export type { ChoiceDecision, ChoiceOption, ChoiceRequest } from '../interaction/types'

/** 一条持久化的文件变更记录:按会话存盘,重启后仍可回看 diff */
export interface FileChangeRecord extends FileChange {
  id: string
  sessionId: string
  toolUseId: string
  /** 事件时间戳(ms) */
  at: number
}

export type { SessionSearchHit } from '../session/store'

export type { EngineTurn } from '../session/turns'

/**
 * Agent 能力的框架无关接口层:
 * CLI(Ink)、桌面端(Electron+Vue)或任何宿主只依赖这一层,
 * 不感知 fs / 子进程 / SDK 等实现细节。
 */

export interface AgentEngineOptions {
  /** 工作目录(默认 process.cwd()) */
  cwd?: string
  /** 测试/宿主注入模型客户端(默认 AnthropicClient + credentials.json) */
  modelClient?: import('../model/types').ModelClient
  /** 测试/宿主注入常驻工具面(替换默认) */
  toolSpecs?: import('../tools/types').ToolSpec[]
  /** 测试/宿主注入延迟工具面 */
  deferredToolSpecs?: import('../tools/types').ToolSpec[]
  sessionsDir?: string
  configPath?: string
  credentialsPath?: string
  /** 变更记录持久化目录(默认 sessionsDir 同级的 changes 目录) */
  changesDir?: string
  /** 记忆归档目录(默认 sessionsDir 同级的 memory 目录) */
  memoryDir?: string
  /** 审计落盘根目录(默认 sessionsDir 的上一级,即 ~/.sigma) */
  auditDir?: string
  /** 断点目录(默认 sessionsDir 同级的 checkpoints 目录) */
  checkpointDir?: string
  /** 链路追踪目录(默认 sessionsDir 同级的 traces 目录) */
  traceDir?: string
}

export interface EngineSnapshot {
  cwd: string
  sessionId: string
  /** 会话标题(首条用户消息压缩生成;可能未生成) */
  title?: string
  messageCount: number
  contextTokens: number
  model: string
  mode: PermissionMode
  branch: string
  credentialSource: string
  /** 当前凭证文件绝对路径(可被用户改到别处) */
  credentialsPath: string
  authConfigured: boolean
  models: string[]
  toolCount: number
  deferredCount: number
}

/**
 * 引擎事件。会话级事件都带 sessionId,渲染层据此路由到对应会话的视图,
 * 使多个会话可以并行流式输出而互不串台。notice 是全局通知,不带 sessionId。
 */
export type EngineEvent
  = | /** injected=true 表示运行中注入(injectMessage):并入当前轮次,不开新轮次 */
    { type: 'user-message', sessionId: string, text: string, injected?: boolean }
    | { type: 'agent-event', sessionId: string, event: AgentEvent }
    | { type: 'turn-end', sessionId: string, summary: TurnSummary }
    | { type: 'turn-error', sessionId: string, message: string, auth?: boolean, aborted?: boolean }
    | { type: 'busy', sessionId: string, busy: boolean }
    | { type: 'permission-request', sessionId: string, requestId: string, request: PermissionRequest }
    /** 多方案选择:宿主弹窗让用户拍板,经 resolveChoice 回填 */
    | { type: 'choice-request', sessionId: string, requestId: string, request: ChoiceRequest }
    /** 请求用户二次确认"开启全自动":用户点头才产生 grant,未确认前模式不变 */
    | { type: 'grant-request', sessionId: string, requestId: string, detail: GrantRequestDetail }
    /** 写入类工具成功修改文件;渲染层据此显示变更状态与逐行 diff */
    | { type: 'file-change', sessionId: string, toolUseId: string, change: import('../core/types').FileChange, at: number }
    | { type: 'notice', text: string, level: 'info' | 'warn' | 'error' }
    | { type: 'session-changed', sessionId: string, title?: string, messageCount: number, contextTokens: number }
    /** 回合流水线快照(阶段 + 步骤状态 + 证据):UI 步骤时间线的唯一数据源 */
    | { type: 'pipeline', sessionId: string, plan: import('../pipeline/types').TurnPlan }
    /** 诉求比对结论:缺什么/偏差什么/未验证什么;escalated 时必须由用户拍板 */
    | { type: 'turn-verdict', sessionId: string, verdict: import('../pipeline/types').TurnVerdict }
    /** 强制升级:模型自己确认不了,结论只能由用户判断,界面必须显式提示 */
    | { type: 'escalate', sessionId: string, verdict: import('../pipeline/types').TurnVerdict }
    /** 当前查看的会话发生切换(渲染层据此切换显示视图,不影响后台会话运行) */
    | { type: 'focus-changed', sessionId: string }
    /** 并行会话的 busy 状态汇总发生变化(侧栏运行标记/并发上限提示用) */
    | { type: 'running-sessions', sessionIds: string[] }

export type SendMessageResult
  = | { ok: true, summary: TurnSummary }
    | { ok: false, error: string, auth?: boolean, aborted?: boolean, limitReached?: boolean, paused?: boolean, stale?: boolean }

/** injectMessage 的结果:注入不跑完整回合,没有 TurnSummary */
export type InjectMessageResult
  = | { ok: true, injected: true }
    | { ok: false, error: string }

export interface SavedAttachment {
  path: string
  name: string
  mimeType: string
  size: number
  isImage: boolean
  /** 非文本文件:没有正文,只在消息里附路径 */
  binary: boolean
  content: string
  truncated: boolean
  /** 小图的 data URL,仅用于输入框缩略图 */
  preview?: string
}

/** 最多同时进行的会话数(超出时拒绝新的发送并提示) */
export const MAX_CONCURRENT_SESSIONS = 3

/** 全自动授权申请详情(UI 据此渲染确认卡片) */
export interface GrantRequestDetail {
  reason: string
  /** 授权覆盖的工具;空表示全部 */
  tools: string[]
  /** 建议有效期(分钟),到期自动降级为逐步确认 */
  ttlMinutes: number
  /** 仍不会被自动放行的动作:不可逆操作永远只给一次确认 */
  excluded: string
}

export interface ModelListInfo {
  current: string
  models: string[]
}

export interface ModelProfilesInfo {
  profiles: ModelProfile[]
  activeProfileId?: string
  activeModel?: string
}

/** 引擎对外契约:宿主(UI/IPC/测试)只看这个接口 */
export interface AgentEngine {
  readonly cwd: string
  /** 指定会话(默认当前)的工作目录:右侧文件浏览据此定位,避免多组并发时串到全局目录 */
  cwdOf: (sessionId?: string) => string
  /** 当前状态快照(横幅/状态栏渲染用);传 id 则取指定会话 */
  snapshot: (sessionId?: string) => EngineSnapshot
  /** 订阅引擎事件(流式增量/工具状态/权限请求/错误);返回退订函数 */
  onEvent: (listener: (event: EngineEvent) => void) => () => void
  /** 发送一条用户输入并跑完整回合(事件经 onEvent 流出,带 sessionId) */
  sendMessage: (text: string) => Promise<SendMessageResult>
  /** 向正在执行回合的会话注入一条用户消息:不中断当前任务,模型下一次迭代即可看到;空闲会话拒绝 */
  injectMessage: (text: string, sessionId?: string) => Promise<InjectMessageResult>
  /** 中断指定会话的回合(默认当前会话):默认暂停并写断点,只在用户显式要求时丢弃 */
  abort: (sessionId?: string, mode?: import('../pipeline/types').InterruptMode) => void
  /** 从最近断点续跑(默认当前会话);断点与当前上下文对不上时拒绝并说明差异 */
  resumeFromCheckpoint: (sessionId?: string) => Promise<SendMessageResult>
  /** 全部会话的断点列表(新的在前) */
  listCheckpoints: () => Promise<import('../pipeline/types').Checkpoint[]>
  /** 当前正在运行的会话 id 列表(并发上限用) */
  runningSessions: () => string[]
  /** 开新会话并立即落盘(旧会话文件保留);传 cwd 则先切到该工作目录,传 null 建不绑目录的常规会话 */
  newSession: (cwd?: string | null) => Promise<void>
  /** 恢复历史会话(消息与用量一并重建) */
  resumeSession: (id: string) => Promise<void>
  /** 删除历史会话文件;删除当前会话会自动重置为新会话 */
  removeSession: (id: string) => Promise<void>
  /** 把粘贴/上传的图片与文件保存到当前会话的附件目录,返回可展示的附件信息 */
  saveAttachment: (input: { name: string, mimeType: string, data: string }) => Promise<SavedAttachment>
  /** 删除单个会话附件缓存(移除输入框里的待发送附件时调用) */
  removeAttachment: (path: string) => Promise<void>
  listSessions: () => Promise<SessionSummary[]>
  /** 指定会话(默认当前)的完整消息(渲染层用于恢复聊天记录) */
  history: (sessionId?: string) => AgentMessage[]
  /** 指定会话(默认当前)的轮次列表(锚点大纲/撤回/分支的依据) */
  listTurns: (sessionId?: string) => EngineTurn[]
  /** 撤销当前会话的第 index 轮:回滚该轮的文件修改并从会话中删除该轮消息(会话与其余轮次保留) */
  rewindToTurn: (index: number) => Promise<void>
  /** 从第 index 轮签出分支:仅保留该轮及之后的对话,之前的消息归档压缩为摘要并截断 */
  forkFromTurn: (index: number) => Promise<void>
  /** 跨会话全文检索(不区分大小写) */
  searchSessions: (query: string) => Promise<SessionSearchHit[]>
  /** 指定会话(默认当前)的持久化变更记录,新的在前 */
  listFileChanges: (sessionId?: string) => Promise<FileChangeRecord[]>
  /** 清空指定会话(默认当前)的持久化变更记录 */
  clearFileChanges: (sessionId?: string) => Promise<void>
  /** 模型管理 */
  getModels: () => ModelListInfo
  addModel: (id: string) => Promise<void>
  removeModel: (id: string) => Promise<void>
  switchModel: (id: string) => Promise<void>
  /** 模型入口档案管理 */
  listModelProfiles: () => ModelProfilesInfo
  saveModelProfile: (profile: ModelProfile) => Promise<void>
  removeModelProfile: (id: string) => Promise<void>
  activateModelProfile: (id: string, modelId?: string) => Promise<void>
  /** 一键获取网关模型列表(GET /v1/models);网关不支持时抛错 */
  fetchProviderModels: (input: { baseURL: string, apiKey: string, fullURL?: boolean, authField?: AuthField }) => Promise<string[]>
  /** 设置当前入口的默认兜底模型(回合失败时自动重试一次) */
  setFallbackModel: (id: string) => Promise<void>
  /** 凭证:写入 credentials.json 并重建客户端,立即生效 */
  saveCredentials: (input: { authToken?: string, apiKey?: string, baseURL?: string }) => Promise<void>
  /** 当前凭证文件路径 */
  getCredentialsPath: () => string
  /** 改凭证文件位置:校验可读后立即生效并写回 config.json */
  setCredentialsPath: (path: string) => Promise<void>
  /** 会话组的展示信息(自定义名 / 置顶),键是工作目录 */
  getGroupMeta: () => Record<string, GroupMeta>
  /** 更新某个组的展示信息;传 null 清除,cwd 为空串表示"未记录目录"组 */
  setGroupMeta: (cwd: string, meta: GroupMeta | null) => Promise<Record<string, GroupMeta>>
  /** 解决权限询问(对应 onEvent 里的 permission-request) */
  resolvePermission: (requestId: string, allow: boolean) => void
  /** 解决多方案选择(对应 onEvent 里的 choice-request) */
  resolveChoice: (requestId: string, decision: ChoiceDecision) => void
  /** 解决全自动授权申请(对应 onEvent 里的 grant-request);allow 才真正切到 allow */
  resolveAutoModeGrant: (requestId: string, allow: boolean, ttlMinutes?: number) => void
  /** 立即持久化当前会话 */
  persist: () => void
  /** 执行斜杠命令(/cost /clear /help 等);非命令输入返回 handled:false */
  runCommand: (raw: string) => Promise<{ handled: boolean }>
  /** 当前权限模式 */
  getPermissionMode: () => PermissionMode
  /** 切换权限模式(立即生效) */
  setPermissionMode: (mode: PermissionMode) => void
  /** 切换工作目录(工具相对路径/写限制/git 快照全部跟随;持久化) */
  setWorkingDirectory: (dir: string) => Promise<void>
}

/** 异步工厂:内部完成提示词组装/凭证加载等一次性 IO */
export interface AgentEngineFactory {
  createAgentEngine: (options?: AgentEngineOptions) => Promise<AgentEngine>
}
