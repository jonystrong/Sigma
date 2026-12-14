import type { Sensitivity } from './types'
import { maxSensitivity } from './types'

/**
 * 命令风险分类:把"一条 shell 命令"映射到敏感度。
 * bash 是通用工具,单个 requiredPermission 无法表达"这条命令不可逆",
 * 所以在工具声明之外再做一层内容判定:门才能拦住 rm -rf / 这类动作。
 */
interface Rule {
  pattern: RegExp
  why: string
}

/** 非 rm 类的不可逆特征(rm 单独按 token 判,避免正则回溯) */
const IRREVERSIBLE_RULES: Rule[] = [
  { pattern: /\bgit\s+push\b[^\n]*(?:--force\b|\s-f\b)/i, why: '强制推送会改写远端历史' },
  { pattern: /\bgit\s+reset\s+--hard\b/i, why: '硬重置会丢弃未提交改动' },
  { pattern: /\bgit\s+clean\s+-[a-z]*f/i, why: '清理未跟踪文件不可恢复' },
  { pattern: /\b(?:curl|wget)\b[^|\n]*\|\s*(?:ba|z)?sh\b/i, why: '下载即执行,内容未经审阅' },
  { pattern: /\bmkfs(?:\.\w+)?\b|\bdd\s+if=/i, why: '磁盘级写入' },
  { pattern: /\bchmod\s+(?:-R\s+)?777\b/i, why: '放开全局读写权限' },
  { pattern: /\b(?:shutdown|reboot)\b|\btaskkill\s+\/f\s+\/im\b/i, why: '中断系统或强杀进程' },
  { pattern: /\bnpm\s+publish\b|\bcargo\s+publish\b/i, why: '对外发布不可撤回' },
  { pattern: /\bDROP\s+(?:TABLE|DATABASE)\b/i, why: '数据库不可逆删除' },
  { pattern: /\btruncate\s+table\b/i, why: '清空数据表' },
]

/** 明确"只读/可回退"的命令前缀:命中则降为 reversible */
const REVERSIBLE_PREFIXES = [
  'ls',
  'pwd',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'rg',
  'find',
  'git status',
  'git log',
  'git diff',
  'git branch',
  'git show',
  'node --version',
  'npm ls',
  'pnpm ls',
  'tsc --noEmit',
]

export interface CommandRisk {
  sensitivity: Sensitivity
  /** 命中不可逆规则时的原因,用于 handoff 文案 */
  why?: string
}

/** rm 的风险不用正则(恶意 flag 串会触发回溯),拆 token 判断目标 */
function rmRisk(segment: string): CommandRisk | null {
  const tokens = segment.split(/\s+/).filter(Boolean)
  // sudo/doas 提权后面的 rm 才是真正要判定的命令
  const start = tokens[0] === 'sudo' || tokens[0] === 'doas'
    ? 1
    : 0
  if (tokens[start] !== 'rm')
    return null
  const rest = tokens.slice(start + 1)
  const flags = rest.filter(token => token.startsWith('-')).join('')
  if (!/r/i.test(flags))
    return null
  for (const target of rest.filter(token => !token.startsWith('-'))) {
    const home = target === '~' || target.startsWith('~/') || target === '$HOME' || target.startsWith('$HOME/')
    const userDir = target === '/home' || target.startsWith('/home/') || target === '/Users' || target.startsWith('/Users/')
    if (target === '/' || target.startsWith('/*'))
      return { sensitivity: 'irreversible', why: '递归删除根目录' }
    if (home)
      return { sensitivity: 'irreversible', why: '递归删除家目录' }
    if (userDir)
      return { sensitivity: 'irreversible', why: '递归删除用户目录' }
  }
  return { sensitivity: 'sensitive', why: '递归删除(目标在工作区内)' }
}

function isReversibleSegment(segment: string): boolean {
  return REVERSIBLE_PREFIXES.some(prefix => segment === prefix || segment.startsWith(`${prefix} `))
}

/** 分号/&&/管道拼接的命令逐段判定,任一段不可逆则整体不可逆 */
export function classifyCommand(command: string): CommandRisk {
  const trimmed = command.trim()
  if (!trimmed)
    return { sensitivity: 'sensitive' }

  for (const rule of IRREVERSIBLE_RULES) {
    if (rule.pattern.test(trimmed))
      return { sensitivity: 'irreversible', why: rule.why }
  }

  const segments = trimmed
    .split(/&&|\|\||;|\|/)
    .map(part => part.trim())
    .filter(Boolean)

  for (const segment of segments) {
    const risk = rmRisk(segment)
    if (risk?.sensitivity === 'irreversible')
      return risk
  }

  if (segments.length > 0 && segments.every(isReversibleSegment))
    return { sensitivity: 'reversible' }

  return { sensitivity: 'sensitive' }
}

/** 工具声明 + 命令内容 → 最终敏感度(取更高一档,不允许降级) */
export function effectiveSensitivity(
  tool: string,
  input: unknown,
  declared?: Sensitivity,
): Sensitivity {
  const base: Sensitivity = declared ?? 'sensitive'
  if (tool !== 'bash' && tool !== 'node_repl')
    return base
  const command = (input as { command?: unknown } | null)?.command
  if (typeof command !== 'string')
    return base
  return maxSensitivity(base, classifyCommand(command).sensitivity)
}
