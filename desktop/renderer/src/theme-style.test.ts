import { describe, expect, it } from 'vitest'
import { MAX_THEME_BYTES, sanitizeThemeCss } from './theme-style'

describe('sanitizeThemeCss', () => {
  it('根级变量提升为全局,其余规则包进 @scope 并加 #app 前缀', () => {
    const { css, removed } = sanitizeThemeCss(`
      :root { --accent: #f00; --bg: #111; }
      html.light { --accent: #00f; }
      .sidebar { color: red; background: var(--panel); }
    `)
    const head = css.split('@scope')[0]
    expect(head).toContain(':root {')
    expect(head).toContain('--accent: #f00;')
    expect(head).toContain('html.light {')
    expect(head).not.toContain('.sidebar')
    expect(css).toContain('@scope (.app) to (.chat-col)')
    expect(css).toContain('#app .sidebar {')
    expect(css).toContain('color: red;')
    expect(removed).toEqual([])
  })

  it('根级混合规则:变量提升,普通声明丢弃并留说明', () => {
    const { css, removed } = sanitizeThemeCss(':root { --ok: 1; color: red; }')
    expect(css).toContain('--ok: 1;')
    expect(css).not.toContain('color: red;')
    expect(removed.some(item => item.includes('非变量声明'))).toBe(true)
  })

  it('主对话区选择器整条丢弃', () => {
    const { css, removed } = sanitizeThemeCss('.x .chat-col .y { color: red } .sidebar { color: blue }')
    // 注入器自身的 @scope 包裹器合法含有 .chat-col 字样;断言的是没有规则命中它
    expect(css).not.toContain('#app .x .chat-col')
    expect(css).toContain('#app .sidebar {')
    expect(removed).toHaveLength(1)
    expect(removed[0]).toContain('主对话区受保护')
  })

  it('丢弃 @import 与非 data: 的 url()', () => {
    const { css, removed } = sanitizeThemeCss(`
      @import url("evil.css");
      .a { background: url(https://x/y.png) }
      .b { background: url(data:image/png;base64,AAAA) }
    `)
    expect(css).not.toContain('@import')
    expect(css).not.toContain('https://x')
    expect(css).toContain('data:image/png')
    expect(removed).toHaveLength(2)
  })

  it('@media 递归处理,@keyframes 原样提升', () => {
    const { css } = sanitizeThemeCss(`
      @media (min-width: 700px) {
        :root { --x: 1 }
        .sidebar { color: red }
      }
      @keyframes fade { from { opacity: 0 } to { opacity: 1 } }
      .titlebar { animation: fade 1s }
    `)
    expect(css).toContain('@media (min-width: 700px) {')
    expect(css).toContain('--x: 1;')
    expect(css).toContain('@keyframes fade')
    expect(css).toContain('from {')
    expect(css).toContain('#app .titlebar {')
    expect(css).not.toContain('#app 0%')
  })

  it('结构损坏 fail-honest:未闭合括号 / 嵌套规则 / 尾随内容 / 空 / 超大', () => {
    expect(() => sanitizeThemeCss('.a { color: red')).toThrow()
    expect(() => sanitizeThemeCss('.a { .b { color: red } }')).toThrow(/嵌套/)
    expect(() => sanitizeThemeCss('.a { color: red } junk???')).toThrow()
    expect(() => sanitizeThemeCss('   ')).toThrow(/为空/)
    const huge = `a${'b'.repeat(MAX_THEME_BYTES)}{color:red}`
    expect(() => sanitizeThemeCss(huge)).toThrow(/上限/)
  })
})
