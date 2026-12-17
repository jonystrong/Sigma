// @env node
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { similarity } from './locate'

interface SkillRef {
  name: string
  description?: string
  path: string
}

export interface CapabilityReport {
  tools: string[]
  skills: SkillRef[]
  mcps: string[]
}

export interface CapabilityHit {
  kind: 'skill' | 'tool' | 'mcp' | 'cli'
  name: string
  detail?: string
  score: number
}

/** 命中阈值:低于这个分数就不算"可复用",免得模型被噪声推着乱用 */
export const CAPABILITY_THRESHOLD = 0.34

const MAX_HITS = 5

/** 扫 skill 的默认位置:项目内优先,用户级兜底(和平台 skill 的搜索顺序一致) */
function defaultSkillDirs(cwd: string): string[] {
  return [
    join(cwd, '.claude', 'skills'),
    join(cwd, '.agents', 'skills'),
    join(homedir(), '.sigma', 'skills'),
    join(homedir(), '.claude', 'skills'),
  ]
}

/** 只读文件头:frontmatter 就在最前面,没必要把整篇 skill 拉进来 */
async function readSkillRef(dir: string, name: string): Promise<SkillRef | null> {
  const path = join(dir, name, 'SKILL.md')
  const raw = await readFile(path, 'utf8').then(
    text => text.slice(0, 4000),
    () => null,
  )
  if (raw == null)
    return null
  const description = raw.split('\n')
    .find(line => line.startsWith('description:'))
    ?.slice('description:'.length)
    .trim()
  return {
    name,
    ...(description
      ? { description }
      : {}),
    path,
  }
}

export interface ProbeOptions {
  cwd: string
  /** 已注册工具名(来自 ToolRegistry) */
  toolNames: string[]
  mcpNames?: string[]
  skillDirs?: string[]
}

/**
 * 能力探测:把"本地已经有什么"摊成一张表。
 * 只读目录与注册表,不执行任何东西:它的用途是让模型先想到复用,而不是自己从头写。
 */
export async function probeCapabilities(options: ProbeOptions): Promise<CapabilityReport> {
  const dirs = options.skillDirs ?? defaultSkillDirs(resolve(options.cwd))
  const skills: SkillRef[] = []
  for (const dir of dirs) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory())
        continue
      if (skills.some(item => item.name === entry.name))
        continue
      const ref = await readSkillRef(dir, entry.name)
      if (ref)
        skills.push(ref)
    }
  }
  return {
    tools: [
      ...new Set(options.toolNames),
    ],
    skills,
    mcps: [
      ...new Set(options.mcpNames ?? []),
    ],
  }
}

function scoreOf(name: string, description: string, need: string): number {
  const byName = similarity(name, need)
  const byDescription = description
    ? Math.max(similarity(description.slice(0, 240), need), bigramOverlap(description, need))
    : 0
  return Math.round(Math.max(byName, byDescription * 0.9) * 100) / 100
}

/**
 * 中文按词切不开:"优化简历" 与 "简历优化" 的 token 交集是 0,编辑距离也很低,
 * 但二字组几乎重合。所以补一层 bigram 覆盖,避免中文需求永远命不中中文描述。
 */
function bigramOverlap(text: string, need: string): number {
  const wanted = [
    ...compact(need),
  ]
  if (wanted.length < 2)
    return 0
  const haystack = compact(text)
  const grams: string[] = []
  for (let i = 0; i < wanted.length - 1; i++)
    grams.push(`${wanted[i]}${wanted[i + 1]}`)
  const hit = grams.filter(gram => haystack.includes(gram)).length
  return hit / grams.length
}

function compact(value: string): string {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
}

/**
 * 按需求找可复用项:skill / 工具 / MCP 一起排,分数说话。
 * 返回空数组是一个有效结论:"本地没有可复用的",模型据此才允许自建。
 */
export function matchCapabilities(
  report: CapabilityReport,
  need: string,
  limit = MAX_HITS,
): CapabilityHit[] {
  const hits: CapabilityHit[] = []
  for (const skill of report.skills) {
    const score = scoreOf(skill.name, skill.description ?? '', need)
    if (score >= CAPABILITY_THRESHOLD) {
      hits.push({
        kind: 'skill',
        name: skill.name,
        ...(skill.description
          ? { detail: skill.description }
          : {}),
        score,
      })
    }
  }
  for (const tool of report.tools) {
    const score = similarity(tool, need)
    if (score >= CAPABILITY_THRESHOLD)
      hits.push({ kind: 'tool', name: tool, score })
  }
  for (const mcp of report.mcps) {
    const score = similarity(mcp, need)
    if (score >= CAPABILITY_THRESHOLD)
      hits.push({ kind: 'mcp', name: mcp, score })
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit)
}

/** 一行结论:有可复用项就点名,没有就明说"没有",不留中间态 */
export function describeCapabilities(hits: CapabilityHit[]): string {
  if (hits.length === 0)
    return '本地没有可复用的 skill/工具/MCP,可以自建'
  return `可复用:${hits.map(hit => `${hit.kind}:${hit.name}(${hit.score})`).join('、')}`
}
