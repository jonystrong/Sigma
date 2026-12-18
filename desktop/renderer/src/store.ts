import type { InterruptMode, TurnVerdict } from '../../../src/pipeline/types'
import type { AgentEvent, AgentMessage, AuthField, ChatEntry, ChoiceDecision, ChoiceRequest, EngineEvent, EngineSnapshot, EngineTurn, FileChangeRecord, FileContent, GrantRequestDetail, GroupMeta, GroupMetaMap, ModelListInfo, ModelProfile, ModelProfilesInfo, PermissionMode, PermissionRequest, PickedFile, SessionSearchHit, SessionSummary, TurnPlan, UserThemeMeta } from './sigma'
import { computed, reactive } from 'vue'
import { mergeFileChange } from '../../../src/agent/file-changes'
import { sigma } from './sigma'
import { mountThemeStyle, sanitizeThemeCss } from './theme-style'
import { presetThemeOf } from './themes'
import { artifactKindOf } from './toolbar-utils'

interface Notice {
  level: 'info' | 'warn' | 'error'
  text: string
}

/** 右侧工具栏标签类型 */
export type ToolTabKind = 'home' | 'browser' | 'files' | 'changes' | 'diff' | 'file' | 'artifacts'

/** 右侧工具栏标签;状态放全局,折叠工具栏/切换会话都保留 */
export interface ToolTab {
  id: string
  label: string
  kind: ToolTabKind
  changeId?: string
  path?: string
}

type ThemeMode = 'light' | 'dark'

/** 模型下拉项:value 是实际模型 id,label 优先用别名显示名 */
export interface ModelOption {
  /** 唯一键:同一模型 id 可能属于不同入口 */
  key: string
  id: string
  label: string
  /** 所属入口 id;空串表示无入口的自由模型 */
  providerId: string
  /** 所属入口名,供菜单展示来源 */
  providerName: string
  /** 当前生效项(模型与入口都匹配) */
  active: boolean
}

/** 权限模式的中文显示名 */
export const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
  readonly: '只读',
  workspaceWrite: '工作区写入',
  dangerFullAccess: '完全访问',
  prompt: '每次询问',
  allow: '全部放行',
}

/** 权限模式下拉项:与 PERMISSION_ORDER 键序一致 */
export const permissionModeOptions = (Object.keys(PERMISSION_MODE_LABELS) as PermissionMode[])
  .map(value => ({ value, label: PERMISSION_MODE_LABELS[value] }))

/** 渲染层全局状态:引擎事件流的唯一消费方 */
export interface SigmaState {
  snapshot: EngineSnapshot | null
  entries: ChatEntry[]
  /** 当前会话的轮次列表(锚点大纲栏/撤回/分支用) */
  turns: EngineTurn[]
  streaming: { thinking: string, text: string }
  busy: boolean
  /** 当前正在执行的工具(spinner 文案用) */
  activeTool: string | null
  permission: { requestId: string, request: PermissionRequest } | null
  /** 多方案选择:模型给出候选,用户拍板后才继续 */
  choice: { requestId: string, request: ChoiceRequest } | null
  /** 全自动授权申请:用户点"同意"才真正放开,拒绝则模式保持不变 */
  grant: { requestId: string, detail: GrantRequestDetail } | null
  /** 当前回合的流水线快照(阶段 + 步骤状态):步骤时间线的数据源 */
  pipeline: TurnPlan | null
  /** 原始诉求逐条比对结论:escalated 时提醒用户拍板 */
  verdict: TurnVerdict | null
  notices: Notice[]
  setupNeeded: boolean
  sidebarVisible: boolean
  /** 右侧工具栏展开状态 */
  toolbarVisible: boolean
  /** 工具栏标签页与激活项;全局持有,折叠/切会话不销毁 */
  toolbarTabs: ToolTab[]
  toolbarActiveTabId: string
  /** 终端打开失败的错误提示;成功时不提示 */
  toolbarTerminalMessage: string
  /** 右侧工具栏全屏:占满标题栏以下的主区域(隐藏左侧栏与对话列) */
  toolbarFullscreen: boolean
  /** 侧边栏宽度(px),拖拽右边缘调整,localStorage 持久化 */
  sidebarWidth: number
  /** 右侧工具栏宽度(px),拖拽左边缘调整,localStorage 持久化 */
  toolbarWidth: number
  modelPanelVisible: boolean
  credentialsDialogVisible: boolean
  /** 聊天记录搜索关键词;空串表示未过滤 */
  searchQuery: string
  /** 跨会话检索结果(搜索框下拉里展示) */
  searchResults: SessionSearchHit[]
  input: string
  /** 待发送附件,随消息一起组装为文本块,发送开始后清空 */
  attachments: FileContent[]
  /** 排队消息:busy 时入队,上一轮结束后按发送顺序自动续跑;随会话切换保存/恢复 */
  messageQueue: QueuedMessage[]
  /** 当前权限模式,bootstrap 时从引擎读取 */
  permissionMode: PermissionMode
  sessions: SessionSummary[]
  models: ModelListInfo | null
  /** 模型入口档案列表 + 当前启用项 */
  profiles: ModelProfilesInfo | null
  /** 处于二次确认待删除状态的会话 id */
  armedRemoveSessionId: string | null
  /** 明暗主题;localStorage('sigma-theme') 持久化,默认暗色 */
  theme: ThemeMode
  /** 当前样式主题 id(内置预设或 ~/.sigma/themes 文件);null = 原版外观 */
  themeStyle: string | null
  /** ~/.sigma/themes 自定义样式主题列表(标题栏选择器用) */
  userThemes: UserThemeMeta[]
  /** 会话累计用量(EngineSnapshot 不含,由 usage 事件累加,session-changed 时清零) */
  totals: { inputTokens: number, outputTokens: number }
  /** 会话组展示信息:自定义名 / 置顶,键是工作目录(空串=未记录目录) */
  groupMeta: GroupMetaMap
  /** 收起状态的组(按工作目录记),localStorage 持久化 */
  collapsedGroups: string[]
  /** 正在进行中的会话 id 列表(后台会话仍在输出时用于侧栏标记) */
  runningSessionIds: string[]
  /** 当前会话的文件变更记录(右侧工具栏查看 diff);各会话独立存储于引擎侧 */
  fileChanges: FileChangeRecord[]
  /** 对话内点“查看变更”时,请求工具栏打开指定 diff */
  toolbarChangeRequest: string | null
  /** 当前显示会话中正在积累的轮次序号(事件流写入用) */
  pendingTurn: number | null
}

/** 单个会话的可变视图状态:与 state 同构的字段子集,后台会话各自缓存一份 */
interface SessionView {
  entries: ChatEntry[]
  turns: EngineTurn[]
  streaming: { thinking: string, text: string }
  busy: boolean
  activeTool: string | null
  permission: { requestId: string, request: PermissionRequest } | null
  choice: { requestId: string, request: ChoiceRequest } | null
  totals: { inputTokens: number, outputTokens: number }
  pendingTurn: number | null
  messageQueue: QueuedMessage[]
  /** 该会话最近的流水线快照:后台会话也留着,切回时直接可见 */
  pipeline: TurnPlan | null
  /** 该会话最近的诉求比对结论 */
  verdict: TurnVerdict | null
}

export const state = reactive<SigmaState>({
  snapshot: null,
  entries: [],
  turns: [],
  streaming: { thinking: '', text: '' },
  busy: false,
  activeTool: null,
  permission: null,
  choice: null,
  grant: null,
  pipeline: null,
  verdict: null,
  notices: [],
  setupNeeded: false,
  sidebarVisible: true,
  toolbarVisible: false,
  toolbarTabs: [
    { id: 'tab-1', label: '新标签页', kind: 'home' },
  ],
  toolbarActiveTabId: 'tab-1',
  toolbarTerminalMessage: '',
  toolbarFullscreen: false,
  sidebarWidth: 240,
  toolbarWidth: 280,
  modelPanelVisible: false,
  credentialsDialogVisible: false,
  searchQuery: '',
  searchResults: [],
  input: '',
  attachments: [],
  permissionMode: 'workspaceWrite',
  sessions: [],
  models: null,
  profiles: null,
  armedRemoveSessionId: null,
  theme: 'dark',
  themeStyle: null,
  userThemes: [],
  totals: { inputTokens: 0, outputTokens: 0 },
  groupMeta: {},
  collapsedGroups: [],
  runningSessionIds: [],
  fileChanges: [],
  toolbarChangeRequest: null,
  pendingTurn: null,
  messageQueue: [],
})

/**
 * 后台会话的视图缓存。每个会话独立保存日志/流式/轮次/用量,
 * 切到别的会话时不清空当前会话的状态,切回来时原样恢复。
 */
const sessionViews = new Map<string, SessionView>()

/** 各会话变更记录的内存缓存:键为 sessionId;持久层在引擎侧(~/.sigma/changes/<sessionId>.json) */
const fileChangeCache = new Map<string, FileChangeRecord[]>()

/** 每个会话保留的变更记录上限(与引擎侧 MAX_FILE_CHANGES_PER_SESSION 一致) */
const FILE_CHANGES_CAP = 200

/** 取某会话的变更记录缓存列表(无则建空列表) */
function changesOf(sessionId: string): FileChangeRecord[] {
  let list = fileChangeCache.get(sessionId)
  if (!list) {
    list = []
    fileChangeCache.set(sessionId, list)
  }
  return list
}

/** toolUseId -> 按文件聚合后的变更 id;一条文件记录可对应多次编辑调用 */
const fileChangeToolIds = new Map<string, string>()
const toolChangeKey = (sessionId: string, toolUseId: string): string => `${sessionId}:${toolUseId}`

/** 只认最后一次装载请求,避免快速切会话时旧会话记录异步覆盖新会话 */
let fileChangesLoadSeq = 0

/** 装载指定会话的持久化变更记录(命中缓存零开销);完成后若仍是当前会话则刷入视图 */
async function restoreFileChanges(sessionId: string): Promise<void> {
  const seq = ++fileChangesLoadSeq
  if (!fileChangeCache.has(sessionId)) {
    try {
      fileChangeCache.set(sessionId, await sigma().listFileChanges(sessionId))
    }
    catch (error) {
      pushError(error instanceof Error
        ? error.message
        : String(error))
      return
    }
  }
  if (seq !== fileChangesLoadSeq)
    return
  for (const record of changesOf(sessionId))
    fileChangeToolIds.set(toolChangeKey(sessionId, record.toolUseId), record.id)
  if (sessionId === currentSessionId()) {
    state.fileChanges = [
      ...changesOf(sessionId),
    ]
  }
}

/** 当前展示的会话 id(与 state.snapshot?.sessionId 同步) */
let activeSessionId = ''

function blankView(): SessionView {
  return {
    entries: [],
    turns: [],
    streaming: { thinking: '', text: '' },
    busy: false,
    activeTool: null,
    permission: null,
    choice: null,
    totals: { inputTokens: 0, outputTokens: 0 },
    pendingTurn: null,
    messageQueue: [],
    pipeline: null,
    verdict: null,
  }
}

/** 取得某会话的视图:当前会话直接操作 state,后台会话走缓存 */
function viewOf(sessionId: string): SessionView {
  if (sessionId === activeSessionId)
    return state as SessionView
  let view = sessionViews.get(sessionId)
  if (!view) {
    view = blankView()
    sessionViews.set(sessionId, view)
  }
  return view
}

/**
 * 当前显示的会话 id。activeSessionId 在切会话时同步更新,
 * snapshot 是异步拉取的,不能拿它做路由依据,否则会短暂显示上一个会话的变更记录。
 */
function currentSessionId(): string {
  return activeSessionId || state.snapshot?.sessionId || ''
}

/** 从 state 抽取当前会话视图并存入缓存(切换前调用) */
function cacheCurrentView(): void {
  if (!activeSessionId)
    return
  sessionViews.set(activeSessionId, {
    entries: state.entries,
    turns: state.turns,
    streaming: { ...state.streaming },
    busy: state.busy,
    activeTool: state.activeTool,
    permission: state.permission,
    choice: state.choice,
    totals: { ...state.totals },
    pendingTurn: state.pendingTurn,
    messageQueue: state.messageQueue,
  })
}

/** 把某会话缓存的视图写回 state(切换后调用);没有缓存则清空等待 loadHistory */
function restoreView(sessionId: string): void {
  const view = sessionViews.get(sessionId)
  state.entries = view?.entries ?? []
  state.turns = view?.turns ?? []
  state.streaming = view
    ? { ...view.streaming }
    : { thinking: '', text: '' }
  state.busy = view?.busy ?? false
  state.activeTool = view?.activeTool ?? null
  state.permission = view?.permission ?? null
  state.choice = view?.choice ?? null
  state.totals = view
    ? { ...view.totals }
    : { inputTokens: 0, outputTokens: 0 }
  state.pendingTurn = view?.pendingTurn ?? null
  state.messageQueue = view?.messageQueue ?? []
}

/** composer 双向绑定助手 */
export const composerInput = computed<string>({
  get: () => state.input,
  set: (value) => {
    state.input = value
  },
})

/** 会话标题:首条用户消息压缩生成;未生成为“新会话” */
export const sessionTitle = computed(() => state.snapshot?.title || '新会话')

export interface SessionGroup {
  /** 分组键:工作目录绝对路径;没有记录目录的旧会话为空串 */
  cwd: string
  label: string
  sessions: SessionSummary[]
  /** 是否置顶 */
  pinned: boolean
}

/** 取路径最后一段做显示名(渲染层不引 node:path,手动切分) */
function folderLabel(cwd: string): string {
  if (!cwd)
    return '常规会话'
  const parts = cwd.split(/[\\/]+/).filter(Boolean)
  return parts.at(-1) ?? cwd
}

/** 会话按工作目录分组:组序取最近活动先后(置顶组排最前),组内保持最近活动排序 */
export const sessionGroups = computed<SessionGroup[]>(() => {
  const groups = new Map<string, SessionGroup>()
  for (const session of state.sessions) {
    const key = session.cwd ?? ''
    const group = groups.get(key) ?? {
      cwd: key,
      label: state.groupMeta[key]?.name?.trim() || folderLabel(key),
      sessions: [],
      pinned: state.groupMeta[key]?.pinnedAt != null,
    }
    group.sessions.push(session)
    groups.set(key, group)
  }
  const list = [
    ...groups.values(),
  ]
  // 置顶组在前(后置顶的更靠上),其余保持最近活动顺序
  return list.sort((a, b) => {
    const pa = state.groupMeta[a.cwd]?.pinnedAt
    const pb = state.groupMeta[b.cwd]?.pinnedAt
    if (pa != null && pb != null)
      return pb - pa
    if (pa != null)
      return -1
    if (pb != null)
      return 1
    return 0
  })
})

/** composer 上方状态行 */
export const statusLine = computed(() => {
  const snap = state.snapshot
  if (!snap)
    return ''
  const branchPart = snap.branch !== '-'
    ? ` · ${snap.branch}`
    : ''
  return `会话 ${snap.sessionId.slice(0, 8)} · ${snap.messageCount} 条消息 · 上下文 ~${snap.contextTokens} tok${branchPart}`
})

/** 凭证未配置时的红色横幅(设置入口提示) */
export const credBanner = computed(() => {
  if (state.snapshot?.authConfigured)
    return ''
  return '凭证未配置:点标题栏 ⚙ 打开模型面板,在其中点凭证配置;或在 ~/.sigma/credentials.json 写入 {"authToken": "...", "baseURL": "..."}'
})

/**
 * 输入框模型切换项:完全由 config.json 的 providers 生成(每个入口的 models 列表),
 * 别名做显示名;没有入口时才退回快照里的自由模型列表。
 */
export const modelOptions = computed<ModelOption[]>(() => {
  const current = state.models?.current ?? state.snapshot?.model ?? ''
  const activeProviderId = state.profiles?.activeProviderId ?? ''
  const profiles = state.profiles?.profiles ?? []
  if (profiles.length > 0) {
    const options: ModelOption[] = []
    for (const p of profiles) {
      for (const id of p.models ?? []) {
        options.push({
          key: `${p.id}::${id}`,
          id,
          label: p.aliases?.[id] ?? id,
          providerId: p.id,
          providerName: p.name,
          active: id === current && (!activeProviderId || p.id === activeProviderId),
        })
      }
    }
    // 当前模型不在任何入口清单里时补一条,避免下拉里看不到正在用的模型
    if (current && !options.some(o => o.id === current)) {
      options.unshift({
        key: `free::${current}`,
        id: current,
        label: current,
        providerId: '',
        providerName: '',
        active: true,
      })
    }
    return options
  }
  const ids = state.models?.models ?? state.snapshot?.models ?? []
  return ids.map(id => ({
    key: `free::${id}`,
    id,
    label: id,
    providerId: '',
    providerName: '',
    active: id === current,
  }))
})

/** 条目参与搜索匹配的文本:普通条目取正文,工具条目取名称加参数/结果预览 */
function entrySearchText(e: ChatEntry): string {
  switch (e.kind) {
    case 'tool':
      return `${e.name} ${e.inputPreview}`
    case 'toolResult':
      return `${e.name} ${e.preview}`
    default:
      return e.text
  }
}

/** 按关键词(不区分大小写)过滤后的条目;关键词为空时返回 null 表示渲染全量 */
export const searchMatches = computed<ChatEntry[] | null>(() => {
  const q = state.searchQuery.trim().toLowerCase()
  if (!q)
    return null
  return state.entries.filter(e => entrySearchText(e).toLowerCase().includes(q))
})

const THEME_KEY = 'sigma-theme'

function applyTheme(theme: ThemeMode): void {
  document.documentElement.classList.toggle('light', theme === 'light')
}

/** 启动时读取持久化主题(默认暗色);应在挂载前调用避免闪色 */
export function initTheme(): void {
  const saved = localStorage.getItem(THEME_KEY)
  state.theme = saved === 'light'
    ? 'light'
    : 'dark'
  applyTheme(state.theme)
}

export function toggleTheme(): void {
  state.theme = state.theme === 'light'
    ? 'dark'
    : 'light'
  localStorage.setItem(THEME_KEY, state.theme)
  applyTheme(state.theme)
}

const THEME_STYLE_KEY = 'sigma-theme-style'

/** 样式主题显示名:预设用中文标签,自定义主题用文件名 */
function themeStyleLabel(id: string): string {
  return presetThemeOf(id)?.label ?? `${id}.css`
}

/** 应用样式主题:预设走内置内容,自定义经 IPC 读取;清洗失败退回原版并提示 */
export async function setThemeStyle(id: string | null): Promise<void> {
  localStorage.setItem(THEME_STYLE_KEY, id ?? '')
  state.themeStyle = id
  try {
    if (!id) {
      mountThemeStyle(null)
      return
    }
    const preset = presetThemeOf(id)
    const source = preset?.css ?? (await sigma().readUserTheme(id)).css
    const { css, removed } = sanitizeThemeCss(source)
    mountThemeStyle(css)
    if (removed.length) {
      pushNotice('warn', `样式主题「${themeStyleLabel(id)}」忽略了 ${removed.length} 条规则:${removed.slice(0, 3).join(';')}`)
    }
  }
  catch (error) {
    mountThemeStyle(null)
    state.themeStyle = null
    pushError(`样式主题加载失败,已回退原版: ${error instanceof Error
      ? error.message
      : String(error)}`)
  }
}

/** 拉取 ~/.sigma/themes 自定义主题列表;目录缺失/读取失败只是没有可选项,不打扰 */
export async function refreshUserThemes(): Promise<void> {
  try {
    state.userThemes = await sigma().listUserThemes()
  }
  catch {
    // 忽略:仅影响标题栏自定义分组
  }
}

/** 启动恢复样式主题(main.ts 挂载前调用):预设同步注入免闪烁,自定义异步补挂 */
export function initThemeStyle(): void {
  const saved = localStorage.getItem(THEME_STYLE_KEY)
  const preset = saved
    ? presetThemeOf(saved)
    : undefined
  if (saved && preset) {
    state.themeStyle = saved
    mountThemeStyle(sanitizeThemeCss(preset.css).css)
  }
  else if (saved) {
    void setThemeStyle(saved)
  }
  void refreshUserThemes()
}

/** 切换侧边栏显隐(收起后聊天区占满整行) */
export function toggleSidebar(): void {
  state.sidebarVisible = !state.sidebarVisible
}

/** 切换右侧工具栏显隐(标签状态保留在全局 state,不随显隐销毁) */
export function toggleToolbar(): void {
  state.toolbarVisible = !state.toolbarVisible
  // 收起时必须退出全屏,否则对话列和左栏仍被隐藏,整页看起来空白
  if (!state.toolbarVisible)
    state.toolbarFullscreen = false
}

/** 切换右侧工具栏全屏(标签状态保留,退出全屏后原样恢复) */
export function toggleToolbarFullscreen(): void {
  state.toolbarFullscreen = !state.toolbarFullscreen
  if (state.toolbarFullscreen)
    state.toolbarVisible = true
}

let toolbarTabSeq = 1

/** 右侧工具栏最多同时打开的标签数,超出后销毁最早打开的 */
const MAX_TOOLBAR_TABS = 2

/**
 * 标签数量封顶:从最早打开的标签开始销毁,直到不超过上限。
 * 永远保留当前激活的标签(新建的标签就是激活项,不会被误删)。
 * 三处新建标签(newToolbarTab/openToolbarFile/showToolbarDiff)统一走这里。
 */
function enforceToolbarTabLimit(): void {
  while (state.toolbarTabs.length > MAX_TOOLBAR_TABS) {
    const index = state.toolbarTabs.findIndex(tab => tab.id !== state.toolbarActiveTabId)
    if (index < 0)
      break
    state.toolbarTabs.splice(index, 1)
  }
}

/** 当前激活的工具栏标签(激活 id 失效时回退第一个) */
export const toolbarActiveTab = computed<ToolTab | undefined>(
  () => state.toolbarTabs.find(tab => tab.id === state.toolbarActiveTabId) ?? state.toolbarTabs[0],
)

function toolTabBasename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

/** 新建工具栏标签并激活 */
export function newToolbarTab(): void {
  const id = `tab-${++toolbarTabSeq}`
  state.toolbarTabs.push({ id, label: `新标签页`, kind: 'home' })
  state.toolbarActiveTabId = id
  enforceToolbarTabLimit()
}

export function setToolbarActiveTab(id: string): void {
  state.toolbarActiveTabId = id
}

/**
 * 关闭标签。最后一个标签时不销毁它,只收起工具栏,
 * 这样重新展开仍能回到之前的窗口,也不会出现“先建新标签再销毁旧标签”。
 */
export function closeToolbarTab(id: string): void {
  const index = state.toolbarTabs.findIndex(tab => tab.id === id)
  if (index < 0)
    return
  if (state.toolbarTabs.length === 1) {
    state.toolbarVisible = false
    state.toolbarFullscreen = false
    return
  }
  state.toolbarTabs.splice(index, 1)
  if (state.toolbarActiveTabId === id)
    state.toolbarActiveTabId = state.toolbarTabs[Math.min(index, state.toolbarTabs.length - 1)]!.id
}

/** 把当前标签切到指定功能视图 */
export function showInToolbarTab(kind: ToolTabKind, label: string, payload: Partial<ToolTab> = {}): void {
  const tab = toolbarActiveTab.value
  if (!tab)
    return
  tab.kind = kind
  tab.label = label
  delete tab.changeId
  delete tab.path
  Object.assign(tab, payload)
}

/** 在新标签中打开文件预览 */
export function openToolbarFile(path: string): void {
  const id = `tab-${++toolbarTabSeq}`
  state.toolbarTabs.push({
    id,
    label: toolTabBasename(path) || path,
    kind: 'file',
    path,
  })
  state.toolbarActiveTabId = id
  enforceToolbarTabLimit()
}

/** 在新标签中用内置浏览器打开本地页面;同一页面已打开时直接激活那个标签 */
function openToolbarPage(path: string): void {
  const existing = state.toolbarTabs.find(tab => tab.kind === 'browser' && tab.path === path)
  if (existing) {
    state.toolbarActiveTabId = existing.id
    return
  }
  const id = `tab-${++toolbarTabSeq}`
  state.toolbarTabs.push({
    id,
    label: toolTabBasename(path) || path,
    kind: 'browser',
    path,
  })
  state.toolbarActiveTabId = id
  enforceToolbarTabLimit()
}

/** 打开会话产物:页面走内置浏览器,图片/视频/代码走文件预览 */
export function openToolbarArtifact(path: string): void {
  if (artifactKindOf(path) === 'page')
    openToolbarPage(path)
  else
    openToolbarFile(path)
}

/** 在新标签中打开指定变更的 diff;同一变更已打开时直接激活那个标签 */
export function showToolbarDiff(changeId: string): void {
  const existing = state.toolbarTabs.find(tab => tab.kind === 'diff' && tab.changeId === changeId)
  if (existing) {
    state.toolbarActiveTabId = existing.id
    return
  }
  const change = state.fileChanges.find(item => item.id === changeId)
  const id = `tab-${++toolbarTabSeq}`
  state.toolbarTabs.push({
    id,
    label: change
      ? toolTabBasename(change.path)
      : '变更详情',
    kind: 'diff',
    changeId,
  })
  state.toolbarActiveTabId = id
  enforceToolbarTabLimit()
}

/** 清空当前会话的持久化变更记录(引擎侧同步删除存盘文件) */
export async function clearFileChanges(): Promise<void> {
  const id = currentSessionId()
  fileChangeCache.delete(id)
  for (const key of [
    ...fileChangeToolIds.keys(),
  ]) {
    if (key.startsWith(`${id}:`))
      fileChangeToolIds.delete(key)
  }
  state.fileChanges = []
  try {
    await sigma().clearFileChanges(id)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 对话区请求工具栏展示某个变更的 diff */
export function openToolbarChange(changeId: string): void {
  state.toolbarVisible = true
  state.toolbarChangeRequest = changeId
}

const SIDEBAR_WIDTH_KEY = 'sigma-sidebar-width'
const SIDEBAR_MIN_WIDTH = 180
const SIDEBAR_MAX_WIDTH = 460

function clampSidebarWidth(width: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)))
}

/** 启动时恢复侧边栏宽度(默认 240),越界值夹回区间 */
export function initSidebarWidth(): void {
  const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY))
  if (Number.isFinite(saved) && saved > 0)
    state.sidebarWidth = clampSidebarWidth(saved)
}

/** 拖拽过程中实时改宽度;不动 localStorage,避免每帧写盘 */
export function setSidebarWidth(width: number): void {
  state.sidebarWidth = clampSidebarWidth(width)
}

export function persistSidebarWidth(): void {
  localStorage.setItem(SIDEBAR_WIDTH_KEY, String(state.sidebarWidth))
}

const TOOLBAR_WIDTH_KEY = 'sigma-toolbar-width'
const TOOLBAR_MIN_WIDTH = 200
const TOOLBAR_MAX_WIDTH = 520

function clampToolbarWidth(width: number): number {
  return Math.min(TOOLBAR_MAX_WIDTH, Math.max(TOOLBAR_MIN_WIDTH, Math.round(width)))
}

/** 启动时恢复右侧工具栏宽度(默认 280),越界值夹回区间 */
export function initToolbarWidth(): void {
  const saved = Number(localStorage.getItem(TOOLBAR_WIDTH_KEY))
  if (Number.isFinite(saved) && saved > 0)
    state.toolbarWidth = clampToolbarWidth(saved)
}

/** 拖拽过程中实时改宽度;不动 localStorage,避免每帧写盘 */
export function setToolbarWidth(width: number): void {
  state.toolbarWidth = clampToolbarWidth(width)
}

export function persistToolbarWidth(): void {
  localStorage.setItem(TOOLBAR_WIDTH_KEY, String(state.toolbarWidth))
}

function pushEntry(entry: ChatEntry, view: SessionView = state): void {
  view.entries.push(entry)
}

function pushError(text: string, view: SessionView = state): void {
  pushEntry({ kind: 'error', text }, view)
}

/** 引擎通知/UI 主动通知共用入口:进 notices 队列,同时作为 info/error 条目上屏 */
function pushNotice(level: Notice['level'], text: string, view: SessionView = state): void {
  state.notices.push({ level, text })
  pushEntry({
    kind: level === 'error'
      ? 'error'
      : 'info',
    text,
  }, view)
}

/** 折叠空白并截断到 max 字符 */
function preview(text: string, max = 80): string {
  const s = text.replace(/\s+/g, ' ').trim()
  return s.length > max
    ? `${s.slice(0, max)}…`
    : s
}

function formatDuration(ms: number): string {
  return ms < 1000
    ? `${ms}ms`
    : `${(ms / 1000).toFixed(1)}s`
}

/** 把流式片段落盘为条目:thinking 在前,assistant 在后,顺序不可换 */
function flushStreaming(view: SessionView = state): void {
  const { thinking, text } = view.streaming
  const turn = view.pendingTurn ?? undefined
  if (thinking)
    pushEntry({ kind: 'thinking', text: thinking, turn }, view)
  if (text)
    pushEntry({ kind: 'assistant', text, turn }, view)
  view.streaming.thinking = ''
  view.streaming.text = ''
}

/** 丢弃半截流式片段(中断/错误按契约不保留) */
function discardStreaming(view: SessionView = state): void {
  view.streaming.thinking = ''
  view.streaming.text = ''
  view.activeTool = null
}

/** 消息角色映射到日志条目类型:system 压缩摘要以 info 呈现 */
function entryKindOfRole(role: AgentMessage['role']): 'user' | 'assistant' | 'info' {
  if (role === 'user')
    return 'user'
  if (role === 'system')
    return 'info'
  return 'assistant'
}

/** 把会话消息还原成日志条目:切换/恢复会话后日志区不再是空白;条目带所属轮次 */
function historyToEntries(messages: AgentMessage[], turns: EngineTurn[]): ChatEntry[] {
  const turnOfMessage = new Map<number, number>()
  for (const turn of turns) {
    for (let i = turn.startIndex; i <= turn.endIndex; i++)
      turnOfMessage.set(i, turn.index)
  }
  const entries: ChatEntry[] = []
  const toolNames = new Map<string, string>()
  for (const [mi, message] of messages.entries()) {
    const turn = turnOfMessage.get(mi)
    const withTurn = <T>(entry: T): T & { turn?: number } => ({
      ...entry,
      ...(turn != null
        ? { turn }
        : {}),
    })
    for (const block of message.content) {
      switch (block.type) {
        case 'text':
          entries.push(withTurn({
            kind: entryKindOfRole(message.role),
            text: block.text,
          }))
          break
        case 'thinking':
          entries.push(withTurn({ kind: 'thinking', text: block.text }))
          break
        case 'tool_use':
          toolNames.set(block.id, block.name)
          entries.push(withTurn({
            kind: 'tool',
            name: block.name,
            inputPreview: preview(JSON.stringify(block.input) ?? ''),
          }))
          break
        case 'tool_result':
          entries.push(withTurn({
            kind: 'toolResult',
            name: toolNames.get(block.toolUseId) ?? '工具',
            ok: !block.isError,
            duration: '',
            preview: preview(block.output),
          }))
          break
      }
    }
  }
  return entries
}

/** 按会话内嵌 usage 重算累计用量(撤回/分支后与剩余消息保持一致) */
function sumMessageUsage(messages: AgentMessage[]): { inputTokens: number, outputTokens: number } {
  const totals = { inputTokens: 0, outputTokens: 0 }
  for (const message of messages) {
    if (message.role === 'assistant' && message.usage) {
      totals.inputTokens += message.usage.inputTokens
      totals.outputTokens += message.usage.outputTokens
    }
  }
  return totals
}

/** 从引擎拉取指定会话的完整历史,写入对应视图(当前会话走 state) */
async function loadHistory(sessionId?: string): Promise<void> {
  const id = sessionId ?? currentSessionId()
  const view = viewOf(id)
  // 装载期间的实时事件(新回合)优先:已有进行中轮次就不再用磁盘历史覆盖
  const liveTurn = view.pendingTurn
  try {
    const [messages, turns] = await Promise.all([
      sigma().history(id),
      sigma().listTurns(id),
    ])
    if (liveTurn != null)
      return
    view.entries = historyToEntries(messages, turns)
    view.turns = turns
    view.totals = sumMessageUsage(messages)
    view.pendingTurn = null
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error), view)
  }
}

/** 刷新轮次列表(锚点大纲栏);辅助功能,失败不打扰主流程 */
async function refreshTurns(sessionId?: string): Promise<void> {
  const id = sessionId ?? currentSessionId()
  try {
    viewOf(id).turns = await sigma().listTurns(id)
  }
  catch {
    // 锚点数据滞后一拍无妨
  }
}

/** 跨会话检索:只认最后一次请求的结果,避免快速输入时旧结果覆盖新结果 */
let searchSeq = 0

export async function searchAcrossSessions(query: string): Promise<void> {
  const q = query.trim()
  const seq = ++searchSeq
  if (!q) {
    state.searchResults = []
    return
  }
  try {
    const hits = await sigma().searchSessions(q)
    // 当前会话的命中已经由日志区过滤展示,这里只留其他会话,避免重复
    const others = hits.filter(hit => hit.sessionId !== currentSessionId())
    if (seq === searchSeq)
      state.searchResults = others
  }
  catch (error) {
    if (seq === searchSeq)
      state.searchResults = []
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 点搜索结果:跳到那个会话(历史由 session-changed 分支重新装载) */
export async function openSearchHit(hit: SessionSearchHit): Promise<void> {
  state.searchQuery = ''
  state.searchResults = []
  await resumeSession(hit.sessionId)
}

async function refreshSnapshot(sessionId?: string): Promise<void> {
  state.snapshot = await sigma().snapshot(sessionId)
}

export async function refreshSessions(): Promise<void> {
  try {
    state.sessions = await sigma().listSessions()
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

async function loadModels(): Promise<void> {
  try {
    state.models = await sigma().getModels()
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 拉取模型入口档案列表 */
export async function loadProfiles(): Promise<void> {
  try {
    state.profiles = await sigma().listModelProfiles()
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 保存入口档案;启用中的入口同步兜底模型到引擎。返回是否成功 */
export async function saveProfile(profile: ModelProfile): Promise<boolean> {
  try {
    await sigma().saveModelProfile(profile)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return false
  }
  if (profile.id === state.profiles?.activeProfileId && profile.fallbackModel) {
    try {
      await sigma().setFallbackModel(profile.fallbackModel)
    }
    catch (error) {
      pushError(error instanceof Error
        ? error.message
        : String(error))
    }
  }
  await loadProfiles()
  return true
}

export async function removeProfile(id: string): Promise<void> {
  try {
    await sigma().removeModelProfile(id)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  await loadProfiles()
}

/** 启用入口并刷新档案/模型/快照 */
export async function activateProfile(id: string, modelId?: string): Promise<void> {
  try {
    await sigma().activateModelProfile(id, modelId)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  await Promise.all([
    loadProfiles(),
    loadModels(),
    refreshSnapshot(),
  ])
}

/** 一键获取网关模型列表;失败抛错,由调用方展示行内错误 */
export async function fetchModels(input: { baseURL: string, apiKey: string, fullURL?: boolean, authField?: AuthField }): Promise<string[]> {
  return await sigma().fetchProviderModels(input)
}

/** 把一个 agent 增量事件写入其所属会话的视图 */
function applyAgentEvent(e: AgentEvent, view: SessionView, sessionId: string): void {
  const turn = view.pendingTurn ?? undefined
  switch (e.type) {
    case 'text_delta':
      view.streaming.text += e.text
      break
    case 'thinking_delta':
      view.streaming.thinking += e.text
      break
    case 'tool_use':
      flushStreaming(view)
      view.activeTool = e.name
      pushEntry({
        kind: 'tool',
        name: e.name,
        inputPreview: preview(JSON.stringify(e.input) ?? ''),
        turn,
        toolUseId: e.id,
      }, view)
      break
    case 'tool_result': {
      view.activeTool = null
      const changeId = fileChangeToolIds.get(toolChangeKey(sessionId, e.toolUseId))
        ?? changesOf(sessionId).find(item => item.toolUseId === e.toolUseId)?.id
      pushEntry({
        kind: 'toolResult',
        name: e.name,
        ok: !e.isError,
        duration: formatDuration(e.durationMs),
        preview: preview(e.preview ?? ''),
        turn,
        toolUseId: e.toolUseId,
        ...(changeId
          ? { changeId }
          : {}),
      }, view)
      break
    }
    case 'usage':
      view.totals.inputTokens += e.usage.inputTokens
      view.totals.outputTokens += e.usage.outputTokens
      break
    case 'message_stop':
      flushStreaming(view)
      break
  }
}

/** 切换当前显示视图:缓存旧会话、恢复目标会话;后台 runner 不受影响 */
function focusView(sessionId: string): void {
  if (activeSessionId && activeSessionId !== sessionId) {
    cacheCurrentView()
    // 待发送附件属于上一个会话的缓存目录:切会话时丢弃并删缓存
    const pending = state.attachments
    state.attachments = []
    for (const a of pending) {
      if (a.cached)
        void sigma().removeAttachment(a.path).catch(() => {})
    }
  }
  activeSessionId = sessionId
  restoreView(sessionId)
  // 切回空闲会话:队列里还有没发完的,继续按序发送
  flushQueuedHead(sessionId)
  // 立刻切到目标会话的缓存,避免异步装载期间还显示上一个会话的变更记录
  state.fileChanges = [
    ...changesOf(sessionId),
  ]
  // 步骤时间线同样按会话切:后台会话的计划不该显示在当前对话上
  state.pipeline = sessionViews.get(sessionId)?.pipeline ?? null
  state.verdict = sessionViews.get(sessionId)?.verdict ?? null
  // 变更记录按会话取:命中缓存零开销,未命中从引擎装载
  void restoreFileChanges(sessionId)
  disarmRemoveSession()
  void refreshSnapshot()
  void refreshSessions()
  // 无缓存(首次打开)时装载历史;有缓存则直接显示(含未完成输出)
  if (!sessionViews.has(sessionId)) {
    void loadHistory(sessionId).then(() => {
      void refreshTurns(sessionId)
    })
  }
}

/** file-change 事件:按文件聚合入会话缓存(引擎侧同步落盘);当前会话即时刷新视图 */
function handleFileChange(event: Extract<EngineEvent, { type: 'file-change' }>): void {
  const list = changesOf(event.sessionId)
  const record = mergeFileChange(list, event.sessionId, event.toolUseId, event.change, event.at)
  // 同文件多次编辑对应多个 toolUseId,都指向这一条文件记录
  fileChangeToolIds.set(toolChangeKey(event.sessionId, event.toolUseId), record.id)
  if (list.length > FILE_CHANGES_CAP)
    list.length = FILE_CHANGES_CAP
  // 当前会话即时刷新视图;后台会话只进缓存,切回时可见
  if (event.sessionId === currentSessionId())
    state.fileChanges = [...list]
}

/** 与具体消息流无关的全局事件:通知、会话列表元数据、会话切换 */
function applyGlobalEvent(event: EngineEvent): boolean {
  switch (event.type) {
    case 'notice':
      // 全局通知进当前显示的会话日志
      pushNotice(event.level, event.text)
      return true
    case 'running-sessions':
      state.runningSessionIds = event.sessionIds
      return true
    case 'focus-changed':
      focusView(event.sessionId)
      return true
    case 'session-changed': {
      // 元数据更新(标题/消息数/token)。首条消息生成标题也走这里,
      // 可能属于后台会话,不能据此切换当前视图;切换由 focus-changed 负责。
      const id = event.sessionId
      if (id === currentSessionId() && state.snapshot) {
        state.snapshot.sessionId = id
        state.snapshot.title = event.title
        state.snapshot.messageCount = event.messageCount
        state.snapshot.contextTokens = event.contextTokens
      }
      void refreshSessions()
      return true
    }
    default:
      return false
  }
}

/** user 消息上屏:运行中注入并入当前轮次(不开新轮次),普通消息开新轮次 */
function pushUserEntry(view: SessionView, text: string, injected?: boolean): void {
  if (injected) {
    pushEntry({ kind: 'user', text, turn: view.pendingTurn ?? undefined }, view)
    return
  }
  view.pendingTurn = view.turns.length + 1
  pushEntry({ kind: 'user', text, turn: view.pendingTurn }, view)
}

function handleEvent(event: EngineEvent): void {
  if (applyGlobalEvent(event))
    return
  switch (event.type) {
    case 'user-message': {
      pushUserEntry(viewOf(event.sessionId), event.text, event.injected)
      break
    }
    case 'agent-event':
      applyAgentEvent(event.event, viewOf(event.sessionId), event.sessionId)
      break
    case 'file-change':
      handleFileChange(event)
      break
    case 'turn-end': {
      const view = viewOf(event.sessionId)
      const s = event.summary
      pushEntry({
        kind: 'summary',
        text: `迭代 ${s.iterations} 轮 · in ${s.usage.inputTokens} / out ${s.usage.outputTokens} · 累计 in ${view.totals.inputTokens} / out ${view.totals.outputTokens}${s.autoCompacted ? ' · 已压缩上下文' : ''}`,
      }, view)
      void refreshTurns(event.sessionId)
      if (event.sessionId === currentSessionId())
        void refreshSnapshot()
      void refreshSessions()
      break
    }
    case 'turn-error': {
      const view = viewOf(event.sessionId)
      discardStreaming(view)
      pushError(event.message, view)
      if (event.auth === true)
        state.setupNeeded = true
      // 中断也会留下无回复的轮次,锚点列表同步一拍
      void refreshTurns(event.sessionId)
      break
    }
    case 'busy': {
      const view = viewOf(event.sessionId)
      view.busy = event.busy
      if (!event.busy) {
        discardStreaming(view)
        // 回合已结束仍未答复的权限/选择弹窗视为过期(abort 会 cancelAll)
        view.permission = null
        view.choice = null
        // 上一轮任务结束:按排队顺序续发下一条(仅当前显示会话)
        flushQueuedHead(event.sessionId)
      }
      break
    }
    case 'permission-request':
      viewOf(event.sessionId).permission = { requestId: event.requestId, request: event.request }
      break
    case 'choice-request':
      viewOf(event.sessionId).choice = { requestId: event.requestId, request: event.request }
      break
    case 'grant-request':
      state.grant = { requestId: event.requestId, detail: event.detail }
      break
    case 'pipeline': {
      // 流水线快照:当前会话即时刷新步骤面板,后台会话只进缓存
      const view = viewOf(event.sessionId)
      view.pipeline = event.plan
      if (event.sessionId === currentSessionId())
        state.pipeline = event.plan
      break
    }
    case 'turn-verdict': {
      // 诉求比对结论:缺项/偏差/未验证要在界面上留着,不能被下一轮回合冲掉
      const view = viewOf(event.sessionId)
      view.verdict = event.verdict
      if (event.sessionId === currentSessionId())
        state.verdict = event.verdict
      break
    }
    case 'escalate': {
      // 模型确认不了:进通知流,当前会话里必须看得见
      const count = event.verdict.missing.length + event.verdict.deviations.length + event.verdict.unverified.length
      pushNotice('warn', `有 ${count} 条结论模型无法自行确认,已标在步骤面板,请你判断`)
      break
    }
  }
}

let connected = false

/** 订阅引擎事件流,应用启动时调用一次 */
function connectEvents(): void {
  if (connected)
    return
  connected = true
  sigma().onEngineEvent(handleEvent)
}

/** 从引擎读取当前权限模式(bootstrap 一次,后续经 setPermissionMode 同步) */
async function loadPermissionMode(): Promise<void> {
  try {
    state.permissionMode = await sigma().getPermissionMode()
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 启动:拉快照/模型/会话列表;凭证未配置则自动弹设置 */
export async function bootstrap(): Promise<void> {
  connectEvents()
  await refreshSnapshot()
  // 以引擎当前会话作为初始显示视图,并装载其历史
  activeSessionId = state.snapshot?.sessionId ?? ''
  await loadHistory(activeSessionId)
  await restoreFileChanges(activeSessionId)
  await Promise.all([
    runningSessions(),
    loadModels(),
    refreshSessions(),
    loadProfiles(),
    loadPermissionMode(),
    loadGroupMeta(),
  ])
  if (state.snapshot && !state.snapshot.authConfigured)
    state.credentialsDialogVisible = true
}

/** 拉取引擎侧正在运行的会话列表(启动同步 + 事件驱动之外的兜底) */
async function runningSessions(): Promise<void> {
  try {
    state.runningSessionIds = await sigma().runningSessions()
  }
  catch {
    // 运行列表仅用于侧栏标记,失败不影响主流程
  }
}

/** 把附件拼成文本块追加在输入之后:文本附件带 fenced code block,二进制只附路径 */
function composeMessage(text: string): string {
  if (state.attachments.length === 0)
    return text
  let payload = text
  for (const a of state.attachments) {
    const label = `[附件 ${a.isImage ? '图片' : '文件'} ${a.name} (${a.path})${a.truncated ? ' · 已截断' : ''}]`
    payload += a.binary
      ? `\n\n${label}\n(二进制内容已保存到会话附件目录)`
      : `\n\n${label}\n\`\`\`\n${a.content}\n\`\`\``
  }
  return payload
}

/** 排队消息:busy 时入队,上一轮结束后按发送顺序自动续跑 */
export interface QueuedMessage {
  id: string
  /** 组装后的最终 payload(附件已并入);编辑、注入、删除回填都用它 */
  text: string
  createdAt: number
}

let queueSeq = 0

/** busy 时入队:附件此刻并入 payload,输入框与附件区随即清空 */
function enqueueMessage(text: string): void {
  const view = viewOf(currentSessionId())
  const payload = composeMessage(text)
  view.messageQueue.push({
    id: `q-${++queueSeq}`,
    text: payload,
    createdAt: Date.now(),
  })
  state.input = ''
  state.attachments = []
  pushEntry({ kind: 'info', text: '已加入队列,当前任务完成后按顺序自动发送' }, view)
}

/** 发送单条排队消息(队列项已是最终 payload,不再走 composeMessage) */
async function sendQueuedItem(sessionId: string, item: QueuedMessage): Promise<void> {
  const view = viewOf(sessionId)
  try {
    const result = await sigma().send(item.text)
    // 全局并发已满:放回队首,等下一轮 busy=false 或切回会话时重试
    if (!result.ok && result.limitReached) {
      view.messageQueue.unshift(item)
      pushNotice('warn', `排队消息暂缓:${result.error}`)
    }
  }
  catch (error) {
    view.messageQueue.unshift(item)
    pushError(error instanceof Error
      ? error.message
      : String(error), view)
  }
}

/** 回合结束后续发队头;只处理当前显示会话,后台会话切回时再发 */
function flushQueuedHead(sessionId: string): void {
  if (sessionId !== currentSessionId())
    return
  const view = viewOf(sessionId)
  if (view.busy)
    return
  const item = view.messageQueue.shift()
  if (item)
    void sendQueuedItem(sessionId, item)
}

/** 编辑排队消息文本;清成空白视为删除该项 */
export function updateQueuedText(id: string, text: string): void {
  const item = state.messageQueue.find(q => q.id === id)
  if (!item)
    return
  const trimmed = text.trim()
  if (!trimmed) {
    const index = state.messageQueue.indexOf(item)
    if (index >= 0)
      state.messageQueue.splice(index, 1)
    return
  }
  item.text = text.trim()
}

/** 删除排队消息:内容回填输入框,已有草稿时换行拼接不丢失 */
export function removeQueued(id: string): void {
  const index = state.messageQueue.findIndex(q => q.id === id)
  if (index < 0)
    return
  const [item] = state.messageQueue.splice(index, 1)
  if (!item)
    return
  state.input = state.input.trim()
    ? `${state.input}\n\n${item.text}`
    : item.text
}

/** 拖拽重排:把 fromIndex 的项移动到 toIndex */
export function reorderQueued(from: number, to: number): void {
  if (from === to || from < 0 || to < 0)
    return
  if (from >= state.messageQueue.length || to >= state.messageQueue.length)
    return
  const [item] = state.messageQueue.splice(from, 1)
  if (!item)
    return
  state.messageQueue.splice(to, 0, item)
}

/** 立即发送:busy 时注入运行中的会话(不中断当前任务),空闲时直接发送 */
export async function injectQueued(id: string): Promise<void> {
  const sessionId = currentSessionId()
  const item = state.messageQueue.find(q => q.id === id)
  if (!item)
    return
  try {
    if (state.busy) {
      const result = await sigma().inject(item.text, sessionId)
      if (!result.ok) {
        pushNotice('warn', `注入失败:${result.error}`)
        return
      }
    }
    else {
      const result = await sigma().send(item.text)
      if (!result.ok && result.limitReached) {
        pushNotice('warn', `发送失败:${result.error}`)
        return
      }
    }
    const index = state.messageQueue.findIndex(q => q.id === id)
    if (index >= 0)
      state.messageQueue.splice(index, 1)
  }
  catch (error) {
    pushNotice('warn', `发送失败:${error instanceof Error
      ? error.message
      : String(error)}`)
  }
}

/** 发送输入:有附件时组装最终 payload,发送开始即清空附件与输入框 */
export async function sendMessage(text: string): Promise<void> {
  if (!text.trim() && state.attachments.length === 0)
    return
  // 正在执行:消息不丢,入队等上一轮结束后按序自动发送
  // (斜杠命令同样排队:压缩/切模型不能与进行中的回合并发改会话状态)
  if (state.busy) {
    enqueueMessage(text)
    return
  }
  // 斜杠命令不进模型上下文:本地执行,输出经引擎 notice 上屏
  if (/^\/[a-z][\w-]*(?:\s|$)/i.test(text.trim())) {
    state.input = ''
    await runCommand(text.trim())
    return
  }
  const payload = composeMessage(text)
  const attachments = state.attachments
  state.input = ''
  try {
    const result = await sigma().send(payload)
    // 达到并发上限:引擎已发 notice,把输入与附件还给用户,避免内容丢失
    if (!result.ok && result.limitReached) {
      state.input = text
      state.attachments = attachments
    }
    else {
      state.attachments = []
    }
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
  void refreshSnapshot()
}

/** 中断指定会话的回合(默认当前显示会话);中断后台会话不影响其他会话 */
export async function abortSession(sessionId?: string, mode: InterruptMode = 'pause'): Promise<void> {
  const id = sessionId ?? currentSessionId()
  try {
    await sigma().abort(id, mode)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 从断点续跑当前会话;断点过期时引擎会拒绝并说明差异,这里只负责提示 */
export async function resumeSessionTurn(): Promise<void> {
  try {
    const result = await sigma().resumeFromCheckpoint()
    if (!result.ok && result.stale)
      pushNotice('warn', `断点无法直接续跑:${result.error}`)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 执行斜杠命令;命令输出经引擎 notice 事件上屏,无需额外处理 */
export async function runCommand(raw: string): Promise<void> {
  try {
    const { handled } = await sigma().runCommand(raw)
    if (!handled)
      pushNotice('info', `未识别的命令:${raw}`)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 弹出文件选择器并把选中文件读为附件;单个读取失败不影响其余 */
export async function addAttachments(): Promise<void> {
  let picked: PickedFile[]
  try {
    picked = await sigma().pickFiles()
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  for (const file of picked) {
    try {
      state.attachments.push(await sigma().readFileContent(file.path))
    }
    catch (error) {
      pushError(`读取附件失败:${error instanceof Error
        ? error.message
        : String(error)}`)
    }
  }
}

/** 把剪贴板里的文件/图片保存到当前会话的附件目录,再作为待发送附件显示 */
export async function addPastedFiles(files: File[]): Promise<void> {
  for (const file of files) {
    try {
      const data = await fileToBase64(file)
      const saved = await sigma().saveAttachment({
        name: file.name,
        mimeType: file.type,
        data,
      })
      state.attachments.push({
        path: saved.path,
        name: saved.name,
        content: saved.content,
        truncated: saved.truncated,
        binary: saved.binary,
        isImage: saved.isImage,
        cached: true,
        ...(saved.preview
          ? { preview: saved.preview }
          : {}),
      })
    }
    catch (error) {
      pushError(`保存附件失败:${error instanceof Error
        ? error.message
        : String(error)}`)
    }
  }
}

/** File → base64(分块拼接,避免大图触发参数上限) */
async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const CHUNK = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += CHUNK)
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  return btoa(binary)
}

export function removeAttachment(path: string): void {
  const target = state.attachments.find(a => a.path === path)
  state.attachments = state.attachments.filter(a => a.path !== path)
  if (target?.cached)
    void sigma().removeAttachment(path).catch(() => {})
}

/** 切换权限模式:引擎侧会发 notice,这里同步本地状态并刷新快照 */
export async function setPermissionMode(mode: PermissionMode): Promise<void> {
  if (mode === 'allow') {
    // 全自动只开在用户确认之后:这里只发起申请,不先改本地状态
    try {
      await sigma().setPermissionMode(mode)
    }
    catch (error) {
      pushError(error instanceof Error
        ? error.message
        : String(error))
    }
    return
  }
  try {
    await sigma().setPermissionMode(mode)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  state.permissionMode = mode
  pushNotice('info', `权限模式:${PERMISSION_MODE_LABELS[mode]}`)
  void refreshSnapshot()
}

/** 切换工作目录:引擎侧重建会话与工具面,快照需刷新以拿到新 cwd */
async function setWorkingDirectory(dir: string): Promise<void> {
  try {
    await sigma().setWorkingDirectory(dir)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  void refreshSnapshot()
}

/** 弹出目录选择器并把选中目录设为工作目录;取消则不动作 */
export async function addWorkingDirectory(): Promise<void> {
  let dir: string | null
  try {
    dir = await sigma().pickDirectory()
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  if (!dir)
    return
  await setWorkingDirectory(dir)
}

export async function abort(): Promise<void> {
  await sigma().abort()
}

export async function newSession(cwd?: string | null): Promise<void> {
  try {
    await sigma().newSession(cwd)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  await refreshSessions()
  void refreshSnapshot()
}

/** 新建组:选一个工作目录 → 该目录下起一个新会话(不动当前会话的归属) */
export async function newGroup(): Promise<void> {
  let dir: string | null
  try {
    dir = await sigma().pickDirectory()
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  if (!dir)
    return
  await newSession(dir)
}

/** 在资源管理器里定位凭证文件(按用户配置的路径;文件不存在则打开其所在目录) */
export async function openCredentialsFolder(): Promise<void> {
  try {
    await sigma().showCredentialsFolder()
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 选一个已有的 credentials.json 并切换过去;校验失败由引擎报错 */
export async function chooseCredentialsPath(): Promise<void> {
  let path: string | null
  try {
    path = await sigma().pickCredentialsFile()
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  if (!path)
    return
  try {
    await sigma().setCredentialsPath(path)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  pushNotice('info', `凭证文件位置已改为 ${path}`)
  void refreshSnapshot()
}

export async function resumeSession(id: string): Promise<void> {
  try {
    await sigma().resumeSession(id)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 轮次撤销:引擎回滚该轮的文件修改并从会话中删除该轮消息;会话与其余轮次保留 */
export async function rewindTurn(index: number): Promise<void> {
  const id = currentSessionId()
  try {
    await sigma().rewindToTurn(index)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  // 会话保留但内容已变:丢弃该会话的视图与变更缓存,强制从引擎重载日志与 diff 列表
  sessionViews.delete(id)
  fileChangeCache.delete(id)
  for (const key of [
    ...fileChangeToolIds.keys(),
  ]) {
    if (key.startsWith(`${id}:`))
      fileChangeToolIds.delete(key)
  }
  await refreshSessions()
  await loadHistory(id)
  void refreshTurns(id)
  await refreshSnapshot()
  void restoreFileChanges(id)
}

/** 从某轮签出分支:引擎仅保留该轮及之后对话,之前记忆压缩为摘要并截断,随后切换过去 */
export async function forkFromTurn(index: number): Promise<void> {
  try {
    await sigma().forkFromTurn(index)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  // 引擎切换会话发 session-changed + focus-changed(不同 id)自动重载日志,这里补齐侧栏列表
  await refreshSessions()
  await refreshSnapshot()
}

/** 会话删除按钮进入待确认状态 */
export function armRemoveSession(id: string): void {
  state.armedRemoveSessionId = id
}

export function disarmRemoveSession(): void {
  state.armedRemoveSessionId = null
}

/** 删除会话(引擎侧删当前会话会自动重置并发 session-changed) */
export async function removeSession(id: string): Promise<void> {
  try {
    await sigma().removeSession(id)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  // 会话已删,其变更记录缓存一并丢弃(引擎侧存盘文件同步删除)
  fileChangeCache.delete(id)
  disarmRemoveSession()
  await refreshSessions()
}

const COLLAPSED_KEY = 'sigma-collapsed-groups'

/** 启动时恢复收起的组 */
export function initCollapsedGroups(): void {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as unknown
    if (Array.isArray(raw))
      state.collapsedGroups = raw.filter((key): key is string => typeof key === 'string')
  }
  catch {
    state.collapsedGroups = []
  }
}

export function isGroupCollapsed(cwd: string): boolean {
  return state.collapsedGroups.includes(cwd)
}

/** 展开/收起一个组,写 localStorage */
export function toggleGroupCollapsed(cwd: string): void {
  state.collapsedGroups = isGroupCollapsed(cwd)
    ? state.collapsedGroups.filter(key => key !== cwd)
    : [...state.collapsedGroups, cwd]
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(state.collapsedGroups))
  }
  catch {
    // 隐私模式等写不进去时不影响功能
  }
}

/** 组元数据(名字/置顶)统一走引擎写 config.json;null 表示清除 */
async function applyGroupMeta(cwd: string, meta: GroupMeta | null): Promise<boolean> {
  try {
    state.groupMeta = await sigma().setGroupMeta(cwd, meta)
    return true
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return false
  }
}

async function loadGroupMeta(): Promise<void> {
  try {
    state.groupMeta = await sigma().getGroupMeta()
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 改组名(空串恢复目录名),置顶状态保留 */
export async function renameGroup(cwd: string, name: string): Promise<void> {
  const current = state.groupMeta[cwd]
  const trimmed = name.trim()
  await applyGroupMeta(cwd, {
    ...(trimmed
      ? { name: trimmed }
      : {}),
    ...(current?.pinnedAt
      ? { pinnedAt: current.pinnedAt }
      : {}),
  })
}

/** 置顶 / 取消置顶,组名保留 */
export async function toggleGroupPinned(cwd: string): Promise<void> {
  const current = state.groupMeta[cwd]
  const name = current?.name
  if (current?.pinnedAt) {
    await applyGroupMeta(cwd, name
      ? { name }
      : null)
    return
  }
  await applyGroupMeta(cwd, {
    ...(name
      ? { name }
      : {}),
    pinnedAt: Date.now(),
  })
}

/** 在资源管理器打开该组的工作目录 */
export async function openGroupFolder(cwd: string): Promise<void> {
  if (!cwd) {
    pushError('该组没有记录工作目录')
    return
  }
  try {
    await sigma().openPath(cwd)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
  }
}

/** 删除整组:删掉组内所有会话文件(含当前会话时引擎会重置),并清掉组名/置顶 */
export async function removeGroup(cwd: string): Promise<void> {
  const ids = state.sessions
    .filter(s => (s.cwd ?? '') === cwd)
    .map(s => s.id)
  for (const id of ids) {
    try {
      await sigma().removeSession(id)
      fileChangeCache.delete(id)
    }
    catch (error) {
      pushError(error instanceof Error
        ? error.message
        : String(error))
      return
    }
  }
  disarmRemoveSession()
  await applyGroupMeta(cwd, null)
  await refreshSessions()
  void refreshSnapshot()
}

/** 切换模型:入口模型连入口(地址/令牌/客户端)一起启用,自由模型只改 modelId */
export async function switchModel(option: ModelOption): Promise<void> {
  try {
    if (option.providerId)
      await sigma().activateModelProfile(option.providerId, option.id)
    else
      await sigma().switchModel(option.id)
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  // 引擎可能同时切换了入口(地址/令牌),档案也要一起刷新
  await Promise.all([
    loadProfiles(),
    loadModels(),
    refreshSnapshot(),
  ])
}

export async function saveCredentials(authToken: string, baseURL: string): Promise<void> {
  try {
    await sigma().saveCredentials({
      ...(authToken
        ? { authToken }
        : {}),
      ...(baseURL
        ? { baseURL }
        : {}),
    })
  }
  catch (error) {
    pushError(error instanceof Error
      ? error.message
      : String(error))
    return
  }
  state.credentialsDialogVisible = false
  state.setupNeeded = false
  await refreshSnapshot()
}

export function resolvePermission(id: string, allow: boolean): void {
  state.permission = null
  sigma().resolvePermission(id, allow)
}

/** 答复多方案选择:选项 / 其他自定义 / 取消,由用户显式点选才回填引擎 */
export function resolveChoice(id: string, decision: ChoiceDecision): void {
  state.choice = null
  sigma().resolveChoice(id, decision)
}

/** 答复全自动授权申请:同意后引擎才切到 allow,并带 30 分钟有效期 */
export function resolveAutoModeGrant(id: string, allow: boolean, ttlMinutes?: number): void {
  if (state.grant?.requestId === id)
    state.grant = null
  sigma().resolveAutoModeGrant(id, allow, ttlMinutes)
  if (allow) {
    state.permissionMode = 'allow'
    pushNotice('warn', `全自动已开启(${ttlMinutes ?? 30} 分钟有效);不可逆操作仍需逐次确认`)
  }
  else {
    pushNotice('info', '已拒绝全自动,权限模式保持不变')
  }
  void refreshSnapshot()
}
