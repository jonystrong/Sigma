import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdownLang from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
/**
 * AI 输出的 markdown 渲染:代码高亮、表格、多级标题等。
 * html:false 让模型输出的原始 HTML 一律转义,渲染层再经 v-html 注入也安全。
 */
import MarkdownIt from 'markdown-it'

hljs.registerLanguage('bash', bash)
hljs.registerLanguage('shell', bash)
hljs.registerLanguage('c', c)
hljs.registerLanguage('cpp', cpp)
hljs.registerLanguage('csharp', csharp)
hljs.registerLanguage('css', css)
hljs.registerLanguage('go', go)
hljs.registerLanguage('java', java)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('js', javascript)
hljs.registerLanguage('json', json)
hljs.registerLanguage('markdown', markdownLang)
hljs.registerLanguage('md', markdownLang)
hljs.registerLanguage('python', python)
hljs.registerLanguage('py', python)
hljs.registerLanguage('rust', rust)
hljs.registerLanguage('sql', sql)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('ts', typescript)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('html', xml)
hljs.registerLanguage('yaml', yaml)
hljs.registerLanguage('yml', yaml)

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  highlight(code, lang) {
    const language = lang && hljs.getLanguage(lang)
      ? lang
      : undefined
    const body = language
      ? hljs.highlight(code, { language }).value
      : md.utils.escapeHtml(code)
    return `<pre class="md-code"><code>${body}</code></pre>`
  },
})

/** 把 AI 输出的 markdown 文本渲染成 HTML(v-html 注入用) */
export function renderMarkdown(text: string): string {
  return md.render(text)
}

/** 文件预览用的语法高亮;未知语言退回转义纯文本 */
export function highlightCode(code: string, lang: string): string {
  const language = hljs.getLanguage(lang)
    ? lang
    : ''
  return language
    ? hljs.highlight(code, { language }).value
    : md.utils.escapeHtml(code)
}

/**
 * 流式安全边界:把半截流文本切成「稳定段 + 尾部」。
 * 稳定段(完整段落、无未闭合代码围栏)走 markdown 渲染;
 * 尾部(最后一个空行之后 / 未闭合围栏之内)保持纯文本,
 * 避免半截表格/代码块每帧重排成乱码。
 */
export function splitStableMarkdown(text: string): { stable: string, tail: string } {
  let safe = text
  // ``` 出现奇数次 = 围栏未闭合:稳定段退到围栏开始之前
  const fenceCount = (safe.match(/```/g) ?? []).length
  if (fenceCount % 2 === 1) {
    const lastOpen = safe.lastIndexOf('```')
    safe = safe.slice(0, lastOpen)
  }
  // 只渲染到最后一个空行(完整段落边界)为止,其余是尾部纯文本
  const boundary = safe.lastIndexOf('\n\n')
  if (boundary < 0)
    return { stable: '', tail: text }
  return {
    stable: safe.slice(0, boundary),
    tail: text.slice(boundary),
  }
}
