import { describe, expect, it } from 'vitest'
import {
  browseNext,
  browsePrev,
  caretOnFirstLine,
  caretOnLastLine,
  IDLE_BROWSE,
  INPUT_HISTORY_LIMIT,
  parseInputHistory,
  pushInputHistory,
} from './input-history'

describe('parseInputHistory', () => {
  it('解析存储的 JSON 并丢弃非字符串/空串条目', () => {
    expect(parseInputHistory('["a",1,"",null,"b"]')).toEqual(['a', 'b'])
  })

  it('空值/坏 JSON/非数组结构一律回退为空数组', () => {
    expect(parseInputHistory(null)).toEqual([])
    expect(parseInputHistory('')).toEqual([])
    expect(parseInputHistory('not json')).toEqual([])
    expect(parseInputHistory('{"a":1}')).toEqual([])
  })
})

describe('pushInputHistory', () => {
  it('跳过空白串与紧邻重复,非紧邻重复仍记录', () => {
    expect(pushInputHistory(['a'], '   ')).toEqual(['a'])
    expect(pushInputHistory(['a'], 'a')).toEqual(['a'])
    expect(pushInputHistory(['a', 'b'], 'a')).toEqual(['a', 'b', 'a'])
  })

  it('超出上限裁掉最旧的,保留最新 INPUT_HISTORY_LIMIT 条', () => {
    let history: string[] = []
    for (let i = 0; i < INPUT_HISTORY_LIMIT + 5; i++)
      history = pushInputHistory(history, `msg-${i}`)
    expect(history).toHaveLength(INPUT_HISTORY_LIMIT)
    expect(history[0]).toBe('msg-5')
    expect(history.at(-1)).toBe(`msg-${INPUT_HISTORY_LIMIT + 4}`)
  })
})

describe('browsePrev / browseNext', () => {
  const history = ['a', 'b', 'c']

  it('首次 ↑ 暂存草稿并回到最新一条', () => {
    const { browse, text } = browsePrev(IDLE_BROWSE, history, '草稿')
    expect(text).toBe('c')
    expect(browse).toEqual({ index: 2, draft: '草稿' })
  })

  it('连续 ↑ 逐条回退,到最早一条后原地不动', () => {
    const first = browsePrev(IDLE_BROWSE, history, 'x')
    const second = browsePrev(first.browse, history, 'x')
    const third = browsePrev(second.browse, history, 'x')
    expect([first.text, second.text, third.text]).toEqual(['c', 'b', 'a'])
    const stuck = browsePrev(third.browse, history, 'x')
    expect(stuck.text).toBeNull()
    expect(stuck.browse).toEqual(third.browse)
  })

  it('连续 ↓ 逐条前进,越过最新一条时恢复草稿并退出浏览', () => {
    const up1 = browsePrev(IDLE_BROWSE, history, 'd1')
    const up2 = browsePrev(up1.browse, history, 'd1')
    expect(up2.text).toBe('b')
    const down1 = browseNext(up2.browse, history)
    expect(down1.text).toBe('c')
    const exit = browseNext(down1.browse, history)
    expect(exit.text).toBe('d1')
    expect(exit.browse).toEqual(IDLE_BROWSE)
  })

  it('未在浏览时 ↓ 是空操作', () => {
    expect(browseNext(IDLE_BROWSE, history)).toEqual({ browse: IDLE_BROWSE, text: null })
  })

  it('空历史时 ↑ 是空操作', () => {
    expect(browsePrev(IDLE_BROWSE, [], 'x')).toEqual({ browse: IDLE_BROWSE, text: null })
  })
})

describe('光标行位置判断', () => {
  const text = 'l1\nl2\nl3'

  it('↑ 接管条件:光标在第一行', () => {
    expect(caretOnFirstLine(text, 0)).toBe(true)
    expect(caretOnFirstLine(text, 2)).toBe(true)
    expect(caretOnFirstLine(text, 3)).toBe(false)
  })

  it('↓ 接管条件:光标在最后一行', () => {
    expect(caretOnLastLine(text, text.length)).toBe(true)
    expect(caretOnLastLine(text, 6)).toBe(true)
    expect(caretOnLastLine(text, 5)).toBe(false)
  })
})
