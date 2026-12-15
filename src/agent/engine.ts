import type { CommandContext } from '../commands'
import type { ModelProfile } from '../config/store'
import type { TurnDeps } from '../core/loop'
import type { AgentMessage, FileChange, TurnSummary } from '../core/types'
import type { SigmaCredentials } from '../credentials/store'
import type { AutoModeGrant } from '../governance/types'
import type { ModelClient } from '../model/types'
import type { PermissionMode, PermissionRequest } from '../permissions/types'
import type { Session } from '../session/types'
import type { ToolContext, ToolSpec } from '../tools/types'
import type {
  AgentEngine,
  AgentEngineOptions,
  EngineEvent,
  EngineSnapshot,
  FileChangeRecord,
  ModelListInfo,
} from './types'
// @env node
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { COMMANDS, findCommand, parseCommand } from '../commands'
import { DEFAULT_MAX_INPUT_TOKENS, DEFAULT_MAX_MESSAGES, ModelSummarizer } from '../compaction'
import { HeuristicSummarizer } from '../compaction/heuristic'
import { DEFAULT_MODEL_CANDIDATES, loadConfig, saveConfig } from '../config/store'
import { runTurn } from '../core/loop'
import { UsageTracker } from '../core/usage'
import { loadCredentials, saveCredentials as writeCredentialsFile } from '../credentials/store'
import { atomicWriteFile } from '../fs/atomic'
import { FileAuditSink } from '../governance/audit'
import { createGate, isGrantActive } from '../governance/gate'
import { connectMcpServer, parseMcpConfig } from '../mcp/client'
import { FileMemoryStore } from '../memory/store'
import { AnthropicClient, DEFAULT_MAX_TOKENS, DEFAULT_MODEL } from '../model/anthropic'
import { buildSystemPrompt, gitBranch } from '../prompts/build'
import { SYSTEM_PROMPT } from '../prompts/system'
import { compressTitle, estimateTokens, listSessions, loadSessionFile, removeSessionById, saveSession, searchSessions } from '../session/store'
import { computeTurns, findTurn } from '../session/turns'
import { createSession } from '../session/types'
import { createAgentTool } from '../subagent/agent-tool'
import { bashTool } from '../tools/bash'
import { echoTool } from '../tools/echo'
import { editFileTool } from '../tools/edit-file'
import { globTool } from '../tools/glob'
import { grepTool } from '../tools/grep'
import { createMemoryReadTool } from '../tools/memory-read'
import { createMemorySearchTool } from '../tools/memory-search'
import { nodeReplTool } from '../tools/node-repl'
import { readFileTool } from '../tools/read-file'
import { ToolRegistry } from '../tools/registry'
import { todoListTool, todoWriteTool } from '../tools/todo'
import { createToolSearchTool } from '../tools/tool-search'
import { webFetchTool } from '../tools/web-fetch'
import { webSearchTool } from '../tools/web-search'
import { writeFileTool } from '../tools/write-file'
import { mergeFileChange } from './file-changes'
import { MAX_CONCURRENT_SESSIONS } from './types'

const CREDENTIALS_EXAMPLE_HINT = '{ "authToken": "<令牌>", "baseURL": "https://open.bigmodel.cn/api/anthropic" }'

/** 每个会话最多保留的变更记录数(超出丢弃最旧的) */
const MAX_FILE_CHANGES_PER_SESSION = 200

/** 全自动授权默认有效期(分钟);到期自动降级为一事一问 */
const DEFAULT_GRANT_TTL_MINUTES = 30

const COMMAND_NAMES = COMMANDS.map(c => `/${c.name}${c.aliases?.length
  ? `(${c.aliases.map(a => `/${a}`).join(' ')})`
  : ''}`)

const CORE_TOOLS: ToolSpec[] = [
  echoTool,
  readFileTool,
  writeFileTool,
  editFileTool,
  globTool,
  grepTool,
  bashTool,
  webFetchTool,
] as ToolSpec[]

const DEFERRED_TOOLS: ToolSpec[] = [
  webSearchTool,
  todoListTool,
  todoWriteTool,
  nodeReplTool,
] as ToolSpec[]

/** 从工具 meta 中安全提取文件变更;字段不全时忽略,避免 UI 拿到脏数据 */
function fileChangeFromMeta(meta?: Record<string, unknown>): FileChange | null {
  const raw = meta?.change
  if (!raw || typeof raw !== 'object')
    return null
  const change = raw as Partial<FileChange>
  if (typeof change.path !== 'string' || typeof change.before !== 'string' || typeof change.after !== 'string')
    return null
  if (change.status !== 'created' && change.status !== 'modified' && change.status !== 'deleted')
    return null
  return {
    path: change.path,
    before: change.before,
    after: change.after,
    status: change.status,
  }
}

/** 权限询问桥:引擎发出 permission-request 事件,宿主经 resolvePermission 回填 */
class EnginePermissionPrompter {
  private pending = new Map<string, (allow: boolean) => void>()

  constructor(private readonly emit: (event: EngineEvent) => void, private readonly sessionId: string) {}

  confirm(requestId: string, request: PermissionRequest): Promise<boolean> {
    return new Promise((resolve) => {
      this.pending.set(requestId, resolve)
      this.emit({
        type: 'permission-request',
        sessionId: this.sessionId,
        requestId,
        request,
      })
    })
  }

  resolve(requestId: string, allow: boolean): void {
    const pending = this.pending.get(requestId)
    if (!pending)
      return
    this.pending.delete(requestId)
    pending(allow)
  }

  cancelAll(): void {
    for (const [id, resolve] of this.pending) {
      this.pending.delete(id)
      resolve(false)
    }
  }
}

/**
 * 单个会话的运行时:独占 session/用量账本/工具上下文/中断信号/deps。
 * 多个 runner 并行时各自 emit 带 sessionId 的事件,渲染层据此路由到对应视图。
 */
interface SessionRunner {
  id: string
  session: Session
  tracker: UsageTracker
  context: ToolContext
  controller: AbortController | null
  permissioner: EnginePermissionPrompter
  deps: TurnDeps
}

/**
 * 确定工厂启动时的活动会话:优先恢复最近一次有内容的会话,
 * 让对话历史与变更记录在重启后接续;没有可恢复的会话或恢复失败时新建。
 */
async function ensureInitialRunner(params: {
  sessionsDir: string
  currentCwd: string
  openRunner: (id: string) => Promise<SessionRunner>
  applyCwd: (dir: string) => Promise<void>
  makeRunner: (session: Session) => SessionRunner
  notify: (text: string) => void
}): Promise<SessionRunner> {
  const { sessionsDir, currentCwd, openRunner, applyCwd, makeRunner, notify } = params
  try {
    const sessions = await listSessions(sessionsDir)
    const latest = sessions.find(s => s.messageCount > 0)
    if (latest) {
      const restored = await openRunner(latest.id)
      // 会话归属目录与当前目录不同时切回去,与侧栏点击该会话的行为一致
      if (restored.session.cwd && resolve(restored.session.cwd) !== currentCwd) {
        try {
          await applyCwd(restored.session.cwd)
        }
        catch {
          notify(`会话目录不可用:${restored.session.cwd},仍按当前目录继续`)
        }
      }
      return restored
    }
  }
  catch {
    // 恢复失败(文件缺失/损坏):落到下方新建会话
  }
  return makeRunner(createSession(currentCwd))
}

/**
 * 引擎工厂:完成一次性 IO(提示词组装/凭证与配置加载/git 快照)后返回同步接口。
 * 工厂期间产生的 notice 会先缓冲,首次 onEvent 时补发给订阅者。
 */
export async function createAgentEngine(options: AgentEngineOptions = {}): Promise<AgentEngine> {
  const sessionsDir = options.sessionsDir ?? join(homedir(), '.sigma', 'sessions')
  const configPath = options.configPath ?? join(homedir(), '.sigma', 'config.json')
  /** 变更记录持久化目录:每个会话一个 JSON 文件(sessionsDir 的同级 changes) */
  const changesDir = options.changesDir ?? resolve(sessionsDir, '..', 'changes')
  /** 记忆归档目录(压缩前原文落在 memory/<sessionId>/NNNN-full.json) */
  const memoryDir = options.memoryDir ?? resolve(sessionsDir, '..', 'memory')
  /** 审计目录(权限/授权/移交/模式切换 append-only) */
  const auditDir = options.auditDir ?? resolve(sessionsDir, '..')

  const { config, warning: configWarning } = await loadConfig(configPath)
  // 凭证位置可由用户在设置里改,存 config.json;旧配置没有该字段就走默认
  let credentialsPath = options.credentialsPath ?? config.credentialsPath ?? join(homedir(), '.sigma', 'credentials.json')
  let currentCwd = options.cwd ?? config.cwd ?? process.cwd()
  let credentials: SigmaCredentials | null
  let credentialsWarning: string | undefined
  try {
    const loaded = await loadCredentials(credentialsPath)
    credentials = loaded.credentials
    credentialsWarning = loaded.warning
  }
  catch (err) {
    credentials = null
    credentialsWarning = err instanceof Error
      ? err.message
      : String(err)
  }
  const model = config.model ?? DEFAULT_MODEL

  const listeners = new Set<(event: EngineEvent) => void>()
  let hasListeners = false
  const buffered: EngineEvent[] = []
  const emit = (event: EngineEvent): void => {
    if (!hasListeners) {
      buffered.push(event)
      return
    }
    for (const listener of listeners)
      listener(event)
  }

  /** 内存缓存:sessionId -> 变更记录(新的在前);磁盘文件为持久层 */
  const changeLogs = new Map<string, FileChangeRecord[]>()

  /** 审计:append-only,写失败只提示不阻塞 */
  const audit = new FileAuditSink(auditDir, (error) => {
    emit({
      type: 'notice',
      text: `[审计写入失败] ${error instanceof Error
        ? error.message
        : String(error)}`,
      level: 'warn',
    })
  })

  /**
   * 全自动授权:默认没有。只有 UI 二次确认(resolveAutoModeGrant)才会产生;
   * 过期即失效,失效后 allow 模式自动退化为一事一问。
   */
  let autoGrant: AutoModeGrant | null = null
  let mode: PermissionMode = config.permissionMode ?? 'workspaceWrite'
  const grantWaiters = new Map<string, (allow: boolean) => void>()

  const grantActive = (tool: string): boolean => isGrantActive(autoGrant, tool)

  /** 变更记录读写串行链:避免并发装载/追加互相覆盖缓存 */
  let changeLogChain: Promise<unknown> = Promise.resolve()
  function queueChangeLog<T>(task: () => Promise<T>): Promise<T> {
    const next = changeLogChain.then(task, task)
    changeLogChain = next.then(() => undefined, () => undefined)
    return next
  }

  const changeLogFileOf = (sessionId: string): string => join(changesDir, `${sessionId}.json`)

  /** 从磁盘装载某会话的变更记录(缺失/损坏视为空;进程内缓存复用) */
  async function loadChangeLog(sessionId: string): Promise<FileChangeRecord[]> {
    const cached = changeLogs.get(sessionId)
    if (cached)
      return cached
    let records: FileChangeRecord[] = []
    try {
      const parsed = JSON.parse(await readFile(changeLogFileOf(sessionId), 'utf8')) as unknown
      if (Array.isArray(parsed)) {
        records = parsed.filter((item): item is FileChangeRecord =>
          item != null
          && typeof item === 'object'
          && typeof (item as FileChangeRecord).id === 'string'
          && typeof (item as FileChangeRecord).path === 'string'
          && typeof (item as FileChangeRecord).before === 'string'
          && typeof (item as FileChangeRecord).after === 'string'
          && typeof (item as FileChangeRecord).at === 'number',
        )
      }
    }
    catch {
      // 文件不存在或损坏:按空列表处理,不阻塞事件流
    }
    changeLogs.set(sessionId, records)
    return records
  }

  /** 写盘;失败只发警告,不抛错影响回合 */
  async function writeChangeLog(sessionId: string, records: FileChangeRecord[]): Promise<void> {
    try {
      await mkdir(changesDir, { recursive: true })
      await writeFile(changeLogFileOf(sessionId), JSON.stringify(records), 'utf8')
    }
    catch (err) {
      emit({ type: 'notice', text: `[变更记录保存失败] ${err instanceof Error
        ? err.message
        : String(err)}`, level: 'warn' })
    }
  }

  /** 记录一次文件变更:按文件聚合进缓存并落盘(新的在前,超出上限丢最旧) */
  async function appendFileChange(sessionId: string, toolUseId: string, change: FileChange, at: number): Promise<void> {
    const records = await loadChangeLog(sessionId)
    mergeFileChange(records, sessionId, toolUseId, change, at)
    if (records.length > MAX_FILE_CHANGES_PER_SESSION)
      records.length = MAX_FILE_CHANGES_PER_SESSION
    await writeChangeLog(sessionId, records)
  }

  /**
   * 会话撤回时回滚该会话留下的全部文件修改:
   * 新建的文件直接删除;修改/删除的文件按记录的 before 写回原始内容。
   * 变更记录随会话一并清除(排在写入链尾部,避免尚未落盘的记录把文件写回来)。
   */
  async function rollbackSessionChanges(sessionId: string): Promise<{ reverted: number, failures: string[] }> {
    const records = await queueChangeLog(() => loadChangeLog(sessionId))
    let reverted = 0
    const failures: string[] = []
    for (const record of records) {
      try {
        if (record.status === 'created') {
          await rm(record.path, { force: true })
        }
        else {
          await atomicWriteFile(record.path, record.before)
        }
        reverted++
      }
      catch (err) {
        failures.push(`${record.path}: ${err instanceof Error
          ? err.message
          : String(err)}`)
      }
    }
    await queueChangeLog(async () => {
      changeLogs.delete(sessionId)
      await rm(changeLogFileOf(sessionId), { force: true }).catch(() => {})
    })
    return { reverted, failures }
  }

  const getActiveProfile = (): ModelProfile | undefined =>
    (config.providers ?? []).find(p => p.id === config.activeProviderId)

  const clientRef: { current: ModelClient } = {
    current: options.modelClient ?? (getActiveProfile()
      ? new AnthropicClient({
          authToken: getActiveProfile()?.apiKey,
          baseURL: getActiveProfile()?.baseURL,
        })
      : new AnthropicClient({
          ...(credentials?.apiKey
            ? { apiKey: credentials.apiKey }
            : {}),
          ...(credentials?.authToken
            ? { authToken: credentials.authToken }
            : {}),
          ...(credentials?.baseURL
            ? { baseURL: credentials.baseURL }
            : {}),
        })),
  }
  let authConfigured = credentials !== null || !!getActiveProfile()

  const registry = new ToolRegistry()

  // 各会话 runner:key 为 sessionId。activeId 指向当前查看的会话。
  const runners = new Map<string, SessionRunner>()
  let activeId = ''

  for (const tool of options.toolSpecs ?? CORE_TOOLS)
    registry.register(tool)
  for (const tool of options.deferredToolSpecs ?? DEFERRED_TOOLS)
    registry.register(tool, { deferred: true })
  registry.register(createAgentTool({
    getClient: () => clientRef.current,
    getModelId: () => runners.get(activeId)?.deps.modelId ?? model,
    parentRegistry: registry,
    maxTokens: DEFAULT_MAX_TOKENS,
  }))
  registry.register(createToolSearchTool(registry))

  /** 记忆层:压缩前原文归档 + 索引检索。工具与压缩共用同一个实例 */
  const memory = new FileMemoryStore(memoryDir)
  registry.register(createMemorySearchTool(memory))
  registry.register(createMemoryReadTool(memory))

  const systemPrompt = `${SYSTEM_PROMPT}\n\n${await buildSystemPrompt({
    cwd: currentCwd,
    toolNames: registry.names(),
  })}`

  async function connectConfiguredMcp(): Promise<void> {
    const file = join(homedir(), '.sigma', 'mcp.json')
    const raw = await readFile(file, 'utf8').catch(() => null)
    if (raw == null)
      return
    let servers: Record<string, { command: string, args?: string[] }>
    try {
      servers = parseMcpConfig(JSON.parse(raw))
    }
    catch (err) {
      emit({ type: 'notice', text: `~/.sigma/mcp.json 解析失败,已忽略 MCP 配置: ${err instanceof Error
        ? err.message
        : String(err)}`, level: 'warn' })
      return
    }
    for (const [name, mcpConfig] of Object.entries(servers)) {
      try {
        const result = await connectMcpServer(name, mcpConfig, registry, { deferred: true })
        emit({ type: 'notice', text: `MCP ${name}: ${result.tools.length} 个工具(延迟载入)`, level: 'info' })
      }
      catch (error) {
        emit({ type: 'notice', text: `MCP ${name} 连接失败,已跳过: ${error instanceof Error
          ? error.message
          : String(error)}`, level: 'warn' })
      }
    }
  }

  await connectConfiguredMcp()

  let branch = await gitBranch(currentCwd)
  if (configWarning)
    emit({ type: 'notice', text: configWarning, level: 'warn' })
  if (credentialsWarning)
    emit({ type: 'notice', text: credentialsWarning, level: 'warn' })

  /** 构造一个会话 runner:独立的 session/tracker/context/deps,事件统一带 sessionId */
  const makeRunner = (session: Session): SessionRunner => {
    const tracker = new UsageTracker()
    const context: ToolContext = { cwd: session.cwd ?? currentCwd, env: {}, signal: undefined }
    const permissioner = new EnginePermissionPrompter(emit, session.id)
    const deps: TurnDeps = {
      model: clientRef.current,
      modelId: model,
      system: systemPrompt,
      maxTokens: DEFAULT_MAX_TOKENS,
      tools: registry,
      permissions: {
        mode,
        requiredFor: name => registry.requiredFor(name),
      },
      usage: tracker,
      context,
      gate: createGate({
        getMode: () => deps.permissions.mode,
        requiredFor: name => registry.requiredFor(name),
        getGrant: () => autoGrant,
        getCwd: () => context.cwd,
      }),
      audit,
      prompter: {
        decide: async (request) => {
          const requestId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
          const allow = await permissioner.confirm(requestId, request)
          return allow
            ? { decision: 'allow' }
            : { decision: 'deny', reason: '用户拒绝' }
        },
      },
      onEvent: (event) => {
        if (event.type === 'tool_result' && !event.isError) {
          const change = fileChangeFromMeta(event.meta)
          if (change) {
            const at = Date.now()
            // 先落盘再发事件;失败内部已转警告,不阻塞
            void queueChangeLog(() => appendFileChange(session.id, event.toolUseId, change, at))
            emit({
              type: 'file-change',
              sessionId: session.id,
              toolUseId: event.toolUseId,
              change,
              at,
            })
          }
        }
        emit({ type: 'agent-event', sessionId: session.id, event })
      },
      autoCompact: {
        maxMessages: DEFAULT_MAX_MESSAGES,
        maxInputTokens: DEFAULT_MAX_INPUT_TOKENS,
        summarizer: new ModelSummarizer(() => clientRef.current, () => deps.modelId),
        memory,
      },
    }
    return {
      id: session.id,
      session,
      tracker,
      context,
      controller: null,
      permissioner,
      deps,
    }
  }

  const depsOfActive = (): TurnDeps | undefined =>
    activeId
      ? runners.get(activeId)?.deps
      : undefined

  const runnerOf = (id?: string): SessionRunner => {
    const target = id ?? activeId
    const runner = runners.get(target)
    if (!runner)
      throw new Error(`找不到会话 ${target}`)
    return runner
  }

  /** 当前正在运行的会话 id 列表(controller 非空即视为在跑) */
  const runningIds = (): string[] =>
    [
      ...runners.values(),
    ].filter(r => r.controller != null).map(r => r.id)

  const emitRunningSessions = (): void => {
    emit({
      type: 'running-sessions',
      sessionIds: runningIds(),
    })
  }

  const persistRunner = async (runner: SessionRunner): Promise<void> => {
    // 已删除的会话不再写盘:删除只是 abort 运行中回合,回合收尾仍会走到这里,
    // 不拦截会把刚删掉的会话文件写回(表现为"删了又复活")
    if (runners.get(runner.id) !== runner)
      return
    try {
      await saveSession(runner.session, sessionsDir)
    }
    catch (err) {
      emit({ type: 'notice', text: `[会话保存失败] ${err instanceof Error
        ? err.message
        : String(err)}`, level: 'warn' })
    }
  }

  /**
   * 用新会话完整替换某个 runner 的会话内容。
   * 必须先删掉旧字段:createSession / 恢复的旧会话都可能不带 title,
   * 直接 Object.assign 只覆盖已存在的 key,会让上一个会话的 title 残留。
   */
  const replaceSession = (runner: SessionRunner, next: Session): void => {
    for (const key of Object.keys(runner.session))
      Reflect.deleteProperty(runner.session, key)
    Object.assign(runner.session, next)
    runner.context.cwd = runner.session.cwd ?? currentCwd
  }

  const resetRunner = (runner: SessionRunner): void => {
    replaceSession(runner, createSession(runner.context.cwd))
    runner.tracker.reset()
  }

  /** 结构性改动(撤回/分支)与流式写入互斥:该会话回合进行中一律拒绝 */
  const ensureIdle = (runner: SessionRunner): void => {
    if (runner.controller)
      throw new Error('回合进行中,请等待完成或先中断再操作')
  }

  /** 撤回/分叉后按剩余消息重建用量账本(usage 内嵌在 assistant 消息上) */
  const rebuildTracker = (runner: SessionRunner): void => {
    runner.tracker.reset()
    for (const message of runner.session.messages) {
      if (message.role === 'assistant' && message.usage)
        runner.tracker.add(message.usage)
    }
  }

  /** 切换工作目录:工具相对路径/写限制/git 快照/系统提示词全部跟随,并持久化到配置 */
  const applyCwd = async (dir: string): Promise<void> => {
    const resolved = resolve(dir)
    const info = await stat(resolved).catch(() => null)
    if (!info || !info.isDirectory())
      throw new Error(`不是有效目录: ${resolved}`)

    currentCwd = resolved
    branch = await gitBranch(resolved)
    config.cwd = resolved
    await saveConfig({ ...config }, configPath)
  }

  const emitSessionChanged = (runner: SessionRunner): void => {
    emit({
      type: 'session-changed',
      sessionId: runner.session.id,
      messageCount: runner.session.messages.length,
      contextTokens: estimateTokens(runner.session.messages),
      ...(runner.session.title
        ? { title: runner.session.title }
        : {}),
    })
  }

  const emitFocusChanged = (): void => {
    emit({ type: 'focus-changed', sessionId: activeId })
  }

  /** 应用权限模式:同步所有 runner + 落审计 + 通知(唯一改 mode 的入口) */
  function applyMode(next: PermissionMode, why: string): void {
    mode = next
    for (const runner of runners.values())
      runner.deps.permissions.mode = next
    void audit.record({
      ts: new Date().toISOString(),
      kind: 'mode',
      mode: next,
      decision: 'allow',
    })
    emit({ type: 'notice', text: `权限模式已切换:${next}(${why};下一回合生效)`, level: 'info' })
  }

  /**
   * 申请全自动授权:发 grant-request 给 UI,等用户二次确认。
   * 未确认前不做任何模式变更:全自动只有用户能开。
   */
  function requestAutoGrant(reason: string, ttlMinutes: number = DEFAULT_GRANT_TTL_MINUTES): Promise<boolean> {
    const requestId = `grant-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    emit({
      type: 'grant-request',
      sessionId: activeId,
      requestId,
      detail: {
        reason,
        tools: [],
        ttlMinutes,
        excluded: '不可逆操作(递归删除、强推、改历史、对外发布)仍然逐次确认或移交给你',
      },
    })
    return new Promise((resolve) => {
      grantWaiters.set(requestId, resolve)
    })
  }

  /** 把会话文件恢复成一个 runner 并登记;已在运行中的会话直接复用其内存态 */
  const openRunner = async (id: string): Promise<SessionRunner> => {
    const existing = runners.get(id)
    if (existing)
      return existing
    const sessions = await listSessions(sessionsDir)
    const target = sessions.find(s => s.id === id)
    if (!target)
      throw new Error(`找不到会话 ${id}`)
    const restored = await loadSessionFile(target.file)
    const runner = makeRunner(restored)
    runners.set(id, runner)
    return runner
  }

  /**
   * 签出分支时压缩切点之前的会话记忆:
   * 先归档原文(失败即中止,不销毁记忆),再压成摘要;模型摘要失败时降级为启发式摘要。
   */
  async function compressForkPrefix(params: {
    forkId: string
    sourceId: string
    turnIndex: number
    prior: AgentMessage[]
    runner: SessionRunner
  }): Promise<string> {
    const { forkId, sourceId, turnIndex, prior, runner } = params
    const segment = await memory.archive({
      sessionId: forkId,
      messages: prior,
      from: 0,
      to: prior.length,
    })
    let summary: string
    try {
      const summarizer = runner.deps.autoCompact?.summarizer ?? new HeuristicSummarizer()
      summary = await summarizer.summarize(prior, segment)
    }
    catch {
      summary = await new HeuristicSummarizer().summarize(prior, segment)
    }
    void memory.saveSummary(segment, summary).catch(() => {})
    return [
      `本会话签出自原会话 ${sourceId.slice(0, 8)} 的第 ${turnIndex} 轮;此前 ${prior.length} 条消息已被压缩归档(归档指针 \`${segment.id}\`,消息 [${segment.from}, ${segment.to}) 原文完整保存)。`,
      '需要细节时用 memory_search 检索、memory_read 按指针取回原文;不要凭印象补全。',
      '',
      '此前对话摘要:',
      '',
      summary,
    ].join('\n')
  }

  const engine: AgentEngine = {
    cwd: currentCwd,
    snapshot(sessionId?: string): EngineSnapshot {
      const runner = runnerOf(sessionId)
      return {
        cwd: currentCwd,
        sessionId: runner.id,
        ...(runner.session.title
          ? { title: runner.session.title }
          : {}),
        messageCount: runner.session.messages.length,
        contextTokens: estimateTokens(runner.session.messages),
        model: depsOfActive()?.modelId ?? model,
        mode: runner.deps.permissions.mode,
        branch,
        credentialSource: authConfigured ? 'credentials.json' : '未配置',
        credentialsPath,
        authConfigured,
        models: [
          ...(config.models ?? DEFAULT_MODEL_CANDIDATES),
        ],
        toolCount: registry.names().length - 1,
        deferredCount: registry.names().filter(n => registry.isDeferred(n)).length,
      }
    },
    onEvent(listener) {
      listeners.add(listener)
      if (!hasListeners) {
        hasListeners = true
        for (const bufferedEvent of buffered)
          listener(bufferedEvent)
        buffered.length = 0
      }
      return () => listeners.delete(listener)
    },
    async sendMessage(text) {
      const runner = runnerOf()
      // 同一会话同时只允许一个回合;不同会话可并行
      if (runner.controller)
        return { ok: false, error: '当前会话正在回复中,请等待完成或先中断' }
      // 全局并发上限:达到上限时拒绝新会话发起,但不影响已在运行的会话
      if (runningIds().length >= MAX_CONCURRENT_SESSIONS) {
        const message = `最多同时进行 ${MAX_CONCURRENT_SESSIONS} 个会话,请等待或中断一个后再发起`
        emit({ type: 'notice', text: message, level: 'warn' })
        return { ok: false, error: message, limitReached: true }
      }

      emit({ type: 'user-message', sessionId: runner.id, text })
      // 首条用户消息压缩生成默认会话标题
      if (!runner.session.title) {
        runner.session.title = compressTitle(text)
        emitSessionChanged(runner)
      }
      const activeController = new AbortController()
      runner.controller = activeController
      runner.context.signal = activeController.signal
      emit({ type: 'busy', sessionId: runner.id, busy: true })
      emitRunningSessions()
      const baseLength = runner.session.messages.length
      const originalModel = runner.deps.modelId

      const runOnce = async (): Promise<TurnSummary> => {
        const summary = await runTurn(runner.session, text, runner.deps)
        emit({ type: 'turn-end', sessionId: runner.id, summary })
        return summary
      }

      try {
        let summary: TurnSummary
        try {
          summary = await runOnce()
          return { ok: true, summary }
        }
        catch (firstError) {
          if (activeController.signal.aborted) {
            emit({ type: 'notice', text: '已中断;本轮未完成的回复已丢弃', level: 'info' })
            return { ok: false, error: '已中断', aborted: true }
          }
          const message = firstError instanceof Error
            ? firstError.message
            : String(firstError)
          const auth = /auth|api key|credentials|401/i.test(message)

          // 默认兜底模型:非认证/非中断失败时,回滚本轮半截内容并自动重试一次
          const fallback = getActiveProfile()?.fallbackModel
          if (!auth && fallback && fallback !== runner.deps.modelId) {
            emit({ type: 'notice', text: `主模型失败(${message.slice(0, 120)}),使用兜底模型 ${fallback} 重试`, level: 'warn' })
            runner.session.messages.splice(baseLength)
            runner.deps.modelId = fallback
            try {
              summary = await runOnce()
              return { ok: true, summary }
            }
            finally {
              runner.deps.modelId = originalModel
            }
          }

          emit({
            type: 'turn-error',
            sessionId: runner.id,
            message,
            auth,
          })
          if (auth) {
            emit({ type: 'notice', text: `认证失败:请在 ~/.sigma/credentials.json 写入 ${CREDENTIALS_EXAMPLE_HINT}`, level: 'warn' })
          }
          return { ok: false, error: message, auth }
        }
      }
      finally {
        runner.controller = null
        runner.context.signal = undefined
        emit({ type: 'busy', sessionId: runner.id, busy: false })
        emitRunningSessions()
        await persistRunner(runner)
      }
    },
    abort(sessionId?: string) {
      const runner = runners.get(sessionId ?? activeId)
      if (!runner?.controller)
        return
      runner.controller.abort()
      runner.permissioner.cancelAll()
    },
    runningSessions: () => runningIds(),
    async newSession(cwd) {
      // 新组:先切目录,新会话才归属该目录;不影响其他正在运行的会话
      if (cwd && resolve(cwd) !== currentCwd)
        await applyCwd(cwd)
      const runner = makeRunner(createSession(currentCwd))
      runners.set(runner.id, runner)
      activeId = runner.id
      emitSessionChanged(runner)
      emitFocusChanged()
      // 立即落盘:侧栏按工作目录分组,没有文件就不会出现新组
      await persistRunner(runner)
    },
    async runCommand(raw) {
      const runner = runnerOf()
      const parsed = parseCommand(raw)
      if (!parsed)
        return { handled: false }
      const command = findCommand(parsed.name)
      if (!command) {
        emit({ type: 'notice', text: `未知命令 /${parsed.name};可用:${COMMAND_NAMES.join(' ')}`, level: 'info' })
        return { handled: true }
      }
      const commandContext: CommandContext = {
        session: runner.session,
        tracker: runner.tracker,
        deps: runner.deps,
        print: (t) => {
          emit({ type: 'notice', text: t, level: 'info' })
        },
        exit: () => {
          emit({ type: 'notice', text: '桌面端请直接关闭窗口退出', level: 'info' })
        },
        clear: () => {
          resetRunner(runner)
        },
        resume: async () => {
          emit({ type: 'notice', text: '请在左侧会话列表选择要恢复的会话', level: 'info' })
        },
        login: async () => {
          emit({ type: 'notice', text: '请在右上角设置中配置网关凭证', level: 'info' })
        },
        persistModel: async (id) => {
          await saveConfig({ ...config, model: id }, configPath)
        },
        persistModelList: async (models) => {
          await saveConfig({ ...config, models }, configPath)
        },
        modelCandidates: [
          ...(config.models ?? DEFAULT_MODEL_CANDIDATES),
        ],
        requestAutoMode: async () => {
          const allowed = await requestAutoGrant('用户通过 /permissions allow 申请')
          if (allowed)
            applyMode('allow', '已获用户二次确认')
        },
      }
      await command.run(commandContext, parsed.args)
      emitSessionChanged(runner)
      return { handled: true }
    },
    getPermissionMode: () => depsOfActive()?.permissions.mode ?? mode,
    setPermissionMode(next) {
      if (next === 'allow') {
        if (grantActive('*'))
          return
        void requestAutoGrant('切换到完全放行模式').then((allowed) => {
          if (allowed)
            applyMode('allow', '已获用户二次确认')
          else
            emit({ type: 'notice', text: '已取消:未确认全自动授权,权限模式保持不变', level: 'info' })
        })
        return
      }
      // 离开全自动:授权立即回收,不允许残留放行
      autoGrant = null
      applyMode(next, '用户切换')
    },
    resolveAutoModeGrant(requestId, allow, ttlMinutes) {
      const resolve = grantWaiters.get(requestId)
      if (!resolve)
        return
      grantWaiters.delete(requestId)
      if (allow) {
        const ttl = ttlMinutes ?? DEFAULT_GRANT_TTL_MINUTES
        autoGrant = {
          scope: 'session',
          expiresAt: new Date(Date.now() + ttl * 60_000).toISOString(),
          grantedBy: 'ui-confirm',
          reason: '用户二次确认',
        }
        void audit.record({
          ts: new Date().toISOString(),
          kind: 'grant',
          decision: 'allow',
          mode: 'allow',
        })
        emit({ type: 'notice', text: `全自动已开启,${ttl} 分钟内有效;不可逆操作仍需逐次确认`, level: 'warn' })
      }
      else {
        void audit.record({
          ts: new Date().toISOString(),
          kind: 'grant',
          decision: 'reject',
        })
      }
      resolve(allow)
    },
    async setWorkingDirectory(dir) {
      await applyCwd(dir)
      const runner = runnerOf()
      // 工作目录即会话分组:当前会话跟随切到新组
      runner.session.cwd = currentCwd
      runner.context.cwd = currentCwd
      emitSessionChanged(runner)
      emit({ type: 'notice', text: `工作目录已切换:${currentCwd}`, level: 'info' })
    },
    async resumeSession(id) {
      // 切会话不中断原会话;已在运行中的直接保留内存态,切回即见原输出
      const runner = await openRunner(id)
      // 会话归属目录与会话绑定:分组即工作目录,恢复时切回去继续
      if (runner.session.cwd && resolve(runner.session.cwd) !== currentCwd) {
        try {
          await applyCwd(runner.session.cwd)
          emit({ type: 'notice', text: `已切回会话目录:${currentCwd}`, level: 'info' })
        }
        catch {
          emit({ type: 'notice', text: `会话目录不可用:${runner.session.cwd},仍按当前目录继续`, level: 'warn' })
        }
      }
      activeId = id
      emitSessionChanged(runner)
      emitFocusChanged()
    },
    async removeSession(id) {
      const removed = await removeSessionById(id, sessionsDir)
      // 磁盘上没有文件 ≠ 删不掉:回合进行中的会话尚未落盘(persistRunner 在回合收尾才执行),
      // 此刻内存里仍有 runner,必须照常走删除流程;否则回合结束后又会把文件写回来
      const victim = runners.get(id)
      if (!removed && !victim) {
        emit({ type: 'notice', text: `会话 ${id.slice(0, 8)} 不存在或已删除`, level: 'warn' })
        return
      }
      // 删除正在运行的会话:先中断并回收其 runner
      if (victim?.controller) {
        victim.controller.abort()
        victim.permissioner.cancelAll()
      }
      runners.delete(id)
      // 变更记录随会话一并清除,避免残留已删会话的 diff
      changeLogs.delete(id)
      await rm(changeLogFileOf(id), { force: true }).catch(() => {})
      const wasActive = id === activeId
      if (wasActive) {
        // 重置一个内存态空会话作为新的活动会话,但不落盘:
        // 落盘会让侧栏立刻冒出新的空会话,而它此刻又是活动会话,
        // 再删又会再生成一个,表现为"新会话永远删不掉"。
        // 空会话在用户真正发出消息后才随 sendMessage 落盘、进入列表。
        const runner = makeRunner(createSession(currentCwd))
        runners.set(runner.id, runner)
        activeId = runner.id
        emitSessionChanged(runner)
        emitFocusChanged()
      }
      emitRunningSessions()
      emit({ type: 'notice', text: `会话 ${id.slice(0, 8)} 已删除${wasActive
        ? '(当前会话已重置)'
        : ''}`, level: 'info' })
    },
    listSessions: () => listSessions(sessionsDir),
    history: (sessionId?: string) => runnerOf(sessionId).session.messages,
    listTurns: (sessionId?: string) => computeTurns(runnerOf(sessionId).session.messages),
    async rewindToTurn(index) {
      const runner = runnerOf()
      ensureIdle(runner)
      // 校验轮次存在,避免陈旧 UI 触发误撤回;撤回语义是整个会话
      findTurn(computeTurns(runner.session.messages), index)
      const id = runner.id
      const { reverted, failures } = await rollbackSessionChanges(id)
      // 删除本次会话:会话文件、内存 runner 与变更记录一并移除,活动会话重置为未落盘的新会话
      runners.delete(id)
      runner.permissioner.cancelAll()
      await removeSessionById(id, sessionsDir)
      const freshRunner = makeRunner(createSession(currentCwd))
      runners.set(freshRunner.id, freshRunner)
      activeId = freshRunner.id
      emitSessionChanged(freshRunner)
      emitFocusChanged()
      emitRunningSessions()
      if (failures.length > 0) {
        emit({
          type: 'notice',
          text: `已删除会话 ${id.slice(0, 8)},但以下文件回滚失败: ${failures.join('; ')}`,
          level: 'warn',
        })
      }
      else {
        emit({ type: 'notice', text: `已撤回会话 ${id.slice(0, 8)}:回滚 ${reverted} 个文件的修改并删除会话`, level: 'info' })
      }
    },
    async forkFromTurn(index) {
      const runner = runnerOf()
      ensureIdle(runner)
      const turn = findTurn(computeTurns(runner.session.messages), index)
      const sourceId = runner.id
      const prior = runner.session.messages.slice(0, turn.startIndex)
      const kept = structuredClone(runner.session.messages.slice(turn.startIndex))
      // 中断留下的无回复用户消息不算完整轮次,签出前裁掉,避免下回合出现连续 user 消息
      while (kept.length > 0) {
        const last = kept.at(-1)!
        if (last.role !== 'user' || last.content.some(b => b.type === 'tool_result'))
          break
        kept.pop()
      }
      const fork = createSession(currentCwd)
      if (prior.length > 0) {
        const summary = await compressForkPrefix({
          forkId: fork.id,
          sourceId,
          turnIndex: turn.index,
          prior,
          runner,
        })
        fork.messages = [
          {
            role: 'system',
            content: [
              { type: 'text', text: summary },
            ],
          },
          ...kept,
        ]
      }
      else {
        fork.messages = kept
      }
      fork.title = compressTitle(turn.userText)
      await saveSession(fork, sessionsDir)
      const forkRunner = makeRunner(fork)
      runners.set(fork.id, forkRunner)
      activeId = fork.id
      rebuildTracker(forkRunner)
      emitSessionChanged(forkRunner)
      emitFocusChanged()
      emitRunningSessions()
      emit({
        type: 'notice',
        text: `已从第 ${index} 轮签出分支会话 ${fork.id.slice(0, 8)}(保留本轮及之后对话,此前 ${prior.length} 条消息已压缩归档)`,
        level: 'info',
      })
    },
    searchSessions: query => searchSessions(query, sessionsDir),
    listFileChanges: (sessionId?) =>
      queueChangeLog(async () => [
        ...(await loadChangeLog(sessionId ?? activeId)),
      ]),
    clearFileChanges: (sessionId?) => queueChangeLog(async () => {
      const id = sessionId ?? activeId
      changeLogs.delete(id)
      await rm(changeLogFileOf(id), { force: true }).catch(() => {})
    }),
    getModels(): ModelListInfo {
      return {
        current: depsOfActive()?.modelId ?? model,
        models: [
          ...(config.models ?? DEFAULT_MODEL_CANDIDATES),
        ],
      }
    },
    async addModel(id) {
      const models = config.models ?? [...DEFAULT_MODEL_CANDIDATES]
      if (!models.includes(id))
        models.push(id)
      config.models = models
      await saveConfig({ ...config, models }, configPath)
      emit({ type: 'notice', text: `模型 ${id} 已加入列表`, level: 'info' })
    },
    async removeModel(id) {
      const models = (config.models ?? [...DEFAULT_MODEL_CANDIDATES]).filter(m => m !== id)
      config.models = models
      await saveConfig({ ...config, models }, configPath)
      emit({ type: 'notice', text: `模型 ${id} 已移除${depsOfActive()?.modelId === id
        ? '(当前模型不受影响)'
        : ''}`, level: 'info' })
    },
    async switchModel(id) {
      for (const runner of runners.values())
        runner.deps.modelId = id
      const models = config.models ?? DEFAULT_MODEL_CANDIDATES
      if (!models.includes(id)) {
        models.push(id)
        config.models = models
      }
      await saveConfig({ ...config, model: id, models }, configPath)
      emit({ type: 'notice', text: `模型已切换:${id}(下一回合生效)`, level: 'info' })
    },
    listModelProfiles() {
      return {
        profiles: [
          ...(config.providers ?? []),
        ],
        activeProviderId: config.activeProviderId,
        activeModel: depsOfActive()?.modelId ?? model,
      }
    },
    async saveModelProfile(profile) {
      const providers = config.providers ?? []
      const index = providers.findIndex(p => p.id === profile.id)
      if (index >= 0) {
        providers[index] = profile
      }
      else {
        profile.id = profile.id || `mp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        providers.push(profile)
      }
      config.providers = providers
      // 更新的是当前启用入口:重建客户端立即生效(对所有会话 runner)
      if (profile.id === config.activeProviderId) {
        clientRef.current = new AnthropicClient({ authToken: profile.apiKey, baseURL: profile.baseURL })
        for (const runner of runners.values())
          runner.deps.model = clientRef.current
      }
      await saveConfig({ ...config, providers }, configPath)
      emit({ type: 'notice', text: `模型入口「${profile.name}」已保存`, level: 'info' })
    },
    async removeModelProfile(id) {
      const providers = (config.providers ?? []).filter(p => p.id !== id)
      config.providers = providers
      if (config.activeProviderId === id) {
        config.activeProviderId = undefined
        // 回退到 credentials.json 兼容路径
        clientRef.current = new AnthropicClient({
          ...(credentials?.apiKey
            ? { apiKey: credentials.apiKey }
            : {}),
          ...(credentials?.authToken
            ? { authToken: credentials.authToken }
            : {}),
          ...(credentials?.baseURL
            ? { baseURL: credentials.baseURL }
            : {}),
        })
        for (const runner of runners.values())
          runner.deps.model = clientRef.current
        authConfigured = credentials !== null
      }
      await saveConfig({ ...config, providers }, configPath)
      emit({ type: 'notice', text: `模型入口 ${id} 已删除`, level: 'info' })
    },
    async activateModelProfile(id, modelId) {
      const profile = (config.providers ?? []).find(p => p.id === id)
      if (!profile)
        throw new Error(`找不到模型入口 ${id}`)
      config.activeProviderId = id
      clientRef.current = new AnthropicClient({ authToken: profile.apiKey, baseURL: profile.baseURL })
      for (const runner of runners.values())
        runner.deps.model = clientRef.current
      authConfigured = true
      const activeModel = modelId ?? profile.fallbackModel ?? profile.models[0] ?? (depsOfActive()?.modelId ?? model)
      for (const runner of runners.values())
        runner.deps.modelId = activeModel
      // 同步写回 config.model,保证重启后仍以该入口的模型启动,与界面显示一致
      config.model = activeModel
      await saveConfig({ ...config }, configPath)
      emit({ type: 'notice', text: `已启用模型入口「${profile.name}」:${activeModel}`, level: 'info' })
    },
    async fetchProviderModels(input) {
      const url = `${input.baseURL.replace(/\/+$/, '')}/v1/models`
      const response = await fetch(url, {
        headers: {
          'Authorization': `Bearer ${input.apiKey}`,
          'anthropic-version': '2023-06-01',
        },
        signal: AbortSignal.timeout(15000),
      })
      if (!response.ok)
        throw new Error(`获取模型列表失败: HTTP ${response.status}(${url})`)
      const json = await response.json() as { data?: Array<{ id?: string }> }
      const ids = (json.data ?? []).map(m => m.id).filter((id): id is string => typeof id === 'string')
      if (ids.length === 0)
        throw new Error('响应中没有模型列表(网关可能不支持 /v1/models,请手动填写)')
      return ids
    },
    async setFallbackModel(id) {
      const profile = getActiveProfile()
      if (!profile)
        throw new Error('未启用模型入口;先在模型配置页启用一个入口')
      profile.fallbackModel = id
      config.fallbackModel = id
      await saveConfig({ ...config }, configPath)
      emit({ type: 'notice', text: `兜底模型已设为 ${id}`, level: 'info' })
    },
    async saveCredentials(input) {
      const merged: SigmaCredentials = {
        ...credentials,
        ...input,
      }
      await writeCredentialsFile(merged, credentialsPath)
      credentials = merged
      authConfigured = true
      clientRef.current = new AnthropicClient({
        ...(credentials?.apiKey
          ? { apiKey: credentials.apiKey }
          : {}),
        ...(credentials?.authToken
          ? { authToken: credentials.authToken }
          : {}),
        ...(credentials?.baseURL
          ? { baseURL: credentials.baseURL }
          : {}),
      })
      for (const runner of runners.values())
        runner.deps.model = clientRef.current
      emit({ type: 'notice', text: '凭证已保存并生效(credentials.json)', level: 'info' })
    },
    resolvePermission(requestId, allow) {
      // 权限请求广播给所有 runner,只有发起者持有该 requestId
      for (const runner of runners.values())
        runner.permissioner.resolve(requestId, allow)
    },
    getCredentialsPath: () => credentialsPath,
    async setCredentialsPath(path) {
      const resolved = resolve(path)
      const info = await stat(resolved).catch(() => null)
      if (!info?.isFile())
        throw new Error(`找不到凭证文件: ${resolved}`)
      const loaded = await loadCredentials(resolved)
      if (!loaded.credentials)
        throw new Error(loaded.warning ?? `凭证文件不可用: ${resolved}`)

      credentialsPath = resolved
      credentials = loaded.credentials
      config.credentialsPath = resolved
      await saveConfig({ ...config }, configPath)
      authConfigured = credentials !== null || !!getActiveProfile()
      // 启用了模型入口时客户端由入口驱动,这里只换 credentials.json 兼容路径
      if (!getActiveProfile()) {
        clientRef.current = new AnthropicClient({
          ...(credentials.apiKey
            ? { apiKey: credentials.apiKey }
            : {}),
          ...(credentials.authToken
            ? { authToken: credentials.authToken }
            : {}),
          ...(credentials.baseURL
            ? { baseURL: credentials.baseURL }
            : {}),
        })
        for (const runner of runners.values())
          runner.deps.model = clientRef.current
      }
      emit({ type: 'notice', text: `凭证文件已切换:${credentialsPath}`, level: 'info' })
    },
    getGroupMeta: () => ({ ...config.groups }),
    async setGroupMeta(cwd, meta) {
      const groups = { ...config.groups }
      if (meta && ((meta.name && meta.name.trim()) || meta.pinnedAt)) {
        groups[cwd] = {
          ...(meta.name && meta.name.trim()
            ? {
                name: meta.name.trim(),
              }
            : {}),
          ...(meta.pinnedAt
            ? { pinnedAt: meta.pinnedAt }
            : {}),
        }
      }
      else {
        delete groups[cwd]
      }
      config.groups = groups
      await saveConfig({ groups }, configPath)
      return { ...groups }
    },
    persist: () => {
      void Promise.all([
        ...runners.values(),
      ].map(persistRunner))
    },
  }

  // 启动时优先恢复最近一次有内容的会话:对话历史与变更记录都挂在会话名下,
  // 每次启动都新建会话会让用户看到空的变更面板,误以为记录丢失
  const initial = await ensureInitialRunner({
    sessionsDir,
    currentCwd,
    openRunner,
    applyCwd,
    makeRunner,
    notify: text => emit({ type: 'notice', text, level: 'warn' }),
  })
  runners.set(initial.id, initial)
  activeId = initial.id

  return engine
}
