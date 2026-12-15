/**
 * 用户选择通道:模型给出多个可行方案时,由宿主(CLI/桌面端)弹窗让用户拍板。
 * 这一层只有数据结构,没有任何 IO;与权限确认通道保持同样的注入风格。
 */
export interface ChoiceOption {
  /** 稳定标识;回填给模型时用这个 id,不用展示文案 */
  id: string
  /** 展示文案 */
  label: string
  /** 简短说明(权衡/代价) */
  description?: string
  /** 模型更推荐的方案;UI 高亮,并排在第一项 */
  recommended?: boolean
}

export interface ChoiceRequest {
  /** 要用户拍板的问题 */
  question: string
  /** 2–4 个候选;界面另外始终提供「其他」自由输入 */
  options: ChoiceOption[]
}

export type ChoiceDecision
  = | { kind: 'option', optionId: string }
    | { kind: 'other', text: string }
    | { kind: 'cancel' }

export interface ChoicePrompter {
  ask: (request: ChoiceRequest) => Promise<ChoiceDecision>
}
