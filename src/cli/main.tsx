import type { CommandContext } from '../commands'
import type { TurnDeps } from '../core/loop'
import type { AutoModeGrant } from '../governance/types'
import type { PermissionMode } from '../permissions/types'
import type { Session } from '../session/types'
import type { ToolContext, ToolSpec } from '../tools/types'
// @env node
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { render } from 'ink'
import { findCommand, formatResumeRow, parseCommand } from '../commands'
import { DEFAULT_MAX_INPUT_TOKENS, DEFAULT_MAX_MESSAGES, ModelSummarizer } from '../compaction'
import { DEFAULT_MODEL_CANDIDATES, loadConfig, saveConfig } from '../config/store'
import { runTurn } from '../core/loop'
import { UsageTracker } from '../core/usage'
import { CREDENTIALS_EXAMPLE, loadCredentials, saveCredentials } from '../credentials/store'
import { createGate } from '../governance/gate'
import { connectMcpServer, parseMcpConfig } from '../mcp/client'
import { FileMemoryStore } from '../memory/store'
import { AnthropicClient, DEFAULT_MAX_TOKENS, DEFAULT_MODEL } from '../model/anthropic'
import { buildSystemPrompt, gitBranch } from '../prompts/build'
import { defaultSessionsDir, estimateTokens, listSessions, loadSessionFile, saveSession } from '../session/store'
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
import { readFileTool } from '../tools/read-file'
import { ToolRegistry } from '../tools/registry'
import { todoListTool, todoWriteTool } from '../tools/todo'
import { createToolSearchTool } from '../tools/tool-search'
import { webFetchTool } from '../tools/web-fetch'
import { webSearchTool } from '../tools/web-search'
import { writeFileTool } from '../tools/write-file'
import { SigmaApp } from './app'
import { createEventBridge, InkChoicePrompter, InkPrompter, UiStore } from './ui-store'

interface CliOptions {
  model?: string
  baseURL?: string
  mode?: PermissionMode
}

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

function parseArgs(argv: string[]): CliOptions {
  const flags = ['--model', '--base-url', '--permission-mode']
  const values = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg && flags.includes(arg)) {
      const next = argv[i + 1]
      if (next) {
        values.set(arg, next)
        i++
      }
    }
  }
  return {
    model: values.get('--model'),
    baseURL: values.get('--base-url'),
    mode: values.get('--permission-mode') as PermissionMode | undefined,
  }
}

async function loadMcpServers(store: UiStore): Promise<Record<string, { command: string, args?: string[] }>> {
  const file = join(homedir(), '.sigma', 'mcp.json')
  const raw = await readFile(file, 'utf8').catch(() => null)
  if (raw == null)
    return {}
  try {
    return parseMcpConfig(JSON.parse(raw))
  }
  catch (err) {
    store.print(`~/.sigma/mcp.json 解析失败,已忽略 MCP 配置: ${err instanceof Error
      ? err.message
      : String(err)}`)
    return {}
  }
}

/** 连接 ~/.sigma/mcp.json 配置的 MCP 服务器;失败显式跳过,不崩溃 */
async function connectConfiguredMcp(store: UiStore, registry: ToolRegistry): Promise<void> {
  for (const [name, config] of Object.entries(await loadMcpServers(store))) {
    try {
      const result = await connectMcpServer(name, config, registry, { deferred: true })
      store.print(`MCP ${name}: ${result.tools.length} 个工具(延迟载入)`)
    }
    catch (error) {
      store.push({ kind: 'error', text: `MCP ${name} 连接失败,已跳过: ${error instanceof Error
        ? error.message
        : String(error)}` })
    }
  }
}

/** 会话恢复:列出最近会话,按序号载入(消息与用量一并恢复) */
async function resumeSession(
  store: UiStore,
  session: Session,
  tracker: UsageTracker,
  groupDirs: string[],
): Promise<void> {
  const sessions = await listSessions(defaultSessionsDir(), groupDirs)
  if (sessions.length === 0) {
    store.print('没有历史会话(~/.sigma/sessions/ 与各工作目录 .sigma/ 均为空)')
    return
  }
  store.print('最近会话:')
  sessions.slice(0, 10).forEach((summary, index) => {
    store.print(`  ${formatResumeRow(index, summary)}`)
  })
  const answer = await store.ask('输入序号恢复,回车取消')
  const index = Number(answer.trim()) - 1
  const target = Number.isInteger(index) && index >= 0
    ? sessions.slice(0, 10)[index]
    : undefined
  if (!target) {
    store.print('已取消')
    return
  }
  try {
    const restored = await loadSessionFile(target.file)
    Object.assign(session, restored)
    tracker.reset()
    for (const message of restored.messages) {
      if (message.role === 'assistant' && message.usage)
        tracker.add(message.usage)
    }
    store.print(`已恢复 ${session.messages.length} 条消息 · in ${tracker.snapshot().inputTokens} / out ${tracker.snapshot().outputTokens} tokens`)
  }
  catch (error) {
    store.push({ kind: 'error', text: `恢复失败(文件未载入): ${error instanceof Error
      ? error.message
      : String(error)}` })
  }
}

/**
 * 凭证与网关解析:唯一的认证途径是 ~/.sigma/credentials.json;
 * baseURL 优先级 flag > config.json > credentials.json。
 */
function buildClient(
  options: CliOptions,
  config: { baseURL?: string },
  credentials: { apiKey?: string, authToken?: string, baseURL?: string } | null,
): { client: AnthropicClient, authSource: string } {
  const authSource = credentials ? 'credentials.json' : '未配置'
  const baseURL = options.baseURL ?? config.baseURL ?? credentials?.baseURL

  const client = new AnthropicClient({
    ...(credentials?.apiKey
      ? { apiKey: credentials.apiKey }
      : {}),
    ...(credentials?.authToken
      ? { authToken: credentials.authToken }
      : {}),
    ...(baseURL
      ? { baseURL }
      : {}),
  })
  return { client, authSource }
}

async function main(): Promise<void> {
  if (!process.stdin.isTTY) {
    console.error('Sigma REPL 需要 TTY 交互终端;非交互场景请用:pnpm exec tsx scripts/smoke-real.ts')
    process.exit(1)
  }

  const options = parseArgs(process.argv.slice(2))
  const { config, warning: configWarning } = await loadConfig()
  const { credentials, warning: credWarning } = await loadCredentials()

  // 优先级:启动参数 > 配置文件 > 环境变量 > 默认
  const model = options.model ?? config.model ?? process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL
  const mode: PermissionMode = options.mode ?? config.permissionMode ?? 'workspaceWrite'

  const store = new UiStore()
  if (configWarning)
    store.push({ kind: 'error', text: configWarning })
  if (credWarning)
    store.push({ kind: 'error', text: credWarning })

  const { client, authSource } = buildClient(options, config, credentials)
  const clientRef: { current: AnthropicClient } = { current: client }

  const session = createSession()
  const tracker = new UsageTracker()
  const prompter = new InkPrompter(store)
  const choicePrompter = new InkChoicePrompter(store)
  const context: ToolContext = {
    cwd: process.cwd(),
    env: {},
    signal: undefined,
  }

  // registry 是可变对象,先建 deps 再往里注册工具,避免引用先后依赖;
  // clientRef 使 /login 重建的客户端同步作用于主循环、子代理与压缩摘要
  const registry = new ToolRegistry()
  /** 记忆层:压缩归档 + 检索(CLI 与桌面共用同一套契约) */
  const memory = new FileMemoryStore(join(homedir(), '.sigma', 'memory'))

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
    prompter,
    choicePrompter,
    onEvent: createEventBridge(store),
    autoCompact: {
      maxMessages: DEFAULT_MAX_MESSAGES,
      maxInputTokens: DEFAULT_MAX_INPUT_TOKENS,
      summarizer: new ModelSummarizer(() => clientRef.current, () => deps.modelId),
      memory,
    },
  }

  // 终端版同样过边界门:敏感动作问 y/N,不可逆动作移交用户;全自动需二次确认
  let cliGrant: AutoModeGrant | null = null
  deps.gate = createGate({
    getMode: () => deps.permissions.mode,
    requiredFor: name => registry.requiredFor(name),
    getGrant: () => cliGrant,
    getCwd: () => deps.context.cwd,
  })

  for (const tool of CORE_TOOLS)
    registry.register(tool)
  for (const tool of DEFERRED_TOOLS)
    registry.register(tool, { deferred: true })
  registry.register(askUserTool)
  registry.register(createAgentTool({
    getClient: () => clientRef.current,
    getModelId: () => deps.modelId,
    parentRegistry: registry,
    maxTokens: DEFAULT_MAX_TOKENS,
  }))
  registry.register(createToolSearchTool(registry))
  registry.register(createMemorySearchTool(memory))
  registry.register(createMemoryReadTool(memory))
  // 四级定位与能力探测在终端同样可用;计划/校验依赖回合流水线,终端版暂不注册
  registry.register(locatePathTool)
  registry.register(findCapabilityTool)
  context.capabilities = {
    toolNames: registry.names(),
  }
  deps.system = await buildSystemPrompt({
    cwd: context.cwd,
    toolNames: registry.names(),
  })

  await connectConfiguredMcp(store, registry)

  const branch = await gitBranch(context.cwd)

  let exitRequested = false
  let activeController: AbortController | null = null
  let instance: ReturnType<typeof render> | null = null

  const persist = (): void => {
    saveSession(session, defaultSessionsDir()).catch((err) => {
      store.push({ kind: 'error', text: `[会话保存失败] ${err instanceof Error
        ? err.message
        : String(err)}` })
    })
  }

  const bannerEntry = (credential: string) => ({
    kind: 'banner' as const,
    info: {
      model,
      mode,
      cwd: context.cwd,
      sessionId: session.id,
      branch,
      credential,
      toolCount: registry.names().length - 1,
      deferredCount: registry.names().filter(n => registry.isDeferred(n)).length,
    },
  })

  /** 交互式凭证配置:引导输入 token 与 baseURL(令牌打码),写入 credentials.json 并重建客户端 */
  const runCredentialSetup = async (): Promise<void> => {
    store.print('需要配置模型网关凭证(将写入 ~/.sigma/credentials.json)')
    const token = (await store.ask('authToken:粘贴你的网关令牌后回车', { mask: true })).trim()
    if (!token) {
      store.print('未输入令牌,已跳过;回合会失败,之后可用 /login 重试')
      return
    }
    const defaultBase = 'https://open.bigmodel.cn/api/anthropic'
    const baseURL = (await store.ask(`baseURL:回车使用默认 ${defaultBase}`)).trim() || defaultBase

    await saveCredentials({ authToken: token, baseURL })
    clientRef.current = new AnthropicClient({ authToken: token, baseURL })
    deps.model = clientRef.current
    store.push(bannerEntry('credentials.json'))
    store.print(`凭证已保存并生效 ✓(baseURL: ${baseURL})`)
  }

  const commandContext: CommandContext = {
    session,
    tracker,
    deps,
    print: (text) => {
      store.print(text)
    },
    exit: () => {
      exitRequested = true
    },
    clear: () => {
      Object.assign(session, createSession())
      tracker.reset()
    },
    resume: () => resumeSession(store, session, tracker, config.sessionGroups ?? []),
    login: async () => {
      await runCredentialSetup()
    },
    persistModel: async (id) => {
      await saveConfig({ ...config, model: id })
    },
    persistModelList: async (models) => {
      await saveConfig({ ...config, models })
    },
    modelCandidates: [
      ...(config.models ?? DEFAULT_MODEL_CANDIDATES),
    ],
    requestAutoMode: async () => {
      const answer = await store.ask('开启全自动?敏感工具将不再逐次确认(不可逆操作仍需你执行)(y/N)')
      if (!answer.trim().toLowerCase().startsWith('y')) {
        store.print('已取消,权限模式保持不变')
        return
      }
      cliGrant = {
        scope: 'session',
        grantedBy: 'ui-confirm',
        reason: '终端二次确认',
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      }
      deps.permissions.mode = 'allow'
      store.print('全自动已开启(30 分钟有效)')
    },
  }

  const handleInput = async (text: string): Promise<boolean> => {
    store.push({ kind: 'user', text })

    const parsed = parseCommand(text)
    if (parsed) {
      const command = findCommand(parsed.name)
      if (!command) {
        store.print(`未知命令 /${parsed.name};输入 /help 查看命令`)
        return false
      }
      await command.run(commandContext, parsed.args)
      return exitRequested
    }

    const controller = new AbortController()
    activeController = controller
    context.signal = controller.signal
    store.setBusy(true)
    store.setSpinner('思考中')
    try {
      const summary = await runTurn(session, text, deps)
      const snap = tracker.snapshot()
      store.push({
        kind: 'summary',
        text: `${summary.iterations} 轮 · in ${summary.usage.inputTokens} / out ${summary.usage.outputTokens} · 累计 in ${snap.inputTokens} / out ${snap.outputTokens}${summary.autoCompacted ? ' · 已压缩上下文' : ''}`,
      })
    }
    catch (error) {
      if (controller.signal.aborted) {
        store.print('已中断;本轮未完成的回复已丢弃')
      }
      else {
        const message = error instanceof Error
          ? error.message
          : String(error)
        store.push({ kind: 'error', text: message })
        if (/auth|api key|credentials|401/i.test(message)) {
          store.print([
            '认证失败:Sigma 的唯一认证方式是 ~/.sigma/credentials.json,请创建或修正它,内容形如:',
            `   ${CREDENTIALS_EXAMPLE}`,
            '(authToken 与 baseURL 按你的网关填写;写完重启 Sigma 生效)',
          ].join('\n'))
        }
      }
    }
    finally {
      activeController = null
      store.setBusy(false)
      store.setSpinner(null)
      persist()
    }
    return exitRequested
  }

  store.push(bannerEntry(authSource))
  if (model.includes('[')) {
    store.push({ kind: 'info', text: `注意:模型名 "${model}" 含 [xx] 别名后缀,部分网关不接受;若报"模型不存在"请用 /model 或 --model 覆盖` })
  }

  instance = render(
    <SigmaApp
      store={store}
      callbacks={{
        onSubmit: handleInput,
        onAbort: () => {
          activeController?.abort()
          store.cancelPendingPermission()
          store.cancelPendingChoice()
        },
        onExit: () => {
          instance?.unmount()
        },
        getStatusLine: () => {
          const tokens = estimateTokens(session.messages)
          const branchPart = branch !== '-'
            ? ` · ${branch}`
            : ''
          return `会话 ${session.id.slice(0, 8)} · ${session.messages.length} 条 · 上下文 ~${tokens} tok${branchPart}`
        },
      }}
    />,
    { exitOnCtrlC: false },
  )

  // 未配置凭证时,启动后立即进入交互式配置(busy 态挡住普通输入,直到完成或跳过)
  if (authSource === '未配置') {
    store.setBusy(true)
    store.setSpinner('等待凭证配置')
    void runCredentialSetup().finally(() => {
      store.setBusy(false)
      store.setSpinner(null)
    })
  }

  await instance.waitUntilExit()
  console.log('再见')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
