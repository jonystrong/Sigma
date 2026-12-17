// @env node
import type {
  DoneWhenClaim,
  PlanStep,
  StepVerification,
  SyntaxFinding,
  TaskBrief,
  TurnClaim,
  TurnClaimStatus,
  TurnVerdict,
  VerifiedCondition,
} from './types'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { extname, isAbsolute, resolve } from 'node:path'
import process from 'node:process'

/** 同一处修复最多两轮:第三轮还不过就交用户,不让 agent 自己跟自己死磕 */
const MAX_VERIFY_ATTEMPTS = 2

export interface SyntaxChecker {
  check: (paths: string[]) => Promise<SyntaxFinding[]>
}

const JS_EXTS = new Set(['.js', '.cjs', '.mjs'])
const SH_EXTS = new Set(['.sh', '.bash'])

function runCheck(command: string, args: string[]): Promise<{ code: number, output: string }> {
  return new Promise((resolvePromise) => {
    execFile(command, args, { windowsHide: true, timeout: 20000 }, (error, stdout, stderr) => {
      const output = `${stdout}${stderr}`.trim()
      if (!error)
        return resolvePromise({ code: 0, output })
      const code = typeof (error as { code?: unknown }).code === 'number'
        ? (error as { code: number }).code
        : 1
      resolvePromise({ code, output: output || error.message })
    })
  })
}

/**
 * 内置语法检查只做"确定能做对"的:
 * JSON 直接 parse,JS 走 `node --check`,shell 走 `bash -n`(没有 bash 就如实标 unavailable)。
 * TS/Vue 这类需要项目自身编译器,内置不猜:如实返回 unavailable,由模型补一条项目检查命令。
 */
function checkFile(abs: string): Promise<SyntaxFinding> {
  const ext = extname(abs).toLowerCase()
  if (ext === '.json')
    return checkJson(abs)
  if (JS_EXTS.has(ext))
    return checkJs(abs)
  if (SH_EXTS.has(ext))
    return checkShell(abs)
  return Promise.resolve(noChecker(abs, ext))
}

function noChecker(abs: string, ext: string): SyntaxFinding {
  return {
    path: abs,
    status: 'unavailable',
    detail: `没有内置 ${ext || '无后缀'} 检查器:请跑项目自带的检查命令(typecheck/lint/test)并把输出作为证据`,
  }
}

async function checkJs(abs: string): Promise<SyntaxFinding> {
  const result = await runCheck(process.execPath, ['--check', abs])
  if (result.code === 0)
    return { path: abs, status: 'ok' }
  return {
    path: abs,
    status: 'error',
    detail: result.output.slice(0, 2000),
  }
}

async function checkShell(abs: string): Promise<SyntaxFinding> {
  const result = await runCheck('bash', ['-n', abs])
  if (result.code === 0)
    return { path: abs, status: 'ok' }
  const missing = result.output.includes('ENOENT') || result.output.includes('not found')
  return {
    path: abs,
    status: missing
      ? 'unavailable'
      : 'error',
    detail: result.output.slice(0, 2000),
  }
}

async function checkJson(abs: string): Promise<SyntaxFinding> {
  try {
    JSON.parse(await readFile(abs, 'utf8'))
    return { path: abs, status: 'ok' }
  }
  catch (err) {
    return {
      path: abs,
      status: 'error',
      detail: err instanceof Error
        ? err.message
        : String(err),
    }
  }
}

export function createSyntaxChecker(cwd: () => string): SyntaxChecker {
  return {
    check: async (paths) => {
      const unique = [
        ...new Set(paths.filter(Boolean)),
      ]
      return Promise.all(unique.map(path => checkFile(isAbsolute(path)
        ? path
        : resolve(cwd(), path))))
    },
  }
}

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function findClaim(condition: string, claims: DoneWhenClaim[]): DoneWhenClaim | undefined {
  const wanted = normalize(condition)
  return claims.find((claim) => {
    const got = normalize(claim.condition)
    return got === wanted || got.includes(wanted) || wanted.includes(got)
  })
}

export interface StepVerifyInput {
  step: PlanStep
  /** 这一步动过的文件(交给语法检查) */
  touched?: string[]
  claims?: DoneWhenClaim[]
  /** 已跑过的次数:第二次还失败就该升级 */
  attempts?: number
  /** 外部已算好的语法结果(测试注入用) */
  syntax?: SyntaxFinding[]
}

function conditionOf(condition: string, claims: DoneWhenClaim[], notes: string[]): VerifiedCondition {
  const claim = findClaim(condition, claims)
  if (!claim) {
    notes.push(`验收条件没有核验结论:${condition}`)
    return { condition, satisfied: false }
  }
  if (claim.satisfied && !claim.evidence)
    notes.push(`声称满足但没给证据:${condition}`)
  return {
    condition,
    satisfied: claim.satisfied,
    ...(claim.evidence
      ? { evidence: claim.evidence }
      : {}),
  }
}

function syntaxNotes(syntax: SyntaxFinding[], notes: string[]): void {
  for (const finding of syntax) {
    if (finding.status === 'error')
      notes.push(`语法错误 ${finding.path}:${finding.detail ?? '解析失败'}`)
    if (finding.status === 'unavailable')
      notes.push(`没有检查器 ${finding.path}:${finding.detail ?? '请补项目检查命令'}`)
  }
}

/**
 * verify-step 两层:先看语法有没有硬错,再逐条对 doneWhen。
 * 语法通过不等于这步做对了,所以 doneWhen 缺结论一律不算过。
 */
export function verifyStep(input: StepVerifyInput): StepVerification {
  const attempts = (input.attempts ?? 0) + 1
  const syntax = input.syntax ?? []
  const notes: string[] = []
  const claims = input.claims ?? []
  const doneWhen = input.step.doneWhen.map(condition => conditionOf(condition, claims, notes))
  syntaxNotes(syntax, notes)

  const syntaxOk = syntax.every(finding => finding.status !== 'error')
  const conditionsOk = doneWhen.length > 0 && doneWhen.every(item => item.satisfied)
  const ok = syntaxOk && conditionsOk

  return {
    stepId: input.step.id,
    ok,
    attempts,
    syntax,
    doneWhen,
    notes,
    escalated: !ok && attempts > MAX_VERIFY_ATTEMPTS,
  }
}

export interface TurnVerifyInput {
  brief: TaskBrief
  steps: PlanStep[]
  claims?: TurnClaim[]
  /** 额外风险说明(例如"未跑测试") */
  notes?: string[]
}

/** 诉求与结论的匹配:先精确,再互相包含(模型复述诉求时常常多带几个字) */
function matchClaim(acceptance: string, claims: TurnClaim[]): TurnClaim | undefined {
  const wanted = normalize(acceptance)
  return claims.find(item => normalize(item.acceptance) === wanted)
    ?? claims.find((item) => {
      const got = normalize(item.acceptance)
      return got.includes(wanted) || wanted.includes(got)
    })
}

/**
 * verify-turn:把用户原始诉求(brief.acceptance)逐条对回来。
 * 没被 claims 覆盖的条件一律算"未验证",未完成的步骤也算:宁可多报,不许假完成。
 */
export function verifyTurn(input: TurnVerifyInput): TurnVerdict {
  const done: string[] = []
  const missing: string[] = []
  const deviations: string[] = []
  const unverified: string[] = []
  const claims = input.claims ?? []

  for (const acceptance of input.brief.acceptance) {
    const claim = matchClaim(acceptance, claims)
    const status: TurnClaimStatus = claim?.status ?? 'unverified'
    if (status === 'done')
      done.push(acceptance)
    else if (status === 'deviation')
      deviations.push(acceptance)
    else if (status === 'missing')
      missing.push(acceptance)
    else
      unverified.push(acceptance)
  }

  for (const step of input.steps) {
    if (step.status === 'failed' || step.status === 'suspended' || step.status === 'waiting-user')
      unverified.push(`步骤未完成:${step.title}`)
    else if (step.status === 'done' && step.evidence.length === 0)
      unverified.push(`步骤完成但没有证据:${step.title}`)
  }

  for (const note of input.notes ?? [])
    unverified.push(note)

  const escalated = missing.length > 0 || deviations.length > 0 || unverified.length > 0
  const total = input.brief.acceptance.length
  const summary = total === 0
    ? '这轮没有可核对的验收条件,结论未验证'
    : `诉求 ${total} 条:做到 ${done.length} 条、缺 ${missing.length} 条、偏差 ${deviations.length} 条、未验证 ${unverified.length} 条`

  return {
    done,
    missing,
    deviations,
    unverified,
    escalated,
    summary,
  }
}

/** 一行结论:给提示词、trace 与 UI 共用,避免三处各写一套措辞 */
export function describeVerdict(verdict: TurnVerdict): string {
  if (!verdict.escalated)
    return `${verdict.summary};已逐条比对用户诉求`
  const parts = [
    verdict.missing.length > 0
      ? `缺:${verdict.missing.join('、')}`
      : '',
    verdict.deviations.length > 0
      ? `偏差:${verdict.deviations.join('、')}`
      : '',
    verdict.unverified.length > 0
      ? `未验证:${verdict.unverified.join('、')}`
      : '',
  ].filter(Boolean)
  return `${verdict.summary};${parts.join(';')};需向用户说明或交用户判断`
}
