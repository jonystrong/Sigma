import type { CommandContext } from '../commands'
import type { TurnDeps } from '../core/loop'
import type { AgentEvent } from '../core/types'
import type { PermissionMode } from '../permissions/types'
import type { ToolContext, ToolSpec } from '../tools/types'
// @env node
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline/promises'
import { findCommand, formatResumeRow, parseCommand } from '../commands'
import { DEFAULT_MAX_INPUT_TOKENS, DEFAULT_MAX_MESSAGES, ModelSummarizer } from '../compaction'
import { runTurn } from '../core/loop'
import { UsageTracker } from '../core/usage'
import { connectMcpServer, parseMcpConfig } from '../mcp/client'
import { AnthropicClient, DEFAULT_MAX_TOKENS, DEFAULT_MODEL } from '../model/anthropic'
import { buildSystemPrompt } from '../prompts/build'
import { defaultSessionsDir, listSessions, loadSessionFile, saveSession } from '../session/store'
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
import { buildBanner } from './help'
import { MarkdownSafeBuffer } from './markdown-buffer'
import { CliPrompter } from './prompter'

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

/** 事件流到终端的直出渲染:文本经安全边界按行缓冲,thinking 置灰,工具调用/结果单行提示 */
function createRenderer(): (event: AgentEvent) => void {
  const buffer = new MarkdownSafeBuffer()
  return (event) => {
    switch (event.type) {
      case 'text_delta':
        process.stdout.write(buffer.push(event.text))
        break
      case 'thinking_delta':
        if (event.text)
          process.stdout.write(buffer.push(`\x1B[2m${event.text}\x1B[0m`))
        break
      case 'tool_use':
        process.stdout.write(buffer.flush())
        console.log(`\n\x1B[36m· ${event.name}\x1B[0m ${JSON.stringify(event.input).slice(0, 200)}`)
        break
      case 'tool_result': {
        const mark = event.isError ? '\x1B[31m✗\x1B[0m' : '\x1B[2m✓\x1B[0m'
        const duration = event.durationMs < 1000
          ? `${event.durationMs}ms`
          : `${(event.durationMs / 1000).toFixed(1)}s`
        console.log(`  ${mark} \x1B[2m${event.name} · ${duration}\x1B[0m`)
        break
      }
      case 'message_stop':
        process.stdout.write(buffer.flush())
        break
      default:
        break
    }
  }
}

/** 回合失败如实呈现;中断走单独分支(半截回复已按契约丢弃) */
function handleTurnError(error: unknown, aborted: boolean): void {
  if (aborted) {
    console.log('\n(已中断;本轮未完成的回复已丢弃)')
  }
  else if (error instanceof Error) {
    console.error(`\n[错误] ${error.message}`)
    console.error('(如为认证问题:运行 ant auth login,或设置 ANTHROPIC_API_KEY)')
  }
  else {
    throw error
  }
}

async function loadMcpServers(): Promise<Record<string, { command: string, args?: string[] }>> {
  const file = join(homedir(), '.sigma', 'mcp.json')
  const raw = await readFile(file, 'utf8').catch(() => null)
  if (raw == null)
    return {}
  try {
    return parseMcpConfig(JSON.parse(raw))
  }
  catch (err) {
    console.log(`\x1B[33m~/.sigma/mcp.json 解析失败,已忽略 MCP 配置: ${err instanceof Error
      ? err.message
      : String(err)}\x1B[0m`)
    return {}
  }
}

/** 连接 ~/.sigma/mcp.json 配置的 MCP 服务器;失败显式跳过,不崩溃 */
async function connectConfiguredMcp(registry: ToolRegistry): Promise<void> {
  for (const [name, config] of Object.entries(await loadMcpServers())) {
    try {
      const result = await connectMcpServer(name, config, registry, { deferred: true })
      console.log(`\x1B[2mMCP ${name}: ${result.tools.length} 个工具(延迟载入)\x1B[0m`)
    }
    catch (error) {
      console.log(`\x1B[33mMCP ${name} 连接失败,已跳过: ${error instanceof Error
        ? error.message
        : String(error)}\x1B[0m`)
    }
  }
}

/** 会话恢复:列出最近会话,按序号载入(消息与用量一并恢复) */
async function resumeSession(
  rl: ReturnType<typeof createInterface>,
  session: Parameters<CommandContext['clear']> extends never ? never : { id: string, createdAt: string, messages: unknown[] },
  tracker: UsageTracker,
): Promise<void> {
  const sessions = await listSessions()
  if (sessions.length === 0) {
    console.log('没有历史会话(~/.sigma/sessions/ 为空)')
    return
  }
  console.log('最近会话:')
  sessions.slice(0, 10).forEach((summary, index) => {
    console.log(`  ${formatResumeRow(index, summary)}`)
  })
  const answer = await rl.question('输入序号恢复,回车取消: ')
  const index = Number(answer.trim()) - 1
  const target = Number.isInteger(index) && index >= 0
    ? sessions.slice(0, 10)[index]
    : undefined
  if (!target) {
    console.log('已取消')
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
    console.log(`已恢复 ${session.messages.length} 条消息 · in ${tracker.snapshot().inputTokens} / out ${tracker.snapshot().outputTokens} tokens`)
  }
  catch (error) {
    console.error(`\x1B[31m恢复失败(文件未载入): ${error instanceof Error
      ? error.message
      : String(error)}\x1B[0m`)
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  const model = options.model ?? process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL
  const mode: PermissionMode = options.mode ?? 'workspaceWrite'

  const client = new AnthropicClient({
    ...(options.baseURL
      ? { baseURL: options.baseURL }
      : {}),
  })

  const session = createSession()
  const tracker = new UsageTracker()
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const prompter = new CliPrompter(rl)
  const context: ToolContext = {
    cwd: process.cwd(),
    env: {},
    signal: undefined,
  }

  // registry 是可变对象,先建 deps 再往里注册工具,避免引用先后依赖
  const registry = new ToolRegistry()
  const deps: TurnDeps = {
    model: client,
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
    onEvent: createRenderer(),
    autoCompact: {
      maxMessages: DEFAULT_MAX_MESSAGES,
      maxInputTokens: DEFAULT_MAX_INPUT_TOKENS,
      summarizer: new ModelSummarizer(client, () => deps.modelId),
    },
  }

  for (const tool of CORE_TOOLS)
    registry.register(tool)
  for (const tool of DEFERRED_TOOLS)
    registry.register(tool, { deferred: true })
  registry.register(createAgentTool({
    client,
    getModelId: () => deps.modelId,
    parentRegistry: registry,
    maxTokens: DEFAULT_MAX_TOKENS,
  }))
  registry.register(createToolSearchTool(registry))
  deps.system = await buildSystemPrompt({
    cwd: context.cwd,
    toolNames: registry.names(),
  })

  await connectConfiguredMcp(registry)

  console.log(buildBanner({ model, mode, cwd: context.cwd }))
  console.log(`\x1B[2m/help 帮助 · /exit 退出 · 回合中 Ctrl-C 中断\x1B[0m`)
  if (model.includes('[')) {
    console.log(`\x1B[33m注意:模型名 "${model}" 含 [xx] 别名后缀,部分网关不接受;若报"模型不存在"请用 --model <id> 覆盖\x1B[0m`)
  }

  await runRepl({
    rl,
    deps,
    session,
    tracker,
    context,
    prompter,
  })
}

/** REPL 主循环:命令分发 + 回合执行 + 自动保存 */
async function runRepl(state: {
  rl: ReturnType<typeof createInterface>
  deps: TurnDeps
  session: ReturnType<typeof createSession>
  tracker: UsageTracker
  context: ToolContext
  prompter: CliPrompter
}): Promise<void> {
  const { rl, deps, session, tracker, context, prompter } = state
  let controller: AbortController | null = null
  let exitRequested = false

  rl.on('SIGINT', () => {
    if (controller) {
      controller.abort()
      prompter.cancelPending()
    }
    else {
      // 空闲时 Ctrl-C:关闭接口,挂起的 question 会 reject,循环自然退出
      rl.close()
    }
  })
  // stdin EOF/关闭:不 process.exit(避免截断缓冲输出),由挂起 question 的 rejection 走正常退出路径

  const persist = (): void => {
    saveSession(session, defaultSessionsDir()).catch((err) => {
      console.error(`\x1B[33m[会话保存失败] ${err instanceof Error
        ? err.message
        : String(err)}\x1B[0m`)
    })
  }

  const commandContext: CommandContext = {
    session,
    tracker,
    deps,
    exit: () => {
      exitRequested = true
    },
    clear: () => {
      Object.assign(session, createSession())
      tracker.reset()
    },
    resume: () => resumeSession(rl, session, tracker),
  }

  while (true) {
    let input: string
    try {
      input = await rl.question('\n❯ ')
    }
    catch {
      break
    }
    if (!input.trim())
      continue

    if (await tryCommand(input, commandContext)) {
      if (exitRequested)
        break
      continue
    }

    controller = new AbortController()
    context.signal = controller.signal
    try {
      const summary = await runTurn(session, input, deps)
      printTurnSummary(summary, tracker)
    }
    catch (error) {
      handleTurnError(error, controller.signal.aborted)
    }
    finally {
      controller = null
      persist()
    }
  }
  rl.close()
}

/** 命令分发;返回是否作为命令处理过 */
async function tryCommand(input: string, ctx: CommandContext): Promise<boolean> {
  const parsed = parseCommand(input)
  if (!parsed)
    return false
  const command = findCommand(parsed.name)
  if (!command) {
    console.log(`未知命令 /${parsed.name};输入 /help 查看命令`)
    return true
  }
  await command.run(ctx, parsed.args)
  return true
}

function printTurnSummary(summary: { iterations: number, usage: { inputTokens: number, outputTokens: number }, autoCompacted: boolean }, tracker: UsageTracker): void {
  const snap = tracker.snapshot()
  console.log(`\x1B[2m\n── ${summary.iterations} 轮 · in ${summary.usage.inputTokens} / out ${summary.usage.outputTokens} · 累计 in ${snap.inputTokens} / out ${snap.outputTokens}${summary.autoCompacted ? ' · 已压缩上下文' : ''} ──\x1B[0m`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
