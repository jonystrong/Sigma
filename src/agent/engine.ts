import type { CommandContext } from '../commands'
import type { ModelProfile, SigmaConfig } from '../config/store'
import type { TurnDeps } from '../core/loop'
import type { AgentMessage, FileChange, TurnSummary } from '../core/types'
import type { SigmaCredentials } from '../credentials/store'
import type { AutoModeGrant } from '../governance/types'
import type { ChoiceDecision, ChoiceRequest } from '../interaction/types'
import type { ModelClient } from '../model/types'
import type { PermissionMode, PermissionRequest } from '../permissions/types'
import type { InterruptMode } from '../pipeline/types'
import type { Session } from '../session/types'
import type { ToolContext, ToolSpec } from '../tools/types'
import type { FileChangeOp } from './file-changes'
import type {
  AgentEngine,
  AgentEngineOptions,
  EngineEvent,
  EngineSnapshot,
  FileChangeRecord,
  ModelListInfo,
  SavedAttachment,
  SendMessageResult,
} from './types'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
// @env node
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { COMMANDS, findCommand, parseCommand } from '../commands'
import { DEFAULT_MAX_INPUT_TOKENS, DEFAULT_MAX_MESSAGES, ModelSummarizer } from '../compaction'
import { HeuristicSummarizer } from '../compaction/heuristic'
import { DEFAULT_MODEL_CANDIDATES, loadConfig, saveConfig } from '../config/store'
import { continueTurn, runTurn } from '../core/loop'
import { UsageTracker } from '../core/usage'
import { loadCredentials, saveCredentials as writeCredentialsFile } from '../credentials/store'
import { atomicWriteFile } from '../fs/atomic'
import { FileAuditSink } from '../governance/audit'
import { createGate, isGrantActive } from '../governance/gate'
import { connectMcpServer, parseMcpConfig } from '../mcp/client'
import { FileMemoryStore } from '../memory/store'
import { AnthropicClient, DEFAULT_MAX_TOKENS, DEFAULT_MODEL } from '../model/anthropic'
import { checkResume, FileCheckpointStore } from '../pipeline/checkpoint'
import { TurnController } from '../pipeline/controller'
import { FileTraceSink } from '../pipeline/trace'
import { buildSystemPrompt, gitBranch } from '../prompts/build'
import { SYSTEM_PROMPT } from '../prompts/system'
import { compressTitle, estimateTokens, groupSessionFile, isGroupSessionFile, listSessions, loadSessionFile, migrateSessionsToGroups, removeSessionById, saveSession, saveSessionAt, saveSessionToGroup, searchSessions } from '../session/store'
import { computeTurns, findTurn } from '../session/turns'
import { createSession } from '../session/types'
import { createAgentTool } from '../subagent/agent-tool'
import { askUserTool } from '../tools/ask-user'
import { bashTool } from '../tools/bash'
import { echoTool } from '../tools/echo'
import { editFileTool } from '../tools/edit-file'
import { findCapabilityTool } from '../tools/find-capability'
import { globTool } from '../tools/glob'
import { grepTool } from '../tools/grep'
import { locatePathTool } from '../tools/locate-path'
import { createMemoryReadTool } from '../tools/memory-read'
import { createMemorySearchTool } from '../tools/memory-search'
import { nodeReplTool } from '../tools/node-repl'
import { planWriteTool } from '../tools/plan-write'
import { readFileTool } from '../tools/read-file'
import { ToolRegistry } from '../tools/registry'
import { todoListTool, todoWriteTool } from '../tools/todo'
import { createToolSearchTool } from '../tools/tool-search'
import { verifyStepTool } from '../tools/verify-step'
import { verifyTurnTool } from '../tools/verify-turn'
import { webFetchTool } from '../tools/web-fetch'
import { webSearchTool } from '../tools/web-search'
import { writeFileTool } from '../tools/write-file'
import { collectToolUseIds, mergeFileChange } from './file-changes'
import { MAX_CONCURRENT_SESSIONS } from './types'

const CREDENTIALS_EXAMPLE_HINT = '{ "authToken": "<令牌>", "baseURL": "https://open.bigmodel.cn/api/anthropic" }'

/** 每个会话最多保留的变更记录数(超出丢弃最旧的) */
const MAX_FILE_CHANGES_PER_SESSION = 200
/** 每会话保留的单次编辑操作上限(分支继承与回滚需要逐次 before) */
const MAX_CHANGE_OPS_PER_SESSION = 2000

/** 粘贴/上传附件的大小上限与可预览图片上限 */
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
const PREVIEW_ATTACHMENT_BYTES = 2 * 1024 * 1024
const ATTACHMENT_MAX_CHARS = 20000
const ATTACHMENT_TEXT_EXTS = new Set([
  '.txt',
  '.md',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.csv',
  '.tsv',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.vue',
  '.css',
  '.scss',
  '.html',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.c',
  '.h',
  '.cpp',
  '.sh',
  '.bat',
  '.ps1',
  '.sql',
  '.log',
  '.ini',
  '.conf',
  '.env',
])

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

/** 多方案选择桥:引擎发出 choice-request 事件,宿主经 resolveChoice 回填 */
class EngineChoicePrompter {
  private pending = new Map<string, (decision: ChoiceDecision) => void>()

  constructor(private readonly emit: (event: EngineEvent) => void, private readonly sessionId: string) {}

  ask(requestId: string, request: ChoiceRequest): Promise<ChoiceDecision> {
    return new Promise((resolve) => {
      this.pending.set(requestId, resolve)
      this.emit({
        type: 'choice-request',
        sessionId: this.sessionId,
        requestId,
        request,
      })
    })
  }

  resolve(requestId: string, decision: ChoiceDecision): void {
    const pending = this.pending.get(requestId)
    if (!pending)
      return
    this.pending.delete(requestId)
    pending(decision)
  }

  cancelAll(): void {
    for (const [id, resolve] of this.pending) {
      this.pending.delete(id)
      resolve({ kind: 'cancel' })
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
  chooser: EngineChoicePrompter
  deps: TurnDeps
  /** 回合流水线:计划/阶段/断点/trace。跨回合保留,断点续跑要用同一份 */
  pipeline: TurnController
  /** 本次迭代已流出的半截文本(暂停时落进断点,不落进 messages) */
  stream: { buffer: string }
  /** 会话恢复时的来源文件;组目录会话继续写回原目录,新建会话为空(=默认目录) */
  sessionFile?: string
  /** 会话所属工作目录的 git 分支;按会话保存,快照返回自己的而非全局那一个 */
  branch: string
}

/**
 * 确定工厂启动时的活动会话:优先恢复最近一次有内容的会话,
 * 让对话历史与变更记录在重启后接续;没有可恢复的会话或恢复失败时新建。
 */
async function ensureInitialRunner(params: {
  sessionsDir: string
  groupDirs: string[]
  currentCwd: string
  openRunner: (id: string) => Promise<SessionRunner>
  applyCwd: (dir: string) => Promise<void>
  makeRunner: (session: Session) => Promise<SessionRunner>
  notify: (text: string) => void
}): Promise<SessionRunner> {
  const { sessionsDir, groupDirs, currentCwd, openRunner, applyCwd, makeRunner, notify } = params
  try {
    const sessions = await listSessions(sessionsDir, groupDirs)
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
  return await makeRunner(createSession(currentCwd))
}

/**
 * 启动时把默认目录里已有(带 cwd)的会话迁到各自组目录 .sigma/<sessionId>/,
 * 并注册组目录;迁移失败的会话留在原地,下次启动再试。
 */
async function migrateGroupSessions(params: {
  sessionsDir: string
  register: (cwd: string) => Promise<void>
  notify: (text: string) => void
}): Promise<void> {
  const { sessionsDir, register, notify } = params
  const migration = await migrateSessionsToGroups(sessionsDir)
  for (const cwd of migration.cwds)
    await register(cwd)
  if (migration.failures.length > 0)
    notify(migration.failures.join('; '))
}

function activeProfileOf(config: SigmaConfig): ModelProfile | undefined {
  return (config.providers ?? []).find(p => p.id === config.activeProviderId)
}

/** 按入口档案构建客户端:认证字段决定 Bearer / x-api-key,完整 URL 决定路径是否拼接 */
function clientOfProfile(profile: ModelProfile): ModelClient {
  return new AnthropicClient({
    ...(profile.authField === 'API_KEY'
      ? { apiKey: profile.apiKey }
      : { authToken: profile.apiKey }),
    baseURL: profile.baseURL,
    ...(profile.fullURL
      ? { fullURL: true }
      : {}),
    ...(profile.authField === 'API_KEY'
      ? { authField: 'API_KEY' }
      : {}),
  })
}

function clientOfCredentials(credentials: SigmaCredentials | null): ModelClient {
  return new AnthropicClient({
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
}

/** 启动客户端优先级:测试注入 > 启用的官方入口 > credentials.json */
function initialClient(options: AgentEngineOptions, config: SigmaConfig, credentials: SigmaCredentials | null): ModelClient {
  if (options.modelClient)
    return options.modelClient
  const profile = activeProfileOf(config)
  return profile
    ? clientOfProfile(profile)
    : clientOfCredentials(credentials)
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
  /** 断点目录(每会话一个 JSON,原子写) */
  const checkpointDir = options.checkpointDir ?? resolve(sessionsDir, '..', 'checkpoints')
  /** 链路追踪目录(每会话一个 jsonl,append-only) */
  const traceDir = options.traceDir ?? resolve(sessionsDir, '..', 'traces')

  const { config, warning: configWarning } = await loadConfig(configPath)
  /** 已注册存在组目录会话的工作目录(config.json 的 sessionGroups) */
  const groupRoots = new Set<string>((config.sessionGroups ?? []).map(dir => resolve(dir)))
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
  /** 内存缓存:sessionId -> 逐次编辑操作(按时间先后);供分支会话继承窗口内变更 */
  const changeOps = new Map<string, FileChangeOp[]>()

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
  const changeOpsFileOf = (sessionId: string): string => join(changesDir, `${sessionId}.ops.json`)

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

  /** 从磁盘装载某会话的逐次编辑操作(缺失/损坏视为空;进程内缓存复用) */
  async function loadChangeOps(sessionId: string): Promise<FileChangeOp[]> {
    const cached = changeOps.get(sessionId)
    if (cached)
      return cached
    let ops: FileChangeOp[] = []
    try {
      const parsed = JSON.parse(await readFile(changeOpsFileOf(sessionId), 'utf8')) as unknown
      if (Array.isArray(parsed)) {
        ops = parsed.filter((item): item is FileChangeOp =>
          item != null
          && typeof item === 'object'
          && typeof (item as FileChangeOp).toolUseId === 'string'
          && typeof (item as FileChangeOp).path === 'string'
          && typeof (item as FileChangeOp).before === 'string'
          && typeof (item as FileChangeOp).after === 'string'
          && typeof (item as FileChangeOp).at === 'number'
          && ((item as FileChangeOp).status === 'created'
            || (item as FileChangeOp).status === 'modified'
            || (item as FileChangeOp).status === 'deleted'),
        )
      }
    }
    catch {
      // 文件不存在或损坏:按空列表处理
    }
    changeOps.set(sessionId, ops)
    return ops
  }

  /** 逐次编辑操作写盘;失败只发警告 */
  async function writeChangeOps(sessionId: string, ops: FileChangeOp[]): Promise<void> {
    try {
      await mkdir(changesDir, { recursive: true })
      await writeFile(changeOpsFileOf(sessionId), JSON.stringify(ops), 'utf8')
    }
    catch (err) {
      emit({ type: 'notice', text: `[变更操作保存失败] ${err instanceof Error
        ? err.message
        : String(err)}`, level: 'warn' })
    }
  }

  /** 记录一次文件变更:按文件聚合进缓存并落盘(新的在前,超出上限丢最旧),同时保留逐次操作 */
  async function appendFileChange(sessionId: string, toolUseId: string, change: FileChange, at: number): Promise<void> {
    const records = await loadChangeLog(sessionId)
    mergeFileChange(records, sessionId, toolUseId, change, at)
    if (records.length > MAX_FILE_CHANGES_PER_SESSION)
      records.length = MAX_FILE_CHANGES_PER_SESSION
    await writeChangeLog(sessionId, records)
    const ops = await loadChangeOps(sessionId)
    ops.push({
      toolUseId,
      at,
      path: change.path,
      before: change.before,
      after: change.after,
      status: change.status,
    })
    if (ops.length > MAX_CHANGE_OPS_PER_SESSION)
      ops.splice(0, ops.length - MAX_CHANGE_OPS_PER_SESSION)
    await writeChangeOps(sessionId, ops)
  }

  /** 判断文件在本轮之后是否又有过编辑(是则不能回滚,否则会连坐后续修改) */
  function touchedAfterTurn(ops: FileChangeOp[], path: string, sinceAt: number, turnToolIds: Set<string>): boolean {
    return ops.some(op => !turnToolIds.has(op.toolUseId) && op.path === path && op.at >= sinceAt)
  }

  /**
   * 回滚单个文件在本轮的全部操作。返回 'reverted' 表示已回滚;
   * 其余返回值为跳过原因(该文件本轮之后被改过或内容已被外部改动)。
   * 本轮新建的文件直接删除;修改/删除的文件写回本轮首次编辑前的内容。
   */
  async function revertTurnPathOps(
    path: string,
    sorted: FileChangeOp[],
    ops: FileChangeOp[],
    turnToolIds: Set<string>,
  ): Promise<string> {
    const first = sorted[0]!
    const last = sorted.at(-1)!
    if (touchedAfterTurn(ops, path, last.at, turnToolIds))
      return `${path}(后续轮次又改过)`
    const current = await readFile(path, 'utf8').catch(() => null)
    if (first.status === 'created') {
      // 本轮新建:文件仍是本轮写入的最终形态(或已不存在)才删,被外部改过则跳过
      if (current === null || current === last.after) {
        await rm(path, { force: true })
        return 'reverted'
      }
      return `${path}(内容已被外部修改)`
    }
    // 修改/删除:恢复到本轮首次编辑前的内容
    if (current === last.after || (current === null && last.status === 'deleted')) {
      await atomicWriteFile(path, first.before)
      return 'reverted'
    }
    return `${path}(内容已被外部修改)`
  }

  /**
   * 撤销某轮时回滚该轮留下的文件修改:
   * 只处理本轮 tool_use 对应的逐次编辑操作,且只回滚"此后没再被改过"的文件,
   * 后续轮次又动过的文件说明后续工作建立在它之上,跳过回滚,避免把后续修改一并抹掉。
   * 已回滚文件的操作从逐次记录中移除,聚合记录按剩余操作重建
   * (排在写入链尾部执行,避免尚未落盘的记录把旧内容写回来)。
   */
  async function rollbackTurnChanges(
    sessionId: string,
    turnToolIds: Set<string>,
  ): Promise<{ reverted: number, skipped: string[], failures: string[] }> {
    const ops = await queueChangeLog(() => loadChangeOps(sessionId))
    // 本轮操作按文件分组,组内按时间升序;本轮没改过文件则无事可做
    const byPath = new Map<string, FileChangeOp[]>()
    for (const op of ops) {
      if (!turnToolIds.has(op.toolUseId))
        continue
      const list = byPath.get(op.path) ?? []
      list.push(op)
      byPath.set(op.path, list)
    }
    const skipped: string[] = []
    const failures: string[] = []
    const revertedPaths = new Set<string>()
    for (const [path, pathOps] of byPath) {
      const sorted = [...pathOps].sort((a, b) => a.at - b.at)
      try {
        const outcome = await revertTurnPathOps(path, sorted, ops, turnToolIds)
        if (outcome === 'reverted')
          revertedPaths.add(path)
        else
          skipped.push(outcome)
      }
      catch (err) {
        failures.push(`${path}: ${err instanceof Error
          ? err.message
          : String(err)}`)
      }
    }
    if (revertedPaths.size > 0) {
      await queueChangeLog(async () => {
        const remaining = ops.filter(op => !(turnToolIds.has(op.toolUseId) && revertedPaths.has(op.path)))
        const records: FileChangeRecord[] = []
        for (const op of [...remaining].sort((a, b) => a.at - b.at)) {
          mergeFileChange(records, sessionId, op.toolUseId, {
            path: op.path,
            before: op.before,
            after: op.after,
            status: op.status,
          }, op.at)
        }
        if (records.length > MAX_FILE_CHANGES_PER_SESSION)
          records.length = MAX_FILE_CHANGES_PER_SESSION
        changeLogs.set(sessionId, records)
        await writeChangeLog(sessionId, records)
        changeOps.set(sessionId, remaining)
        await writeChangeOps(sessionId, remaining)
      })
    }
    return { reverted: revertedPaths.size, skipped, failures }
  }

  const getActiveProfile = (): ModelProfile | undefined => activeProfileOf(config)
  const clientRef: { current: ModelClient } = {
    current: initialClient(options, config, credentials),
  }
  let authConfigured = credentials !== null || !!getActiveProfile()

  const registry = new ToolRegistry()

  // 各会话 runner:key 为 sessionId。activeId 指向当前查看的会话。
  const runners = new Map<string, SessionRunner>()
  let activeId = ''

  /** 换客户端时同步到所有在跑会话,避免只有当前会话生效 */
  const setClient = (client: ModelClient): void => {
    clientRef.current = client
    for (const runner of runners.values())
      runner.deps.model = client
  }

  /**
   * 启用某个模型入口并切到指定模型:客户端(地址/令牌)与所有会话的 modelId 一起换,
   * 保证切换后用的是该入口对应模型的能力,而不是只改一个模型名。
   */
  const applyProfile = async (profile: ModelProfile, activeModel: string): Promise<void> => {
    config.activeProviderId = profile.id
    setClient(clientOfProfile(profile))
    authConfigured = true
    for (const runner of runners.values())
      runner.deps.modelId = activeModel
    // 同步写回 config.model,保证重启后仍以该入口的模型启动,与界面显示一致
    config.model = activeModel
    const models = config.models ?? DEFAULT_MODEL_CANDIDATES
    if (!models.includes(activeModel)) {
      models.push(activeModel)
      config.models = models
    }
    await saveConfig({ ...config }, configPath)
  }

  /** 查询/删除会话时要扫的组目录:已注册目录 + 组元数据 + 当前与在跑会话的工作目录 */
  const groupDirs = (): string[] => {
    const roots = [
      ...groupRoots,

      ...Object.keys(config.groups ?? {}),

      currentCwd,

      ...[
        ...runners.values(),
      ].map(r => r.session.cwd ?? ''),
    ]
    return [
      ...new Set<string>(roots.filter(Boolean).map(dir => resolve(dir))),
    ]
  }

  /** 注册存在组目录会话的工作目录,持久化到 config.json 供下次启动扫描 */
  const registerGroupRoot = async (cwd: string): Promise<void> => {
    const root = resolve(cwd)
    if (root === resolve(sessionsDir) || groupRoots.has(root))
      return
    groupRoots.add(root)
    config.sessionGroups = [...groupRoots]
    await saveConfig({ ...config }, configPath)
  }

  /**
   * 会话记录所在目录:组目录会话是 <cwd>/.sigma/<id>/,
   * 默认目录会话是 sessions/<id>/(与 <id>.json 同级的同名目录)。
   */
  const sessionDirOf = async (id: string): Promise<string> => {
    const runner = runners.get(id)
    if (runner?.sessionFile && isGroupSessionFile(runner.sessionFile))
      return dirname(runner.sessionFile)
    const sessions = await listSessions(sessionsDir, groupDirs())
    const found = sessions.find(s => s.id === id)
    if (found && isGroupSessionFile(found.file))
      return dirname(found.file)
    return join(sessionsDir, id)
  }

  /** 会话附件缓存目录(与会话记录同目录,删除会话时一并清理) */
  const attachmentsDirOf = async (id: string): Promise<string> =>
    join(await sessionDirOf(id), 'attachments')

  /** 允许删的缓存文件必须在 <根>/<sessionId>/attachments/ 下 */
  const isSessionAttachment = (target: string): boolean => {
    const roots = [
      sessionsDir,

      ...groupDirs().map(cwd => join(cwd, '.sigma')),
    ]
    return roots.some((root) => {
      const rel = relative(root, target)
      const parts = rel.split(/[\\/]/)
      return parts.length === 3
        && parts[1] === 'attachments'
        && !parts.includes('..')
        && !isAbsolute(rel)
    })
  }

  /** 删除会话的整个缓存目录(默认目录 + 已注册组目录都扫) */
  const removeSessionAttachments = async (id: string): Promise<void> => {
    const dirs = [
      join(sessionsDir, id),
      ...groupDirs().map(cwd => join(cwd, '.sigma', id)),
    ]
    for (const dir of dirs)
      await rm(dir, { recursive: true, force: true }).catch(() => {})
  }

  /** 剪贴板里没名字的文件给个兜底名 */
  const attachmentNameOf = (name: string, mime: string): string => {
    const safe = basename(name || '').replace(/[\\/:*?"<>|]/g, '_').trim()
    if (safe)
      return safe
    const subtype = mime.split('/')[1]?.split(';')[0]?.replace(/[^a-z0-9]/gi, '') || 'bin'
    return `pasted-${Date.now()}.${subtype}`
  }

  const saveAttachment = async (input: { name: string, mimeType: string, data: string }): Promise<SavedAttachment> => {
    const runner = runners.get(activeId)
    if (!runner)
      throw new Error('找不到当前会话')
    const buffer = Buffer.from(input.data, 'base64')
    if (buffer.length === 0)
      throw new Error('附件内容为空')
    if (buffer.length > MAX_ATTACHMENT_BYTES)
      throw new Error(`附件过大,上限 ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`)
    const mime = input.mimeType || 'application/octet-stream'
    const name = attachmentNameOf(input.name, mime)
    const dir = await attachmentsDirOf(runner.id)
    await mkdir(dir, { recursive: true })
    const path = join(dir, `${randomUUID().slice(0, 8)}-${name}`)
    await writeFile(path, buffer)

    const isImage = /^image\//i.test(mime)
    const textLike = !isImage
      && (mime.startsWith('text/') || mime === 'application/json' || ATTACHMENT_TEXT_EXTS.has(extname(name).toLowerCase()))
      && !buffer.includes(0)
    const full = textLike
      ? buffer.toString('utf8')
      : ''
    return {
      path,
      name,
      mimeType: mime,
      size: buffer.length,
      isImage,
      binary: !textLike,
      content: full.slice(0, ATTACHMENT_MAX_CHARS),
      truncated: full.length > ATTACHMENT_MAX_CHARS,
      ...(isImage && buffer.length <= PREVIEW_ATTACHMENT_BYTES
        ? { preview: `data:${mime};base64,${input.data}` }
        : {}),
    }
  }

  const removeAttachment = async (path: string): Promise<void> => {
    const target = resolve(path)
    if (!isSessionAttachment(target))
      throw new Error(`不是会话附件缓存: ${path}`)
    await rm(target, { force: true })
  }

  for (const tool of options.toolSpecs ?? CORE_TOOLS)
    registry.register(tool)
  for (const tool of options.deferredToolSpecs ?? DEFERRED_TOOLS)
    registry.register(tool, { deferred: true })
  // 交互工具永远可用:注入工具面替换核心工具时也不该丢掉"让用户选择"的通道
  registry.register(askUserTool)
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

  /** 断点层:每会话一个文件的原子写,续跑前用它做两道校验 */
  const checkpoints = new FileCheckpointStore(checkpointDir)
  /** 流水线工具:计划、四级定位、能力探测、两层校验。都是只读语义,不弹权限 */
  registry.register(planWriteTool)
  registry.register(locatePathTool)
  registry.register(findCapabilityTool)
  registry.register(verifyStepTool)
  registry.register(verifyTurnTool)

  /**
   * 系统提示词按工作目录隔离:git 状态与 AGENTS.md/CLAUDE.md 都属于具体目录,
   * 全局共用一份会让别的工作组对话带上旧目录的 git 信息。按 cwd 缓存,同组复用。
   * 缓存 Promise 而非结果,避免并发会话对同一目录重复跑 git 命令。
   */
  const systemCache = new Map<string, Promise<string>>()
  const systemPromptFor = (cwd: string): Promise<string> => {
    const key = resolve(cwd)
    let cached = systemCache.get(key)
    if (!cached) {
      cached = buildSystemPrompt({
        cwd: key,
        toolNames: registry.names(),
      })
        .then(dynamic => `${SYSTEM_PROMPT}\n\n${dynamic}`)
      systemCache.set(key, cached)
    }
    return cached
  }

  /** 已连上的 MCP 服务名:能力探测据此建议"用 MCP 而不是自己写" */
  const connectedMcp: string[] = []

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
        connectedMcp.push(name)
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

  /** git 分支按工作目录缓存,快照返回的是会话所属目录的分支,不是全局那一个 */
  const branchCache = new Map<string, string>()
  const branchFor = async (cwd: string): Promise<string> => {
    const key = resolve(cwd)
    let value = branchCache.get(key)
    if (value === undefined) {
      value = await gitBranch(key)
      branchCache.set(key, value)
    }
    return value
  }
  if (configWarning)
    emit({ type: 'notice', text: configWarning, level: 'warn' })
  if (credentialsWarning)
    emit({ type: 'notice', text: credentialsWarning, level: 'warn' })

  /** 构造一个会话 runner:独立的 session/tracker/context/deps,事件统一带 sessionId */
  const makeRunner = async (session: Session): Promise<SessionRunner> => {
    const tracker = new UsageTracker()
    // 会话归属目录决定它看到的 git 快照/指令文件/记忆分区,全部按 cwd 取
    const sessionCwd = resolve(session.cwd ?? currentCwd)
    const [system, branch] = await Promise.all([
      systemPromptFor(sessionCwd),
      branchFor(sessionCwd),
    ])
    /** 流式半截文本:暂停时写进断点的 partial,让用户知道停在哪句话上 */
    const stream = { buffer: '' }
    const context: ToolContext = { cwd: session.cwd ?? currentCwd, env: {}, signal: undefined }
    const pipeline = new TurnController({
      sessionId: session.id,
      cwd: () => context.cwd,
      checkpoints,
      trace: new FileTraceSink(traceDir, session.id, (message) => {
        emit({ type: 'notice', text: `[链路追踪写入失败] ${message}`, level: 'warn' })
      }),
      onPlan: (plan) => {
        emit({ type: 'pipeline', sessionId: session.id, plan })
      },
      onVerdict: (verdict) => {
        emit({ type: 'turn-verdict', sessionId: session.id, verdict })
        // 有缺项/偏差/未验证就升级:模型不许自己打勾,结论交给用户
        if (verdict.escalated)
          emit({ type: 'escalate', sessionId: session.id, verdict })
      },
    })
    context.plan = pipeline
    // 能力探测的输入快照:工具名与 MCP 名在注册期就固定,skill 目录留空走默认搜索路径
    context.capabilities = {
      toolNames: registry.names(),
      mcpNames: connectedMcp.slice(),
    }
    const permissioner = new EnginePermissionPrompter(emit, session.id)
    const chooser = new EngineChoicePrompter(emit, session.id)
    const deps: TurnDeps = {
      model: clientRef.current,
      modelId: model,
      system,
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
      choicePrompter: {
        ask: async (request) => {
          const requestId = `choice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
          return chooser.ask(requestId, request)
        },
      },
      onEvent: (event) => {
        if (event.type === 'text_delta')
          stream.buffer += event.text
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
        // 归档带会话当前目录,memory_search 据此按工作组隔离
        cwd: () => context.cwd,
      },
      lifecycle: {
        shouldPause: () => pipeline.shouldPause(),
        onIteration: (iteration) => {
          stream.buffer = ''
          pipeline.note('thinking', { iteration })
        },
        onToolStart: (name) => {
          pipeline.note('tool', { stage: 'start', name })
        },
        onToolEnd: (name, isError) => {
          pipeline.note('tool', { stage: 'end', name, isError })
        },
      },
    }
    return {
      id: session.id,
      session,
      tracker,
      context,
      controller: null,
      permissioner,
      chooser,
      deps,
      pipeline,
      stream,
      branch,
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
      if (runner.sessionFile)
        await saveSessionAt(runner.session, runner.sessionFile)
      else
        runner.sessionFile = await saveSession(runner.session, sessionsDir)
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
    // 预热新目录的 git 分支缓存;快照仍按各会话自己的目录取分支
    await branchFor(resolved)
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
    const sessions = await listSessions(sessionsDir, groupDirs())
    const target = sessions.find(s => s.id === id)
    if (!target)
      throw new Error(`找不到会话 ${id}`)
    const restored = await loadSessionFile(target.file)
    const runner = await makeRunner(restored)
    runner.sessionFile = target.file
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
      cwd: runner.context.cwd,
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

  /** 发起新回合前的两道闸:同会话串行 + 全局并发上限 */
  const guardNewTurn = (runner: SessionRunner): { ok: false, error: string, limitReached?: boolean } | null => {
    if (runner.controller)
      return { ok: false, error: '当前会话正在回复中,请等待完成或先中断' }
    if (runningIds().length >= MAX_CONCURRENT_SESSIONS) {
      const message = `最多同时进行 ${MAX_CONCURRENT_SESSIONS} 个会话,请等待或中断一个后再发起`
      emit({ type: 'notice', text: message, level: 'warn' })
      return { ok: false, error: message, limitReached: true }
    }
    return null
  }

  /**
   * 中断收尾:暂停/取消都写断点(中断点可续跑),只有 discard 才丢内容。
   * 关键约束:断点里的 messagesLength 必须等于当前消息数,续跑校验才过得去。
   */
  const settleInterrupt = async (runner: SessionRunner): Promise<SendMessageResult> => {
    const mode = runner.pipeline.interrupted ?? 'pause'
    // 暂停 = 还能接着跑:步骤停在"等用户",阶段原样保留,续跑从同一阶段接回
    // 取消 = 本轮到此为止:没做完的步骤如实标失败/跳过,阶段推进到收尾
    if (mode === 'pause') {
      runner.pipeline.markWaitingStep()
    }
    else {
      runner.pipeline.closeOpenSteps()
      runner.pipeline.moveTo('verify-turn')
    }
    const text = runner.stream.buffer.trim()
    const stepId = runner.pipeline.plan?.currentStepId
    if (mode === 'discard') {
      await runner.pipeline.clearCheckpoint()
      emit({ type: 'notice', text: '已中断;本轮未完成的回复已丢弃', level: 'info' })
      return { ok: false, error: '已中断', aborted: true }
    }
    const checkpoint = await runner.pipeline.saveCheckpoint(
      runner.session.messages.length,
      text && stepId
        ? {
            stepId,
            text: text.slice(0, 4000),
          }
        : undefined,
    )
    if (mode === 'cancel') {
      emit({
        type: 'notice',
        text: checkpoint
          ? `已取消:本轮证据与链路都保留,断点已存(${checkpoint.phase})。需要时点"继续"从断点续跑`
          : '已取消:本轮证据与链路都保留',
        level: 'info',
      })
      return { ok: false, error: '已取消', aborted: true }
    }
    emit({
      type: 'notice',
      text: checkpoint
        ? `已暂停:停在 ${checkpoint.phase}${checkpoint.stepId
          ? ` / ${checkpoint.stepId}`
          : ''},断点已保存。说"继续"从这里接着跑`
        : '已暂停',
      level: 'info',
    })
    return {
      ok: false,
      error: '已暂停',
      aborted: true,
      paused: true,
    }
  }

  /**
   * 回合执行外壳:abort 控制、busy/并发广播、中断收尾、兜底模型重试、落盘。
   * 正常结束才清断点;中断一律先落断点再清暂停标记。
   */
  const driveTurn = async (
    runner: SessionRunner,
    run: () => Promise<TurnSummary>,
  ): Promise<SendMessageResult> => {
    const activeController = new AbortController()
    runner.controller = activeController
    runner.context.signal = activeController.signal
    runner.stream.buffer = ''
    emit({ type: 'busy', sessionId: runner.id, busy: true })
    emitRunningSessions()
    const baseLength = runner.session.messages.length
    const originalModel = runner.deps.modelId

    const runOnce = async (): Promise<TurnSummary> => {
      const summary = await run()
      emit({ type: 'turn-end', sessionId: runner.id, summary })
      if (summary.interrupted)
        return summary
      runner.pipeline.moveTo('verify-turn')
      await runner.pipeline.clearCheckpoint()
      return summary
    }

    try {
      let summary: TurnSummary
      try {
        summary = await runOnce()
        if (summary.interrupted)
          return await settleInterrupt(runner)
        return { ok: true, summary }
      }
      catch (firstError) {
        if (activeController.signal.aborted)
          return await settleInterrupt(runner)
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
      runner.pipeline.clearPause()
      runner.controller = null
      runner.context.signal = undefined
      emit({ type: 'busy', sessionId: runner.id, busy: false })
      emitRunningSessions()
      await persistRunner(runner)
    }
  }

  const engine: AgentEngine = {
    // 动态读取当前工作目录:切会话/切组后主进程的文件浏览与终端必须跟随新目录,
    // 不能用创建引擎时的初始 cwd(否则会一直指向旧会话目录)
    get cwd() {
      return currentCwd
    },
    cwdOf(sessionId?: string): string {
      // 失效的会话 id(刚删/尚未装载)回退到全局目录,不让右侧文件树加载失败
      const runner = sessionId
        ? runners.get(sessionId)
        : runners.get(activeId)
      return runner?.context.cwd ?? currentCwd
    },
    snapshot(sessionId?: string): EngineSnapshot {
      const runner = runnerOf(sessionId)
      return {
        // 按会话自己的目录,而不是全局 currentCwd:多组并发时二者会分叉
        cwd: runner.context.cwd,
        sessionId: runner.id,
        ...(runner.session.title
          ? { title: runner.session.title }
          : {}),
        messageCount: runner.session.messages.length,
        contextTokens: estimateTokens(runner.session.messages),
        model: depsOfActive()?.modelId ?? model,
        mode: runner.deps.permissions.mode,
        branch: runner.branch,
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
      const rejection = guardNewTurn(runner)
      if (rejection)
        return rejection

      // 先发用户消息再发流水线快照:UI 侧用户气泡必须排在计划面板前面
      emit({ type: 'user-message', sessionId: runner.id, text })
      const plan = runner.pipeline.begin(text)
      // 首条用户消息压缩生成默认会话标题
      if (!runner.session.title) {
        runner.session.title = compressTitle(text)
        emitSessionChanged(runner)
      }
      if (plan.brief.ambiguities.length > 0) {
        emit({
          type: 'notice',
          text: `诉求可能不完整:${plan.brief.ambiguities.join(';')}。先按当前理解推进,等你补充再修正`,
          level: 'warn',
        })
      }

      return driveTurn(runner, () => runTurn(runner.session, text, runner.deps))
    },
    async injectMessage(text, sessionId?) {
      const runner = runners.get(sessionId ?? activeId)
      if (!runner)
        return { ok: false, error: '会话不存在或尚未装载' }
      // 只对运行中的会话生效:空闲会话请走 sendMessage 走完整回合流水线
      if (!runner.controller)
        return { ok: false, error: '当前会话没有正在执行的任务' }
      // 直接入列,不打断当前回合:模型下一次迭代 streamAssistant 时自然带上;
      // 请求层(toApiMessages)会把连续同角色消息合并,保证 Messages API 的交替约束不被打破
      runner.session.messages.push({
        role: 'user',
        content: [
          { type: 'text', text },
        ],
      })
      emit({
        type: 'user-message',
        sessionId: runner.id,
        text,
        injected: true,
      })
      await persistRunner(runner)
      return { ok: true, injected: true }
    },
    async resumeFromCheckpoint(sessionId?: string) {
      const runner = runnerOf(sessionId)
      const rejection = guardNewTurn(runner)
      if (rejection)
        return rejection
      const checkpoint = await checkpoints.load(runner.id)
      if (!checkpoint) {
        emit({ type: 'notice', text: '当前会话没有可续跑的断点', level: 'info' })
        return { ok: false, error: '没有可续跑的断点' }
      }
      const verdict = checkResume(checkpoint, checkpoint.plan ?? null, runner.session.messages.length)
      if (!verdict.ok) {
        emit({
          type: 'notice',
          text: `断点不可用:${verdict.reason}。可选:从当前上下文继续说,或丢掉断点重来`,
          level: 'warn',
        })
        return { ok: false, error: verdict.reason, stale: true }
      }

      const plan = runner.pipeline.restore(checkpoint)
      const done = plan.steps.filter(step => step.status === 'done').length
      emit({
        type: 'notice',
        text: `从断点续跑:${plan.phase},步骤 ${done}/${plan.steps.length} 已完成`,
        level: 'info',
      })
      return driveTurn(runner, () => continueTurn(runner.session, runner.deps))
    },
    abort(sessionId?: string, mode: InterruptMode = 'pause') {
      const runner = runners.get(sessionId ?? activeId)
      if (!runner?.controller)
        return
      // 先立暂停标记再打断流:loop 在安全边界看到标记就会按暂停收尾
      runner.pipeline.requestPause(mode)
      runner.controller.abort()
      runner.permissioner.cancelAll()
      runner.chooser.cancelAll()
    },
    runningSessions: () => runningIds(),
    listCheckpoints: () => checkpoints.list(),
    async newSession(cwd) {
      // 新组:先切目录,新会话才归属该目录;不影响其他正在运行的会话
      if (cwd && resolve(cwd) !== currentCwd)
        await applyCwd(cwd)
      // cwd 为 null 建不分组常规会话:不绑目录、落默认 sessions 目录,也不动当前工作目录
      const sessionCwd = cwd === null
        ? undefined
        : currentCwd
      const runner = await makeRunner(createSession(sessionCwd))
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
        continueTurn: async () => {
          // 桌面端续跑走 UI 按钮(sigma:resume-checkpoint),命令只做提示
          emit({ type: 'notice', text: '请点步骤面板上的「继续执行」从断点续跑', level: 'info' })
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
      // 系统提示词里的 git 快照/指令文件随新目录重建,分支也跟着换
      runner.deps.system = await systemPromptFor(currentCwd)
      runner.branch = await branchFor(currentCwd)
      // 组目录会话随分组搬家;默认目录里的新建会话保持原位
      if (runner.sessionFile && isGroupSessionFile(runner.sessionFile)) {
        const next = groupSessionFile(currentCwd, runner.id)
        if (resolve(next) !== resolve(runner.sessionFile)) {
          const oldDir = dirname(runner.sessionFile)
          const oldAttachments = join(oldDir, 'attachments')
          await saveSessionToGroup(runner.session, currentCwd)
          runner.sessionFile = next
          // 附件缓存随会话记录一起搬到新组目录
          const info = await stat(oldAttachments).catch(() => null)
          if (info?.isDirectory()) {
            await cp(oldAttachments, join(dirname(next), 'attachments'), { recursive: true })
            await rm(oldAttachments, { recursive: true, force: true }).catch(() => {})
          }
          await rm(oldDir, { recursive: true, force: true }).catch(() => {})
        }
        await registerGroupRoot(currentCwd)
      }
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
      const removed = await removeSessionById(id, sessionsDir, groupDirs())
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
        victim.chooser.cancelAll()
      }
      runners.delete(id)
      // 变更记录随会话一并清除,避免残留已删会话的 diff
      changeLogs.delete(id)
      changeOps.delete(id)
      await rm(changeLogFileOf(id), { force: true }).catch(() => {})
      await rm(changeOpsFileOf(id), { force: true }).catch(() => {})
      // 会话附件缓存随会话一起删除(组目录会话的整个 <id>/ 目录已由 removeSessionById 清掉)
      await removeSessionAttachments(id)
      const wasActive = id === activeId
      if (wasActive) {
        // 重置一个内存态空会话作为新的活动会话,但不落盘:
        // 落盘会让侧栏立刻冒出新的空会话,而它此刻又是活动会话,
        // 再删又会再生成一个,表现为"新会话永远删不掉"。
        // 空会话在用户真正发出消息后才随 sendMessage 落盘、进入列表。
        const runner = await makeRunner(createSession(currentCwd))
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
    listSessions: () => listSessions(sessionsDir, groupDirs()),
    saveAttachment,
    removeAttachment,
    history: (sessionId?: string) => runnerOf(sessionId).session.messages,
    listTurns: (sessionId?: string) => computeTurns(runnerOf(sessionId).session.messages),
    async rewindToTurn(index) {
      const runner = runnerOf()
      ensureIdle(runner)
      // 校验轮次存在,避免陈旧 UI 触发误撤销;撤销语义是单轮:只回滚该轮并删除该轮消息
      const turn = findTurn(computeTurns(runner.session.messages), index)
      const id = runner.id
      const messages = runner.session.messages
      const turnToolIds = collectToolUseIds(messages.slice(turn.startIndex, turn.endIndex + 1))
      const { reverted, skipped, failures } = await rollbackTurnChanges(id, turnToolIds)
      // 只删除本轮的消息,会话与其余轮次保留;用量账本按剩余消息重建
      messages.splice(turn.startIndex, turn.endIndex - turn.startIndex + 1)
      rebuildTracker(runner)
      await persistRunner(runner)
      emitSessionChanged(runner)
      emitRunningSessions()
      const caveat = skipped.length > 0
        ? `这些文件因后续轮次又改过而未回滚: ${skipped.join('; ')}`
        : ''
      const failureNote = failures.length > 0
        ? `这些文件回滚失败: ${failures.join('; ')}`
        : ''
      const detail = [caveat, failureNote].filter(Boolean).join('; ')
      if (detail) {
        emit({
          type: 'notice',
          text: `已撤销第 ${index} 轮:回滚 ${reverted} 个文件的修改并删除该轮消息,但有例外: ${detail}`,
          level: 'warn',
        })
      }
      else {
        emit({ type: 'notice', text: `已撤销第 ${index} 轮:回滚 ${reverted} 个文件的修改并删除该轮消息`, level: 'info' })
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
      const forkFile = await saveSession(fork, sessionsDir)
      // 分支会话继承当前窗口内(本轮及之后消息)的全部文件变更:
      // 用源会话的逐次编辑操作重建聚合记录,before 取窗口内首次编辑前的状态,
      // 这样撤回分支时回滚的是整个会话窗口的修改,而不是只回滚签出之后的新改动。
      const keptToolIds = collectToolUseIds(kept)
      await queueChangeLog(async () => {
        if (keptToolIds.size === 0)
          return
        const sourceOps = await loadChangeOps(sourceId)
        const inherited = sourceOps.filter(op => keptToolIds.has(op.toolUseId))
        if (inherited.length === 0)
          return
        const records: FileChangeRecord[] = []
        for (const op of inherited) {
          mergeFileChange(records, fork.id, op.toolUseId, {
            path: op.path,
            before: op.before,
            after: op.after,
            status: op.status,
          }, op.at)
        }
        changeLogs.set(fork.id, records)
        await writeChangeLog(fork.id, records)
        changeOps.set(fork.id, inherited)
        await writeChangeOps(fork.id, inherited)
      })
      const forkRunner = await makeRunner(fork)
      forkRunner.sessionFile = forkFile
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
    searchSessions: query => searchSessions(query, sessionsDir, 40, groupDirs()),
    listFileChanges: (sessionId?) =>
      queueChangeLog(async () => [
        ...(await loadChangeLog(sessionId ?? activeId)),
      ]),
    clearFileChanges: (sessionId?) => queueChangeLog(async () => {
      const id = sessionId ?? activeId
      changeLogs.delete(id)
      changeOps.delete(id)
      await rm(changeLogFileOf(id), { force: true }).catch(() => {})
      await rm(changeOpsFileOf(id), { force: true }).catch(() => {})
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
      // 模型归属某个入口时,连入口(地址/令牌/客户端)一起切换,真正用上对应模型的能力
      const owner = (config.providers ?? []).find(p => (p.models ?? []).includes(id))
      if (owner) {
        await applyProfile(owner, id)
        emit({ type: 'notice', text: `已切换模型:${id} → 入口「${owner.name}」`, level: 'info' })
        return
      }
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
        activeProfileId: config.activeProviderId,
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
      if (profile.id === config.activeProviderId)
        setClient(clientOfProfile(profile))
      await saveConfig({ ...config, providers }, configPath)
      emit({ type: 'notice', text: `模型入口「${profile.name}」已保存`, level: 'info' })
    },
    async removeModelProfile(id) {
      const providers = (config.providers ?? []).filter(p => p.id !== id)
      config.providers = providers
      if (config.activeProviderId === id) {
        config.activeProviderId = undefined
        // 回退到 credentials.json 兼容路径
        setClient(clientOfCredentials(credentials))
        authConfigured = credentials !== null
      }
      await saveConfig({ ...config, providers }, configPath)
      emit({ type: 'notice', text: `模型入口 ${id} 已删除`, level: 'info' })
    },
    async activateModelProfile(id, modelId) {
      const profile = (config.providers ?? []).find(p => p.id === id)
      if (!profile)
        throw new Error(`找不到模型入口 ${id}`)
      const activeModel = modelId ?? profile.fallbackModel ?? profile.models[0] ?? (depsOfActive()?.modelId ?? model)
      await applyProfile(profile, activeModel)
      emit({ type: 'notice', text: `已启用模型入口「${profile.name}」:${activeModel}`, level: 'info' })
    },
    async fetchProviderModels(input) {
      const url = input.fullURL
        ? input.baseURL
        : `${input.baseURL.replace(/\/+$/, '')}/v1/models`
      const response = await fetch(url, {
        headers: {
          ...(input.authField === 'API_KEY'
            ? { 'x-api-key': input.apiKey }
            : { Authorization: `Bearer ${input.apiKey}` }),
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
      // 启用了模型入口时客户端由入口驱动,这里只换 credentials.json 兼容路径
      if (!getActiveProfile())
        setClient(clientOfCredentials(credentials))
      emit({ type: 'notice', text: '凭证已保存并生效(credentials.json)', level: 'info' })
    },
    resolvePermission(requestId, allow) {
      // 权限请求广播给所有 runner,只有发起者持有该 requestId
      for (const runner of runners.values())
        runner.permissioner.resolve(requestId, allow)
    },
    resolveChoice(requestId, decision) {
      // 选择请求同样广播,只有发起者持有该 requestId
      for (const runner of runners.values())
        runner.chooser.resolve(requestId, decision)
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
      if (!getActiveProfile())
        setClient(clientOfCredentials(credentials))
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

  // 已有会话迁到各自组目录的 .sigma/<sessionId>/;新建会话仍写默认目录。
  await migrateGroupSessions({
    sessionsDir,
    register: registerGroupRoot,
    notify: text => emit({
      type: 'notice',
      text: `[会话迁移失败,已保留原文件] ${text}`,
      level: 'warn',
    }),
  })

  // 启动时优先恢复最近一次有内容的会话:对话历史与变更记录都挂在会话名下,
  // 每次启动都新建会话会让用户看到空的变更面板,误以为记录丢失
  const initial = await ensureInitialRunner({
    sessionsDir,
    groupDirs: groupDirs(),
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
