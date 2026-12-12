import type { TurnDeps } from '../core/loop'
import type { UsageTracker } from '../core/usage'
import type { PermissionMode } from '../permissions/types'
import type { SessionSummary } from '../session/store'
import type { Session } from '../session/types'
import { PERMISSION_ORDER } from '../permissions/types'

/** 命令运行上下文:由 REPL 注入,命令本身不感知终端细节 */
export interface CommandContext {
  session: Session
  tracker: UsageTracker
  deps: TurnDeps
  /** 退出 REPL(由 /exit 等触发) */
  exit: () => void
  /** 清空会话并重置账本(新会话,旧文件保留在盘上) */
  clear: () => void
  /** 交互式选择并恢复历史会话 */
  resume: () => Promise<void>
}

export interface CommandSpec {
  name: string
  aliases?: string[]
  description: string
  usage?: string
  run: (ctx: CommandContext, args: string[]) => Promise<void> | void
}

/** 帮助文本的操作节(命令节由 formatCommandHelp 从规格表生成) */
const HELP_OPERATIONS = [
  '操作:',
  '  回车               发送输入,开始一个回合',
  '  Ctrl-C(回合进行中) 中断当前回合,半截回复按契约丢弃',
  '  Ctrl-C(空闲时)     退出 Sigma',
  '',
  '权限:默认 workspaceWrite;bash 等危险操作会先询问 y/N,拒绝后模型会收到错误结果并自行改道。',
  '工具行:· 名称 输入 表示调用开始,✓/✗ 表示结果(含耗时)。',
  '会话:每回合自动保存到 ~/.sigma/sessions/;/resume 可恢复(消息与用量一并恢复)。',
].join('\n')

export const COMMANDS: CommandSpec[] = [
  {
    name: 'help',
    description: '显示命令与操作帮助',
    run: () => {
      console.log(`${formatCommandHelp()}\n\n${HELP_OPERATIONS}`)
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
    name: 'cost',
    description: '显示当前会话累计用量(从 assistant 消息内嵌 usage 汇总)',
    run: (ctx) => {
      const snap = ctx.tracker.snapshot()
      const cached = snap.cacheReadTokens != null || snap.cacheCreationTokens != null
      const cacheInfo = cached
        ? ` · cache read ${snap.cacheReadTokens ?? 0} / write ${snap.cacheCreationTokens ?? 0}`
        : ''
      console.log(`会话 ${ctx.session.id.slice(0, 8)} · ${ctx.session.messages.length} 条消息 · in ${snap.inputTokens} / out ${snap.outputTokens} tokens${cacheInfo}`)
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
    name: 'model',
    description: '查看或切换模型',
    usage: '/model [<model-id>]',
    run: (ctx, args) => {
      const target = args[0]
      if (!target) {
        console.log(`当前模型:${ctx.deps.modelId}`)
        return
      }
      ctx.deps.modelId = target
      console.log(`模型已切换:${target}(下一回合生效)`)
    },
  },
  {
    name: 'permissions',
    description: '查看或切换权限模式(readonly / workspaceWrite / dangerFullAccess / prompt / allow)',
    usage: '/permissions [<mode>]',
    run: (ctx, args) => {
      const target = args[0] as PermissionMode | undefined
      if (!target) {
        console.log(`当前模式:${ctx.deps.permissions.mode};可选:${Object.keys(PERMISSION_ORDER).join(' / ')}`)
        return
      }
      if (!(target in PERMISSION_ORDER)) {
        console.log(`未知模式 "${target}";可选:${Object.keys(PERMISSION_ORDER).join(' / ')}`)
        return
      }
      ctx.deps.permissions.mode = target
      console.log(`权限模式已切换:${target}(下一回合生效)`)
    },
  },
  {
    name: 'clear',
    description: '清空当前会话(开始新会话;旧会话文件保留)',
    run: (ctx) => {
      ctx.clear()
      console.log('已开始新会话(用量账本一并重置)')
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
