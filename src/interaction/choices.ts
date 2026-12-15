import type { ChoiceOption, ChoiceRequest } from './types'

/**
 * 归一化候选:丢弃空项与重复 id、最多 4 个;把 recommended 的项挪到第一位。
 * 模型没显式标推荐时,按它给出的顺序把第一项视为推荐(提示词已要求它这么排),
 * 保证界面上永远有一个高亮项,不靠 UI 猜。
 */
export function normalizeOptions(options: readonly ChoiceOption[]): ChoiceOption[] {
  const cleaned: ChoiceOption[] = []
  const seen = new Set<string>()

  for (const option of options) {
    const id = typeof option?.id === 'string'
      ? option.id.trim()
      : ''
    const label = typeof option?.label === 'string'
      ? option.label.trim()
      : ''
    if (!id || !label || seen.has(id))
      continue
    seen.add(id)
    const description = typeof option.description === 'string'
      ? option.description.trim()
      : ''
    cleaned.push({
      id,
      label,
      ...(description
        ? { description }
        : {}),
      recommended: false,
    })
    if (cleaned.length === 4)
      break
  }

  if (cleaned.length === 0)
    return []

  const explicitlyRecommended = options.find(option => option?.recommended === true && seen.has(option.id.trim()))
  const recommendedId = explicitlyRecommended?.id.trim() ?? cleaned[0]!.id
  const recommended = cleaned.find(option => option.id === recommendedId) ?? cleaned[0]!

  return [
    { ...recommended, recommended: true },
    ...cleaned.filter(option => option.id !== recommended.id),
  ]
}

function normalizeChoiceRequest(request: ChoiceRequest): ChoiceRequest {
  return {
    question: request.question.trim(),
    options: normalizeOptions(request.options),
  }
}

/** 工具入参(已过 zod)→ 宿主弹窗请求;结构异常时返回 null,由 loop 回错误结果 */
export function toChoiceRequest(input: unknown): ChoiceRequest | null {
  if (!input || typeof input !== 'object')
    return null
  const raw = input as Partial<ChoiceRequest>
  if (typeof raw.question !== 'string' || !Array.isArray(raw.options))
    return null
  return normalizeChoiceRequest({ question: raw.question, options: raw.options })
}
