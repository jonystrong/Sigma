// @env node
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { SYSTEM_PROMPT } from './system'

const execFileAsync = promisify(execFile)

const MAX_FILE_CHARS = 4000
const MAX_TOTAL_CHARS = 12000
const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md']
const BOUNDARY = '__DYNAMIC_BOUNDARY__'

export interface PromptContext {
  cwd: string
  toolNames: string[]
}

export async function buildSystemPrompt(ctx: PromptContext): Promise<string> {
  const dynamic = [
    `环境:${process.platform} · Node ${process.version} · 今天 ${new Date().toISOString().slice(0, 10)}`,
    `当前目录:${ctx.cwd}`,
    `已加载工具:${ctx.toolNames.join(', ') || '(无)'}`,
    await gitSnapshot(ctx.cwd),
    await collectInstructionFiles(ctx.cwd),
  ].filter(Boolean)

  return `${SYSTEM_PROMPT}\n\n${BOUNDARY}\n${dynamic.join('\n')}`
}

async function gitSnapshot(cwd: string): Promise<string> {
  const branch = await gitBranch(cwd)
  if (branch === '-') {
    return 'git:不可用或非 git 仓库'
  }
  try {
    const { stdout: status } = await execFileAsync('git', ['status', '--porcelain'], { cwd, timeout: 2000 })
    const changed = status.trim()
      ? status.trim().split('\n').length
      : 0
    return `git:分支 ${branch} · 变更 ${changed} 文件`
  }
  catch {
    return 'git:不可用或非 git 仓库'
  }
}

/** 当前分支名;非 git 环境返回 "-"(横幅/状态行复用) */
export async function gitBranch(cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeout: 2000 })
    return stdout.trim() || '-'
  }
  catch {
    return '-'
  }
}

/** 从 cwd 沿祖先链向上;返回顺序为 cwd → 根 */
function ancestorChain(cwd: string): string[] {
  const chain: string[] = []
  let dir = cwd
  while (true) {
    chain.push(dir)
    const parent = dirname(dir)
    if (parent === dir)
      break
    dir = parent
  }
  return chain
}

async function loadSection(file: string, seen: Set<string>): Promise<string | null> {
  const content = await readFile(file, 'utf8').catch(() => null)
  if (content == null)
    return null
  const hash = createHash('sha256').update(content).digest('hex')
  if (seen.has(hash))
    return null
  seen.add(hash)
  const clipped = content.length > MAX_FILE_CHARS
    ? `${content.slice(0, MAX_FILE_CHARS)}\n[已截断]`
    : content
  return `# ${file}\n${clipped}`
}

/**
 * 指令文件发现:从 cwd 沿祖先链向上收集 AGENTS.md / CLAUDE.md,
 * 根目录优先;内容 hash 去重;单文件截断 4000 字符、总量 12000。
 */
export async function collectInstructionFiles(cwd: string): Promise<string> {
  const sections: string[] = []
  const seen = new Set<string>()
  let total = 0

  for (const ancestor of ancestorChain(cwd).reverse()) {
    for (const name of INSTRUCTION_FILES) {
      const section = await loadSection(join(ancestor, name), seen)
      if (!section)
        continue
      const budget = MAX_TOTAL_CHARS - total
      if (budget <= 0)
        return formatInstructions(sections)
      sections.push(section.slice(0, budget))
      total += Math.min(section.length, budget)
    }
  }
  return formatInstructions(sections)
}

function formatInstructions(sections: string[]): string {
  return sections.length > 0
    ? `项目指令文件:\n${sections.join('\n\n')}`
    : ''
}
