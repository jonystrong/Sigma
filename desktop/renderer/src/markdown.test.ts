import { describe, expect, it } from 'vitest'
import { renderMarkdown, splitStableMarkdown } from './markdown'

describe('renderMarkdown', () => {
  it('渲染多级标题与段落', () => {
    const html = renderMarkdown('# 标题一\n\n## 标题二\n\n正文')
    expect(html).toContain('<h1>标题一</h1>')
    expect(html).toContain('<h2>标题二</h2>')
    expect(html).toContain('<p>正文</p>')
  })

  it('代码块带 md-code 包裹并做语言高亮', () => {
    const html = renderMarkdown('```ts\nconst a = 1\n```')
    expect(html).toContain('md-code')
    expect(html).toContain('<code>')
    // ts 已注册:出现高亮 span
    expect(html).toContain('hljs-')
  })

  it('未注册语言的原样转义不抛错', () => {
    const html = renderMarkdown('```\n<脚本>\n```')
    expect(html).toContain('md-code')
    expect(html).toContain('&lt;脚本&gt;')
  })

  it('渲染表格', () => {
    const html = renderMarkdown('| a | b |\n| - | - |\n| 1 | 2 |')
    expect(html).toContain('<table>')
    expect(html).toContain('<td>1</td>')
  })

  it('原始 HTML 一律转义(v-html 注入安全)', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)>')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
  })

  it('链接与列表正常渲染', () => {
    const html = renderMarkdown('- 项目一\n- 项目二\n\n[文档](https://example.com)')
    expect(html).toContain('<ul>')
    expect(html).toContain('<a href="https://example.com">')
  })

  it('splitStableMarkdown:完整段落进稳定段,尾部保持纯文本', () => {
    const { stable, tail } = splitStableMarkdown('# 标题\n\n完整段落\n\n半截的尾')
    expect(stable).toBe('# 标题\n\n完整段落')
    expect(tail).toBe('\n\n半截的尾')
  })

  it('splitStableMarkdown:未闭合围栏退到围栏开始之前', () => {
    const { stable, tail } = splitStableMarkdown('前文\n\n```ts\nconst a =')
    expect(stable).toBe('前文')
    expect(tail).toBe('\n\n```ts\nconst a =')
  })

  it('splitStableMarkdown:闭合围栏整体进稳定段', () => {
    const { stable, tail } = splitStableMarkdown('```js\ncode()\n```\n\n后面半截')
    expect(stable).toBe('```js\ncode()\n```')
    expect(tail).toBe('\n\n后面半截')
  })

  it('splitStableMarkdown:还没有空行边界时全部算尾部', () => {
    const { stable, tail } = splitStableMarkdown('一行流式文本')
    expect(stable).toBe('')
    expect(tail).toBe('一行流式文本')
  })
})
