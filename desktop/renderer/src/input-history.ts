/**
 * 输入框发送历史:↑/↓ 回溯最近发送过的内容(shell 惯例)。
 * 纯逻辑模块,不依赖 Vue / DOM,便于单测。
 */

/** localStorage 持久化键(启动恢复,重启后仍可翻上次的输入) */
export const INPUT_HISTORY_KEY = 'sigma-input-history'

/** 历史容量上限,超出裁掉最旧的 */
export const INPUT_HISTORY_LIMIT = 200

/** 从 localStorage 原文解析历史;解析失败或结构不符一律回退为空数组 */
export function parseInputHistory(raw: string | null): string[] {
  if (raw == null)
    return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed))
      return []
    return parsed.filter((v): v is string => typeof v === 'string' && v.length > 0)
  }
  catch {
    return []
  }
}

export function serializeInputHistory(history: string[]): string {
  return JSON.stringify(history)
}

/** 追加一条输入:空白串与紧邻的重复不记,超出上限裁掉最旧的 */
export function pushInputHistory(history: string[], text: string): string[] {
  const last = history.at(-1)
  if (!text.trim() || text === last)
    return history
  const next = [...history, text]
  return next.length > INPUT_HISTORY_LIMIT
    ? next.slice(next.length - INPUT_HISTORY_LIMIT)
    : next
}

/** 历史浏览游标:index 为 null 表示未在浏览;draft 暂存进入浏览前的草稿 */
export interface HistoryBrowse {
  index: number | null
  draft: string
}

export const IDLE_BROWSE: HistoryBrowse = { index: null, draft: '' }

/** ↑:未浏览时暂存草稿并跳到最新一条;已到最早一条则原地不动(返回 text 为 null) */
export function browsePrev(
  browse: HistoryBrowse,
  history: string[],
  current: string,
): { browse: HistoryBrowse, text: string | null } {
  if (browse.index == null) {
    const newest = history.at(-1)
    if (newest == null)
      return { browse, text: null }
    return {
      browse: { index: history.length - 1, draft: current },
      text: newest,
    }
  }
  const index = browse.index - 1
  const text = history[index]
  if (index < 0 || text == null)
    return { browse, text: null }
  return {
    browse: { ...browse, index },
    text,
  }
}

/** ↓:往最新方向走,越过最新一条时恢复草稿并退出浏览(返回 text 为草稿) */
export function browseNext(
  browse: HistoryBrowse,
  history: string[],
): { browse: HistoryBrowse, text: string | null } {
  if (browse.index == null)
    return { browse, text: null }
  const index = browse.index + 1
  const text = history[index]
  if (index >= history.length || text == null)
    return { browse: IDLE_BROWSE, text: browse.draft }
  return {
    browse: { ...browse, index },
    text,
  }
}

/** 光标是否位于文本第一行(决定 ↑ 是否接管为翻历史) */
export function caretOnFirstLine(value: string, pos: number): boolean {
  return !value.slice(0, pos).includes('\n')
}

/** 光标是否位于文本最后一行(决定 ↓ 是否接管为翻历史) */
export function caretOnLastLine(value: string, pos: number): boolean {
  return !value.slice(pos).includes('\n')
}
