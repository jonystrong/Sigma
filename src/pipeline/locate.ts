// @env node
import type { LocateCandidate, LocateResult } from './types'
import { readdir, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'

/** 递归扫描时一律跳过的重目录:定位用户输入不是全盘 grep,不该把这些翻个底朝天 */
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'build',
  'release',
  'coverage',
  '.cache',
  '.next',
  '.turbo',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
])

const STOP_TOKENS = new Set([
  'the',
  'and',
  'for',
  'with',
  'file',
  'files',
  'code',
  'src',
  'ts',
  'js',
])

const SYNONYMS: string[][] = [
  ['gate', 'guard'],
  ['permission', '权限'],
  ['memory', '记忆'],
  ['pipeline', '流水线'],
  ['agent', '智能体'],
  ['brief', '摘要'],
]

const LEVEL2_THRESHOLD = 0.5
const LEVEL3_THRESHOLD = 0.6

/** 阈值集中在这里:调阈值是策略变更,要能一眼看到并写进 skill */
export const LevelThresholds = {
  level2: 0.5,
  level3: 0.6,
} as const
const TOP_CANDIDATES = 3
const MAX_DEPTH = 4
const FULL_TREE_DEPTH = 6
const NODE_BUDGET = 4000

export interface LocateOptions {
  cwd: string
  /** 历史记忆里提到过的路径:第 3 级的补充来源 */
  memoryHits?: string[]
  maxDepth?: number
  nodeBudget?: number
}

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9\u4E00-\u9FA5]+/)
    .filter(token => token.length >= 2 && !STOP_TOKENS.has(token))
}

function levenshtein(a: string, b: string): number {
  if (a === b)
    return 0
  if (a.length === 0)
    return b.length
  if (b.length === 0)
    return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [
      i,
    ]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1]
        ? 0
        : 1
      next[j] = Math.min((prev[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost)
    }
    prev = next
  }
  return prev[b.length] ?? Math.max(a.length, b.length)
}

/**
 * 命名相似度 = token 交集 0.6 + 编辑距离 0.3 + 同义词表 0.1。
 * 只看名字,不看内容:内容是 grep 的活,这里只回答"该看哪个文件"。
 */
export function similarity(a: string, b: string): number {
  if (a.toLowerCase() === b.toLowerCase())
    return 1
  const left = tokens(a)
  const right = tokens(b)
  const overlap = left.length === 0 || right.length === 0
    ? 0
    : left.filter(token => right.some(other => other === token || other.includes(token) || token.includes(other))).length / Math.max(left.length, right.length)
  const dist = levenshtein(a.toLowerCase(), b.toLowerCase())
  const closeness = 1 - dist / Math.max(a.length, b.length, 1)
  const lowered = `${a.toLowerCase()} ${b.toLowerCase()}`
  const synonym = SYNONYMS.some(pair => pair.every(word => lowered.includes(word)))
    ? 1
    : 0
  const score = overlap * 0.6 + closeness * 0.3 + synonym * 0.1
  return Math.round(score * 100) / 100
}

/**
 * 目录打分:目录名与整句比一次,再与每个关键词各比一次取最高。
 * 用户说"engine 那个模块",目录叫 engine 就该进去;整句比会被多余词拉低到不命中。
 */
function dirScore(name: string, wanted: string): number {
  const scores = [
    similarity(name, wanted),
    ...tokens(wanted).map(token => similarity(name, token)),
  ]
  return Math.max(...scores)
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then(info => info.isFile()).catch(() => false)
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true).catch(() => false)
}

async function readdirSafe(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true })
  }
  catch {
    return []
  }
}

/** 单层目录的子目录入队:跳过重目录,越界深度不再下探 */
function pushSubdir(
  queue: { dir: string, depth: number }[],
  name: string,
  full: string,
  depth: number,
  maxDepth: number,
): void {
  if (SKIP_DIRS.has(name) || depth + 1 >= maxDepth)
    return
  queue.push({ dir: full, depth: depth + 1 })
}

/** 单个文件名打分;低于第 2 级阈值的不算候选,免得候选表被噪声塞满 */
function candidateOf(full: string, name: string, target: string): LocateCandidate | undefined {
  const score = similarity(name, target)
  if (score < LEVEL2_THRESHOLD)
    return undefined
  return { path: full, score, why: `文件名相似度 ${score}` }
}

/** 递归找与目标名字最像的文件;超出深度/节点预算就收手,绝不无界遍历 */
async function searchTree(
  root: string,
  target: string,
  options: { depth: number, budget: number },
): Promise<{ best?: LocateCandidate, near: LocateCandidate[], scanned: number }> {
  const near: LocateCandidate[] = []
  let scanned = 0
  const queue: { dir: string, depth: number }[] = [
    { dir: root, depth: 0 },
  ]

  while (queue.length > 0 && scanned < options.budget) {
    const current = queue.shift()
    if (!current)
      break
    const entries = await readdirSafe(current.dir)
    for (const entry of entries) {
      if (entry.isDirectory())
        pushSubdir(queue, entry.name, join(current.dir, entry.name), current.depth, options.depth)
    }
    const files = entries.filter(entry => entry.isFile())
    for (const file of files.slice(0, Math.max(0, options.budget - scanned))) {
      scanned++
      const candidate = candidateOf(join(current.dir, file.name), file.name, target)
      if (candidate)
        near.push(candidate)
    }
  }

  near.sort((a, b) => b.score - a.score)
  const best = near[0]
  return {
    ...(best
      ? { best }
      : {}),
    near: near.slice(0, TOP_CANDIDATES),
    scanned,
  }
}

/** 第 2 级:只看最外层目录,命中就进去递归一层,不越过用户给的线索瞎扫 */
async function lookupTopLevel(
  cwd: string,
  wanted: string,
  candidates: LocateCandidate[],
  options: LocateOptions,
): Promise<LocateCandidate | null> {
  let entries: { name: string, isDirectory: () => boolean }[]
  try {
    entries = await readdir(cwd, { withFileTypes: true })
  }
  catch {
    return null
  }
  const topDirs = entries
    .filter(entry => entry.isDirectory() && !SKIP_DIRS.has(entry.name))
    .map(entry => ({
      name: entry.name,
      score: dirScore(entry.name, wanted),
    }))
    .filter(item => item.score >= LEVEL2_THRESHOLD)
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP_CANDIDATES)

  for (const dir of topDirs) {
    const found = await searchTree(join(cwd, dir.name), wanted, {
      depth: options.maxDepth ?? MAX_DEPTH,
      budget: options.nodeBudget ?? NODE_BUDGET,
    })
    candidates.push(...found.near.map(item => ({ ...item, why: `第 2 级 ${dir.name}/ 内:${item.why}` })))
    if (found.best)
      return found.best
  }
  return null
}

/** 第 3 级:全树扫描 + 历史记忆提到过的路径,都不中才算没找到 */
async function lookupWholeTree(
  cwd: string,
  wanted: string,
  hinted: string,
  candidates: LocateCandidate[],
  options: LocateOptions,
): Promise<LocateCandidate | null> {
  const whole = await searchTree(cwd, wanted, {
    depth: FULL_TREE_DEPTH,
    budget: options.nodeBudget ?? NODE_BUDGET,
  })
  const hits: LocateCandidate[] = [
    ...whole.near.map(item => ({ ...item, why: `第 3 级全树扫描:${item.why}` })),
  ]
  for (const hit of options.memoryHits ?? []) {
    const path = isAbsolute(hit)
      ? hit
      : resolve(cwd, hit)
    if (path !== hinted && await isFile(path))
      hits.push({ path, score: LEVEL3_THRESHOLD, why: '第 3 级:历史记忆提到过该路径' })
  }
  hits.sort((a, b) => b.score - a.score)
  candidates.push(...hits)
  const best = hits[0]
  return best && best.score >= LEVEL3_THRESHOLD
    ? best
    : null
}

/**
 * 4 级 fallback,不许跳级:
 * 1 用户给的路径 → 2 最外层目录猜一次再递归 → 3 全树 + 记忆命中路径 → 4 挂起。
 * 每级都把候选与分数留痕,这样"没找到"也是一条可查的结论,而不是一句"找不到"。
 */
export async function locateTarget(target: string, options: LocateOptions): Promise<LocateResult> {
  const cwd = resolve(options.cwd)
  const hinted = isAbsolute(target)
    ? target
    : resolve(cwd, target)
  const wanted = basename(target) || target

  if (await exists(hinted)) {
    return {
      found: true,
      path: hinted,
      level: 1,
      candidates: [
        { path: hinted, score: 1, why: '用户显式给出的路径' },
      ],
    }
  }

  const candidates: LocateCandidate[] = [
    {
      path: hinted,
      score: 0,
      why: '第 1 级未命中:该路径不存在',
    },
  ]

  const near = await lookupTopLevel(cwd, wanted, candidates, options)
  if (near) {
    return {
      found: true,
      path: near.path,
      level: 2,
      candidates: dedupe(candidates),
    }
  }

  const deep = await lookupWholeTree(cwd, wanted, hinted, candidates, options)
  if (deep) {
    return {
      found: true,
      path: deep.path,
      level: 3,
      candidates: dedupe(candidates),
    }
  }

  return {
    found: false,
    level: 4,
    candidates: dedupe(candidates),
  }
}

function dedupe(candidates: LocateCandidate[]): LocateCandidate[] {
  const seen = new Set<string>()
  const result: LocateCandidate[] = []
  for (const candidate of candidates) {
    if (seen.has(candidate.path))
      continue
    seen.add(candidate.path)
    result.push(candidate)
    if (result.length >= TOP_CANDIDATES + 1)
      break
  }
  return result
}

/** 给 trace 用的一行摘要:哪个级别、命中了谁、看了几个候选 */
export function describeLocate(result: LocateResult): string {
  if (!result.found)
    return `第 4 级未命中,候选 ${result.candidates.length} 个,该输入挂起`
  const rel = result.path?.includes('\\')
    ? result.path.replace(/\\/g, '/')
    : result.path
  return `第 ${result.level} 级命中 ${rel ?? ''}(${extname(rel ?? '') || '无后缀'})`
}
