import type { CommandContext } from '../commands'
import type { ModelProfile } from '../config/store'
import type { TurnDeps } from '../core/loop'
import type { TurnSummary } from '../core/types'
import type { SigmaCredentials } from '../credentials/store'
import type { ModelClient } from '../model/types'
import type { PermissionMode, PermissionRequest } from '../permissions/types'
import type { Session } from '../session/types'
import type { ToolContext, ToolSpec } from '../tools/types'
import type {
  AgentEngine,
  AgentEngineOptions,
  EngineEvent,
  EngineSnapshot,
  ModelListInfo,
} from './types'
// @env node
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { COMMANDS, findCommand, parseCommand } from '../commands'
import { DEFAULT_MAX_INPUT_TOKENS, DEFAULT_MAX_MESSAGES, ModelSummarizer } from '../compaction'
import { DEFAULT_MODEL_CANDIDATES, loadConfig, saveConfig } from '../config/store'
import { runTurn } from '../core/loop'
import { UsageTracker } from '../core/usage'
import { loadCredentials, saveCredentials as writeCredentialsFile } from '../credentials/store'
import { connectMcpServer, parseMcpConfig } from '../mcp/client'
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
import { nodeReplTool } from '../tools/node-repl'
import { readFileTool } from '../tools/read-file'
import { ToolRegistry } from '../tools/registry'
import { todoListTool, todoWriteTool } from '../tools/todo'
import { createToolSearchTool } from '../tools/tool-search'
import { webFetchTool } from '../tools/web-fetch'
import { webSearchTool } from '../tools/web-search'
import { writeFileTool } from '../tools/write-file'

const CREDENTIALS_EXAMPLE_HINT = '{ "authToken": "<令牌>", "baseURL": "https://open.bigmodel.cn/api/anthropic" }'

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

/** 权限询问桥:引擎发出 permission-request 事件,宿主经 resolvePermission 回填 */
class EnginePermissionPrompter {
  private pending = new Map<string, (allow: boolean) => void>()

  constructor(private readonly emit: (event: EngineEvent) => void) {}

  confirm(requestId: string, request: PermissionRequest): Promise<boolean> {
    return new Promise((resolve) => {
      this.pending.set(requestId, resolve)
      this.emit({ type: 'permission-request', requestId, request })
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
 * 引擎工厂:完成一次性 IO(提示词组装/凭证与配置加载/git 快照)后返回同步接口。
 * 工厂期间产生的 notice 会先缓冲,首次 onEvent 时补发给订阅者。
 */
export async function createAgentEngine(options: AgentEngineOptions = {}): Promise<AgentEngine> {
  const sessionsDir = options.sessionsDir ?? join(homedir(), '.sigma', 'sessions')
  const configPath = options.configPath ?? join(homedir(), '.sigma', 'config.json')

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
  const mode: PermissionMode = config.permissionMode ?? 'workspaceWrite'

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
  const session: Session = createSession(currentCwd)
  const tracker = new UsageTracker()
  const permissioner = new EnginePermissionPrompter(emit)
  const context: ToolContext = { cwd: currentCwd, env: {}, signal: undefined }

  let controller: AbortController | null = null

  /**
   * 中断进行中的回合。切换/删除当前会话时调用,避免旧 turn 继续往
   * 已被替换的 session 写消息、并继续 emit 流式 token 串进新会话视图。
   */
  const interruptTurn = (): void => {
    if (controller) {
      controller.abort()
      permissioner.cancelAll()
    }
  }

  const deps: TurnDeps = {
    model: clientRef.current,
    modelId: model,
    system: '',
    maxTokens: DEFAULT_MAX_TOKENS,
    tools: registry,
    permissions: {
      mode,
      requiredFor: name => registry.requiredFor(name),
    },
    usage: tracker,
    context,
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
      emit({ type: 'agent-event', event })
    },
    autoCompact: {
      maxMessages: DEFAULT_MAX_MESSAGES,
      maxInputTokens: DEFAULT_MAX_INPUT_TOKENS,
      summarizer: new ModelSummarizer(() => clientRef.current, () => deps.modelId),
    },
  }

  /** 切换凭证文件位置:校验可读 → 立即生效 → 记进 config.json */
  const applyCredentialsPath = async (path: string): Promise<void> => {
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
      deps.model = clientRef.current
    }
  }

  for (const tool of options.toolSpecs ?? CORE_TOOLS)
    registry.register(tool)
  for (const tool of options.deferredToolSpecs ?? DEFERRED_TOOLS)
    registry.register(tool, { deferred: true })
  registry.register(createAgentTool({
    getClient: () => clientRef.current,
    getModelId: () => deps.modelId,
    parentRegistry: registry,
    maxTokens: DEFAULT_MAX_TOKENS,
  }))
  registry.register(createToolSearchTool(registry))

  deps.system = `${SYSTEM_PROMPT}\n\n${await buildSystemPrompt({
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

  const persistAsync = async (): Promise<void> => {
    try {
      await saveSession(session, sessionsDir)
    }
    catch (err) {
      emit({ type: 'notice', text: `[会话保存失败] ${err instanceof Error
        ? err.message
        : String(err)}`, level: 'warn' })
    }
  }

  /**
   * 用新会话完整替换当前会话内容。
   * 必须先删掉旧字段:createSession / 恢复的旧会话都可能不带 title,
   * 直接 Object.assign 只覆盖已存在的 key,会让上一个会话的 title 残留,
   * 表现为"新建会话后标题仍是上一个会话的"(且后续消息不再重新生成标题)。
   */
  const replaceSession = (next: Session): void => {
    for (const key of Object.keys(session))
      Reflect.deleteProperty(session, key)
    Object.assign(session, next)
  }

  const resetSession = (): void => {
    replaceSession(createSession(currentCwd))
    tracker.reset()
  }

  /** 结构性改动(撤回/分支)与流式写入互斥:回合进行中一律拒绝 */
  const ensureIdle = (): void => {
    if (controller)
      throw new Error('回合进行中,请等待完成或先中断再操作')
  }

  /** 撤回/分叉后按剩余消息重建用量账本(usage 内嵌在 assistant 消息上) */
  const rebuildTracker = (): void => {
    tracker.reset()
    for (const message of session.messages) {
      if (message.role === 'assistant' && message.usage)
        tracker.add(message.usage)
    }
  }

  /** 切换工作目录:工具相对路径/写限制/git 快照/系统提示词全部跟随,并持久化到配置 */
  const applyCwd = async (dir: string): Promise<void> => {
    const resolved = resolve(dir)
    const info = await stat(resolved).catch(() => null)
    if (!info || !info.isDirectory())
      throw new Error(`不是有效目录: ${resolved}`)

    currentCwd = resolved
    context.cwd = resolved
    branch = await gitBranch(resolved)
    deps.system = `${SYSTEM_PROMPT}\n\n${await buildSystemPrompt({
      cwd: resolved,
      toolNames: registry.names(),
    })}`
    config.cwd = resolved
    await saveConfig({ ...config }, configPath)
  }

  const emitSessionChanged = (): void => {
    emit({
      type: 'session-changed',
      sessionId: session.id,
      messageCount: session.messages.length,
      contextTokens: estimateTokens(session.messages),
      ...(session.title
        ? { title: session.title }
        : {}),
    })
  }

  const engine: AgentEngine = {
    cwd: currentCwd,
    snapshot(): EngineSnapshot {
      return {
        cwd: currentCwd,
        sessionId: session.id,
        ...(session.title
          ? { title: session.title }
          : {}),
        messageCount: session.messages.length,
        contextTokens: estimateTokens(session.messages),
        model: deps.modelId,
        mode: deps.permissions.mode,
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
      emit({ type: 'user-message', text })
      // 首条用户消息压缩生成默认会话标题
      if (!session.title) {
        session.title = compressTitle(text)
        emitSessionChanged()
      }
      const activeController = new AbortController()
      controller = activeController
      context.signal = activeController.signal
      emit({ type: 'busy', busy: true })
      const baseLength = session.messages.length
      const originalModel = deps.modelId

      const runOnce = async (): Promise<TurnSummary> => {
        const summary = await runTurn(session, text, deps)
        emit({ type: 'turn-end', summary })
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
          if (!auth && fallback && fallback !== deps.modelId) {
            emit({ type: 'notice', text: `主模型失败(${message.slice(0, 120)}),使用兜底模型 ${fallback} 重试`, level: 'warn' })
            session.messages.splice(baseLength)
            deps.modelId = fallback
            try {
              summary = await runOnce()
              return { ok: true, summary }
            }
            finally {
              deps.modelId = originalModel
            }
          }

          emit({ type: 'turn-error', message, auth })
          if (auth) {
            emit({ type: 'notice', text: `认证失败:请在 ~/.sigma/credentials.json 写入 ${CREDENTIALS_EXAMPLE_HINT}`, level: 'warn' })
          }
          return { ok: false, error: message, auth }
        }
      }
      finally {
        controller = null
        emit({ type: 'busy', busy: false })
        await persistAsync()
      }
    },
    abort: interruptTurn,
    async newSession(cwd) {
      // 切换会话前先中断旧回合,防止其流式输出串进新会话
      interruptTurn()
      // 新组:先切目录,新会话才归属该目录
      if (cwd && resolve(cwd) !== currentCwd)
        await applyCwd(cwd)
      resetSession()
      emitSessionChanged()
      // 立即落盘:侧栏按工作目录分组,没有文件就不会出现新组
      await persistAsync()
    },
    async runCommand(raw) {
      const parsed = parseCommand(raw)
      if (!parsed)
        return { handled: false }
      const command = findCommand(parsed.name)
      if (!command) {
        emit({ type: 'notice', text: `未知命令 /${parsed.name};可用:${COMMAND_NAMES.join(' ')}`, level: 'info' })
        return { handled: true }
      }
      const commandContext: CommandContext = {
        session,
        tracker,
        deps,
        print: (t) => {
          emit({ type: 'notice', text: t, level: 'info' })
        },
        exit: () => {
          emit({ type: 'notice', text: '桌面端请直接关闭窗口退出', level: 'info' })
        },
        clear: () => {
          resetSession()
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
      }
      await command.run(commandContext, parsed.args)
      emitSessionChanged()
      return { handled: true }
    },
    getPermissionMode: () => deps.permissions.mode,
    setPermissionMode(next) {
      deps.permissions.mode = next
      emit({ type: 'notice', text: `权限模式已切换:${next}(下一回合生效)`, level: 'info' })
    },
    async setWorkingDirectory(dir) {
      await applyCwd(dir)
      // 工作目录即会话分组:当前会话跟随切到新组
      session.cwd = currentCwd
      emitSessionChanged()
      emit({ type: 'notice', text: `工作目录已切换:${currentCwd}`, level: 'info' })
    },
    async resumeSession(id) {
      // 切换会话前先中断旧回合,防止其流式输出串进目标会话
      interruptTurn()
      const sessions = await listSessions(sessionsDir)
      const target = sessions.find(s => s.id === id)
      if (!target)
        throw new Error(`找不到会话 ${id}`)
      const restored = await loadSessionFile(target.file)
      // 会话归属目录与会话绑定:分组即工作目录,恢复时切回去继续
      if (restored.cwd && resolve(restored.cwd) !== currentCwd) {
        try {
          await applyCwd(restored.cwd)
          emit({ type: 'notice', text: `已切回会话目录:${currentCwd}`, level: 'info' })
        }
        catch {
          emit({ type: 'notice', text: `会话目录不可用:${restored.cwd},仍按当前目录继续`, level: 'warn' })
        }
      }
      replaceSession(restored)
      tracker.reset()
      for (const message of restored.messages) {
        if (message.role === 'assistant' && message.usage)
          tracker.add(message.usage)
      }
      emitSessionChanged()
    },
    async removeSession(id) {
      const removed = await removeSessionById(id, sessionsDir)
      if (!removed) {
        emit({ type: 'notice', text: `会话 ${id.slice(0, 8)} 不存在或已删除`, level: 'warn' })
        return
      }
      if (id === session.id) {
        replaceSession(createSession(currentCwd))
        tracker.reset()
      }
      emitSessionChanged()
      emit({ type: 'notice', text: `会话 ${id.slice(0, 8)} 已删除${id === session.id
        ? '(当前会话已重置)'
        : ''}`, level: 'info' })
    },
    listSessions: () => listSessions(sessionsDir),
    history: () => session.messages,
    listTurns: () => computeTurns(session.messages),
    async rewindToTurn(index) {
      ensureIdle()
      const turn = findTurn(computeTurns(session.messages), index)
      session.messages.splice(turn.startIndex)
      // 回滚到开头等同清空:标题一并作废,下一条消息重新生成
      if (turn.startIndex === 0)
        delete session.title
      rebuildTracker()
      await persistAsync()
      emitSessionChanged()
      emit({ type: 'notice', text: `已撤回第 ${index} 轮及之后的对话(文件改动不回滚)`, level: 'info' })
    },
    async forkFromTurn(index) {
      ensureIdle()
      const turn = findTurn(computeTurns(session.messages), index)
      const fork = createSession(currentCwd)
      fork.messages = structuredClone(session.messages.slice(0, turn.endIndex + 1))
      // 中断留下的无回复用户消息不算完整轮次,分叉前裁掉,避免下回合出现连续 user 消息
      while (fork.messages.length > 0) {
        const last = fork.messages.at(-1)!
        if (last.role !== 'user' || last.content.some(b => b.type === 'tool_result'))
          break
        fork.messages.pop()
      }
      fork.title = compressTitle(turn.userText)
      await saveSession(fork, sessionsDir)
      replaceSession(fork)
      rebuildTracker()
      emitSessionChanged()
      emit({ type: 'notice', text: `已从第 ${index} 轮创建分支会话 ${fork.id.slice(0, 8)}(对话内容与上下文记忆已保留)`, level: 'info' })
    },
    searchSessions: query => searchSessions(query, sessionsDir),
    getModels(): ModelListInfo {
      return {
        current: deps.modelId,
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
      emit({ type: 'notice', text: `模型 ${id} 已移除${deps.modelId === id
        ? '(当前模型不受影响)'
        : ''}`, level: 'info' })
    },
    async switchModel(id) {
      deps.modelId = id
      const models = config.models ?? [...DEFAULT_MODEL_CANDIDATES]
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
        activeModel: deps.modelId,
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
      // 更新的是当前启用入口:重建客户端立即生效
      if (profile.id === config.activeProviderId) {
        clientRef.current = new AnthropicClient({ authToken: profile.apiKey, baseURL: profile.baseURL })
        deps.model = clientRef.current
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
        deps.model = clientRef.current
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
      deps.model = clientRef.current
      authConfigured = true
      deps.modelId = modelId ?? profile.fallbackModel ?? profile.models[0] ?? deps.modelId
      // 同步写回 config.model,保证重启后仍以该入口的模型启动,与界面显示一致
      config.model = deps.modelId
      await saveConfig({ ...config }, configPath)
      emit({ type: 'notice', text: `已启用模型入口「${profile.name}」:${deps.modelId}`, level: 'info' })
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
      deps.model = clientRef.current
      emit({ type: 'notice', text: '凭证已保存并生效(credentials.json)', level: 'info' })
    },
    resolvePermission(requestId, allow) {
      permissioner.resolve(requestId, allow)
    },
    getCredentialsPath: () => credentialsPath,
    async setCredentialsPath(path) {
      await applyCredentialsPath(path)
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
      void persistAsync()
    },
  }

  return engine
}
