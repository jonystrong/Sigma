import type { TurnDeps } from '../core/loop'
import type { UsageTracker } from '../core/usage'
import type { PermissionMode } from '../permissions/types'
import type { SessionSummary } from '../session/store'
import type { Session } from '../session/types'
import { maybeAutoCompact } from '../compaction'
import { PERMISSION_ORDER } from '../permissions/types'
import { probeCapabilities } from '../pipeline/capability'

/** 命令运行上下文:由 REPL 注入,命令本身不感知终端细节 */
export interface CommandContext {
  session: Session
  tracker: UsageTracker
  deps: TurnDeps
  /** 输出一行或多行文本(由 UI 层决定呈现方式,命令内禁止直接 console) */
  print: (text: string) => void
  /** 退出 REPL(由 /exit 等触发) */
  exit: () => void
  /** 清空会话并重置账本(新会话,旧文件保留在盘上) */
  clear: () => void
  /** 交互式选择并恢复历史会话 */
  resume: () => Promise<void>
  /** 把模型选择持久化到 ~/.sigma/config.json 的 model 字段 */
  persistModel: (id: string) => Promise<void>
  /** 把用户自定义模型列表持久化到 config.json 的 models 字段 */
  persistModelList: (models: string[]) => Promise<void>
  /** 用户自定义模型列表(可变;/model add|remove 会同步更新) */
  modelCandidates: string[]
  /** 交互式配置网关凭证(token/baseURL,写入 credentials.json 并重建客户端) */
  login: () => Promise<void>
  /**
   * 申请切到全自动(allow)。必须由宿主发出二次确认,
   * 命令层不得直接改 deps.permissions.mode:受控边界只开在 UI 上。
   */
  requestAutoMode: () => Promise<void>
  /** 从断点继续被暂停的回合;传 discard 则放弃断点 */
  continueTurn: (args?: string[]) => Promise<void>
}

export interface CommandSpec {
  name: string
  aliases?: string[]
  description: string
  usage?: string
  run: (ctx: CommandContext, args: string[]) => Promise<void> | void
}

function showModels(ctx: CommandContext): void {
  ctx.print(`当前模型:${ctx.deps.modelId}`)
  ctx.print(`我的模型:${ctx.modelCandidates.join(' / ') || '(空,用 /model add <id> 添加)'}`)
  ctx.print('管理:/model add <id> · /model remove <id> · 切换:/model <id>')
}

async function addModel(ctx: CommandContext, target?: string): Promise<void> {
  if (!target) {
    ctx.print('用法:/model add <model-id>')
    return
  }
  if (ctx.modelCandidates.includes(target)) {
    ctx.print(`${target} 已在列表中;当前:${ctx.modelCandidates.join(' / ')}`)
    return
  }
  const models = [...ctx.modelCandidates, target]
  try {
    await ctx.persistModelList(models)
    ctx.modelCandidates = models
    ctx.print(`已添加 ${target};当前列表:${models.join(' / ')}`)
  }
  catch (error) {
    ctx.print(`添加失败(持久化写入出错): ${error instanceof Error
      ? error.message
      : String(error)}`)
  }
}

async function removeModel(ctx: CommandContext, target?: string): Promise<void> {
  if (!target) {
    ctx.print('用法:/model remove <model-id>')
    return
  }
  if (!ctx.modelCandidates.includes(target)) {
    ctx.print(`列表中没有 ${target};当前:${ctx.modelCandidates.join(' / ') || '(空)'}`)
    return
  }
  const models = ctx.modelCandidates.filter(id => id !== target)
  try {
    await ctx.persistModelList(models)
    ctx.modelCandidates = models
    const note = ctx.deps.modelId === target
      ? '(当前模型不受影响)'
      : ''
    ctx.print(`已移除 ${target};当前列表:${models.join(' / ') || '(空)'}${note}`)
  }
  catch (error) {
    ctx.print(`移除失败(持久化写入出错): ${error instanceof Error
      ? error.message
      : String(error)}`)
  }
}

async function switchModel(ctx: CommandContext, switchTo: string): Promise<void> {
  ctx.deps.modelId = switchTo
  try {
    await ctx.persistModel(switchTo)
    if (!ctx.modelCandidates.includes(switchTo)) {
      const models = [...ctx.modelCandidates, switchTo]
      await ctx.persistModelList(models)
      ctx.modelCandidates = models
    }
    ctx.print(`模型已切换:${switchTo}(已持久化,下一回合生效)`)
  }
  catch (error) {
    ctx.print(`模型已切换:${switchTo}(下一回合生效;持久化失败: ${error instanceof Error
      ? error.message
      : String(error)})`)
  }
}

/** 帮助文本的操作节(命令节由 formatCommandHelp 从规格表生成) */
const HELP_OPERATIONS = [
  '操作:',
  '  回车               发送输入,开始一个回合',
  '  Ctrl-C(回合进行中) 暂停当前回合:断点与半截计划落盘,/continue 可接着跑',
  '  Ctrl-C(空闲时)     退出 Sigma',
  '',
  '权限:默认 workspaceWrite;bash 等危险操作会先询问 y/N,拒绝后模型会收到错误结果并自行改道。',
  '工具行:· 名称 输入 表示调用开始,✓/✗ 表示结果(含耗时)。',
  '会话:每回合自动保存到 ~/.sigma/sessions/;/resume 可恢复(消息与用量一并恢复);断点见 /continue。',
].join('\n')

export const COMMANDS: CommandSpec[] = [
  {
    name: 'help',
    description: '显示命令与操作帮助',
    run: (ctx) => {
      ctx.print(`${formatCommandHelp()}\n\n${HELP_OPERATIONS}`)
    },
  },
  {
    name: 'exit',
    aliases: ['quit'],
    description: '退出 Sigma',
    run: (ctx) => {
      ctx.exit()
    },
  },
  {
    name: 'login',
    description: '交互式配置网关凭证(token 与 baseURL,写入 credentials.json 并立即生效)',
    run: async (ctx) => {
      await ctx.login()
    },
  },
  {
    name: 'cost',
    description: '显示当前会话累计用量(从 assistant 消息内嵌 usage 汇总)',
    run: (ctx) => {
      const snap = ctx.tracker.snapshot()
      const cached = snap.cacheReadTokens != null || snap.cacheCreationTokens != null
      const cacheInfo = cached
        ? ` · cache read ${snap.cacheReadTokens ?? 0} / write ${snap.cacheCreationTokens ?? 0}`
        : ''
      ctx.print(`会话 ${ctx.session.id.slice(0, 8)} · ${ctx.session.messages.length} 条消息 · in ${snap.inputTokens} / out ${snap.outputTokens} tokens${cacheInfo}`)
    },
  },
  {
    name: 'resume',
    description: '列出历史会话并选择一个恢复(消息与用量一并恢复)',
    run: async (ctx) => {
      await ctx.resume()
    },
  },
  {
    name: 'compact',
    description: '手动压缩当前会话上下文(归档原文进记忆库,替换为带指针的摘要)',
    run: async (ctx) => {
      const config = ctx.deps.autoCompact
      if (!config?.memory) {
        ctx.print('当前会话未接入记忆库,无法压缩(压缩必须先归档原文,宁可上下文变长也不丢原文)')
        return
      }
      const compacted = await maybeAutoCompact(ctx.session, config, ctx.tracker, { force: true })
      ctx.print(compacted
        ? `已压缩:原文已完整归档,上下文替换为带指针的摘要(现存 ${ctx.session.messages.length} 条消息)`
        : '没有可压缩的内容(消息太少或找不到安全切点)')
    },
  },
  {
    name: 'skill',
    description: '列出已安装的 skill 与添加方法(<name>/SKILL.md 放进 skills 目录即可)',
    run: async (ctx) => {
      const report = await probeCapabilities({ cwd: ctx.session.cwd ?? '', toolNames: [] })
      if (report.skills.length === 0) {
        ctx.print('尚未发现任何 skill。添加方法:把 <name>/SKILL.md(frontmatter 含 name 与 description)放进以下任一目录:项目 .claude/skills/ · ~/.claude/skills/ · ~/.sigma/skills/')
        return
      }
      ctx.print(`已安装 ${report.skills.length} 个 skill:`)
      for (const skill of report.skills) {
        const detail = skill.description
          ? ` · ${skill.description}`
          : ''
        ctx.print(`  · ${skill.name}${detail}(${skill.path})`)
      }
      ctx.print('添加:把 <name>/SKILL.md 放进项目 .claude/skills/ 或 ~/.claude/skills/、~/.sigma/skills/,下次能力探测即可发现')
    },
  },
  {
    name: 'continue',
    aliases: ['cont'],
    description: '从断点继续被暂停的回合(/continue discard 放弃断点)',
    usage: '/continue [discard]',
    run: async (ctx, args) => {
      await ctx.continueTurn(args)
    },
  },
  {
    name: 'model',
    description: '管理你的模型列表:查看 / add 添加 / remove 删除 / 直接切换',
    usage: '/model [add|remove] [<model-id>]',
    run: async (ctx, args) => {
      const [sub, target] = args
      if (!sub) {
        showModels(ctx)
        return
      }
      if (sub === 'add') {
        await addModel(ctx, target)
        return
      }
      if (sub === 'remove') {
        await removeModel(ctx, target)
        return
      }
      await switchModel(ctx, sub)
    },
  },
  {
    name: 'permissions',
    description: '查看或切换权限模式(readonly / workspaceWrite / dangerFullAccess / prompt / allow)',
    usage: '/permissions [<mode>]',
    run: async (ctx, args) => {
      const target = args[0] as PermissionMode | undefined
      if (!target) {
        ctx.print(`当前模式:${ctx.deps.permissions.mode};可选:${Object.keys(PERMISSION_ORDER).join(' / ')}`)
        return
      }
      if (!(target in PERMISSION_ORDER)) {
        ctx.print(`未知模式 "${target}";可选:${Object.keys(PERMISSION_ORDER).join(' / ')}`)
        return
      }
      if (target === 'allow') {
        // 全自动必须用户二次确认;命令只发起申请,不直接生效
        await ctx.requestAutoMode()
        ctx.print('已发出全自动授权申请,请在确认卡片上同意后才生效')
        return
      }
      ctx.deps.permissions.mode = target
      ctx.print(`权限模式已切换:${target}(下一回合生效)`)
    },
  },
  {
    name: 'clear',
    description: '清空当前会话(开始新会话;旧会话文件保留)',
    run: (ctx) => {
      ctx.clear()
      ctx.print('已开始新会话(用量账本一并重置)')
    },
  },
]

export function parseCommand(input: string): { name: string, args: string[] } | null {
  if (!input.startsWith('/'))
    return null
  const parts = input.trim().split(/\s+/)
  const name = parts[0]?.slice(1)
  if (!name)
    return null
  return {
    name,
    args: parts.slice(1),
  }
}

export function findCommand(name: string): CommandSpec | undefined {
  return COMMANDS.find(cmd => cmd.name === name || cmd.aliases?.includes(name))
}

/** 帮助文本的命令节:从规格表生成(单一来源) */
export function formatCommandHelp(): string {
  const lines = ['命令:']
  for (const cmd of COMMANDS) {
    const names = [
      cmd.name,
      ...(cmd.aliases ?? []),
    ].map(n => `/${n}`).join(' ')
    const usage = cmd.usage
      ? `  ${cmd.usage}`
      : ''
    lines.push(`  ${names.padEnd(16)} ${cmd.description}${usage}`)
  }
  return lines.join('\n')
}

export function formatResumeRow(index: number, summary: SessionSummary): string {
  return `${String(index + 1).padEnd(4)}${summary.id.slice(0, 8).padEnd(11)}${String(summary.messageCount).padEnd(6)}${summary.preview}`
}
