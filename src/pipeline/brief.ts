// @env node
import type { BriefInput, TaskBrief } from './types'
import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import process from 'node:process'

const CONSTRAINT_HINT = /不要|禁止|不允许|不可以|不得|必须|只能|别把|别用/
const ACCEPTANCE_HINT = /验收|完成标准|判定|要求|需要|期望|希望|应当|应该|保证|确保/
const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)、])\s+/
const FILE_EXT = /\.(?:[cm]?[jt]sx?|vue|svelte|json|jsonc|md|mdx|py|java|kt|go|rs|rb|php|ya?ml|toml|ini|css|scss|less|html?|txt|csv|sh|ps1|sql|xml)$/i
const INPUT_LIMIT = 8
const LINE_LIMIT = 6

export interface IngestOptions {
  cwd?: string
  /** 会话附件路径:算作显式输入,locate 直接按第 1 级处理 */
  attachments?: string[]
}

function stripMarker(line: string): string {
  return line.replace(LIST_MARKER, '').trim()
}

function cut(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > max
    ? `${oneLine.slice(0, max)}…`
    : oneLine
}

/** 从自由文本里捞"看起来是输入"的东西;宁少勿多,捞错了会误导 locate */
function collectInputs(text: string, options: IngestOptions): BriefInput[] {
  const inputs: BriefInput[] = []
  const seen = new Set<string>()
  const push = (input: BriefInput): void => {
    if (seen.has(input.value) || inputs.length >= INPUT_LIMIT)
      return
    seen.add(input.value)
    inputs.push(input)
  }

  for (const path of options.attachments ?? [])
    push({ kind: 'attachment', value: path })

  for (const token of text.split(/[\s"'`()（）【】[\]<>，。；、]+/)) {
    const value = token.trim()
    if (value.length < 3)
      continue
    if (/^https?:\/\//i.test(value)) {
      push({ kind: 'url', value })
      continue
    }
    if (!FILE_EXT.test(value) && !value.includes('/') && !value.includes('\\'))
      continue
    const abs = isAbsolute(value)
      ? value
      : resolve(options.cwd ?? process.cwd(), value)
    push({
      kind: 'path',
      value: existsSync(abs)
        ? abs
        : value,
    })
  }
  return inputs
}

/**
 * ingest:把用户 message 压成 TaskBrief。
 * 摘要只做"够用"的程度:目标一句、约束若干、验收逐条,后面 verify-turn 就照这张单子对。
 */
export function ingestBrief(text: string, options: IngestOptions = {}): TaskBrief {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const first = lines[0] ?? ''
  const goal = first
    ? cut(stripMarker(first), 200)
    : '未描述目标'

  const acceptance: string[] = []
  const constraints: string[] = []
  for (const line of lines) {
    const body = stripMarker(line)
    if (body.length < 2 || body === goal)
      continue
    if (CONSTRAINT_HINT.test(body)) {
      if (constraints.length < LINE_LIMIT)
        constraints.push(cut(body, 160))
      continue
    }
    if (ACCEPTANCE_HINT.test(body) && acceptance.length < LINE_LIMIT)
      acceptance.push(cut(body, 160))
  }
  if (acceptance.length === 0)
    acceptance.push(goal)

  const ambiguities: string[] = []
  if (goal.length < 4 && text.trim().length < 12)
    ambiguities.push('用户诉求过短,无法判断要做什么')

  return {
    goal,
    constraints,
    inputs: collectInputs(text, options),
    acceptance,
    ambiguities,
  }
}

/** 没拿到模型计划时的兜底:一步到底,验收条件直接沿用 brief */
export function defaultStepInputs(brief: TaskBrief): { title: string, intent: string, doneWhen: string[], inputs: string[] }[] {
  return [
    {
      title: brief.goal,
      intent: '按用户诉求完成本次改动并给出证据',
      doneWhen: [
        ...brief.acceptance,
      ],
      inputs: brief.inputs.map(input => input.value),
    },
  ]
}
