/**
 * 样式主题文件(~/.sigma/themes/*.css 与内置预设)的解析、清洗与注入。
 *
 * 契约(与 .claude/skills/sigma-theme/SKILL.md 保持一致):
 * - `:root` / `html` / `html.light` 下的纯自定义属性(--*)提升为全局变量;其余规则自动
 *   包进 `@scope (.app) to (.chat-col)` 并给选择器加 `#app ` 前缀(压过组件 scoped 样式),
 *   结构上保证样式永远作用不到主对话区子树。
 * - 主对话区 `.chat-col` 由 style.css 的 `.theme-locked` 重新钉死原始调色板,
 *   主题变量对它不生效;选择器里出现 `.chat-col` 的规则直接丢弃。
 * - 禁止 @import / @namespace;url() 只允许 data:;文件超过 256KB 拒绝加载。
 */
interface SanitizeResult {
  /** 清洗后可直接注入 <style> 的 CSS(@scope 包裹 + 变量提升) */
  css: string
  /** 被丢弃规则的说明列表(给用户的 fail-honest 提示) */
  removed: string[]
}

/** 单条声明 */
interface Decl {
  prop: string
  value: string
}

/** 解析后的规则:at 为空串是样式规则,否则是 at 规则(@media/@keyframes…) */
interface ParsedRule {
  at: string
  /** 样式规则的选择器,或 at 规则的 prelude(如媒体查询条件) */
  head: string
  /** 叶子声明(at 规则直接携带声明时,如 @font-face) */
  decls: Decl[]
  /** at 规则的子规则 */
  children: ParsedRule[]
}

/** 主题文件大小上限:超出直接拒绝,不进解析器 */
export const MAX_THEME_BYTES = 256 * 1024

/** 作用域:样式只作用于 .app 内、.chat-col 子树之外 */
const SCOPE_RULE = '@scope (.app) to (.chat-col)'

/** 选择器里出现即整条丢弃:主对话区容器 */
const PROTECTED_TOKEN = '.chat-col'

/** 声明原样保留、整段提升到全局的 at 规则(无选择器语义,不碰 DOM) */
const PASS_THROUGH_AT = new Set([
  'keyframes',
  'font-face',
  'property',
  'page',
])

/** 子规则需要递归分组处理的 at 规则 */
const GROUPING_AT = new Set([
  'media',
  'supports',
  'container',
  'layer',
])

/** 根级选择器只认 :root / html / html.light;其余 at 规则(@import/@charset…)一律丢弃 */
const ROOT_SELECTOR = /^:root$|^html$|^html(?:\.[a-z-]+)+$/

/** 去掉块注释;未闭合视为文件损坏 */
function stripComments(css: string): string {
  let out = ''
  let i = 0
  while (i < css.length) {
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2)
      if (end < 0)
        throw new Error('注释未闭合')
      out += ' '
      i = end + 2
      continue
    }
    out += css[i]
    i++
  }
  return out
}

/** 跳过带引号字符串,返回结束引号下标 */
function skipString(css: string, start: number): number {
  const quote = css[start]
  let i = start + 1
  while (i < css.length) {
    if (css[i] === '\\') {
      i += 2
      continue
    }
    if (css[i] === quote)
      return i
    i++
  }
  throw new Error('字符串未闭合')
}

/** 括号/字符串感知的顶层大括号配对,返回与之匹配的 } 下标 */
function matchingBrace(css: string, open: number): number {
  let depth = 0
  let i = open
  while (i < css.length) {
    const ch = css[i]
    if (ch === '"' || ch === '\'') {
      i = skipString(css, i) + 1
      continue
    }
    if (ch === '{')
      depth++
    else if (ch === '}')
      depth--
    if (depth === 0)
      return i
    i++
  }
  return -1
}

/** 单字符推进的结果:新 head、新游标,以及终结出的规则(如有) */
interface ParseStep {
  head: string
  next: number
  node?: ParsedRule
}

/** 单字符推进:字符串整段读入 / 块规则 / 顶层 at 语句 / 普通字符 */
function stepParse(css: string, i: number, head: string): ParseStep | null {
  const ch = css[i]
  if (ch === '"' || ch === '\'') {
    const end = skipString(css, i)
    return { head: head + css.slice(i, end + 1), next: end + 1 }
  }
  if (ch === '{') {
    const close = matchingBrace(css, i)
    if (close < 0)
      throw new Error('大括号不匹配')
    return {
      head: '',
      next: close + 1,
      node: makeNode(head.trim(), css.slice(i + 1, close)),
    }
  }
  // 顶层分号:at 语句(@import 等)在此终结;块后的多余分号直接跳过
  if (ch === ';') {
    const statement = statementNode(head)
    if (statement)
      return { head: '', next: i + 1, node: statement }
    if (!head.trim())
      return { head: '', next: i + 1 }
  }
  return null
}

function parseRules(css: string): ParsedRule[] {
  const nodes: ParsedRule[] = []
  let head = ''
  let i = 0
  while (i < css.length) {
    const step = stepParse(css, i, head)
    if (step) {
      head = step.head
      i = step.next
      if (step.node)
        nodes.push(step.node)
      continue
    }
    head += css[i]
    i++
  }
  const tail = trailingNode(head)
  if (tail)
    nodes.push(tail)
  return nodes
}

/** 顶层分号终结 at 语句(@import 等);非语句返回 null */
function statementNode(head: string): ParsedRule | null {
  if (!/^\s*@/.test(head))
    return null
  return makeNode(head.trim().replace(/;+\s*$/, ''), '')
}

/** 尾部内容:at 语句可以没有分号;其余尾随内容视为文件损坏 */
function trailingNode(head: string): ParsedRule | null {
  const tail = head.trim()
  if (!tail)
    return null
  if (tail.startsWith('@'))
    return makeNode(tail.replace(/;+\s*$/, ''), '')
  throw new Error(`无法解析的尾随内容: ${tail.slice(0, 40)}`)
}

function makeNode(headText: string, body: string): ParsedRule {
  if (headText.startsWith('@')) {
    const name = headText.slice(1).split(/[\s{(]/)[0] ?? ''
    const prelude = headText.slice(name.length + 1).trim()
    const hasBlock = /(?:^|[^{}])\{/.test(body)
    return {
      at: name.toLowerCase(),
      head: prelude,
      decls: hasBlock
        ? []
        : parseDecls(body),
      children: hasBlock
        ? parseRules(body)
        : [],
    }
  }
  if (body.includes('{'))
    throw new Error(`选择器「${headText.slice(0, 40)}」内不支持嵌套规则,请展开写`)
  return {
    at: '',
    head: headText,
    decls: parseDecls(body),
    children: [],
  }
}

/** 拆分顶层声明;值内的括号/字符串不参与分隔 */
function parseDecls(body: string): Decl[] {
  const decls: Decl[] = []
  let buf = ''
  let paren = 0
  let i = 0
  while (i < body.length) {
    const ch = body[i]
    if (ch === '"' || ch === '\'') {
      const end = skipString(body, i)
      buf += body.slice(i, end + 1)
      i = end + 1
      continue
    }
    if (ch === '(')
      paren++
    else if (ch === ')')
      paren--
    if (ch === ';' && paren === 0) {
      pushDecl(decls, buf)
      buf = ''
      i++
      continue
    }
    buf += ch
    i++
  }
  pushDecl(decls, buf)
  return decls
}

function pushDecl(decls: Decl[], raw: string): void {
  const text = raw.trim()
  if (!text)
    return
  const colon = text.indexOf(':')
  if (colon <= 0)
    throw new Error(`无法解析的声明: ${text.slice(0, 40)}`)
  decls.push({
    prop: text.slice(0, colon).trim(),
    value: text.slice(colon + 1).trim(),
  })
}

const isCustomProp = (decl: Decl): boolean => decl.prop.startsWith('--')

/** url() 内容是否指向外部(非 data:);字符串解析比正则回溯更稳 */
function urlLooksExternal(value: string): boolean {
  const start = value.toLowerCase().indexOf('url(')
  if (start < 0)
    return false
  const rest = value.slice(start + 4)
  const close = rest.indexOf(')')
  const content = (close >= 0
    ? rest.slice(0, close)
    : rest).trim()
  const bare = content.length >= 1 && (content.startsWith('\'') || content.startsWith('"'))
    ? content.slice(1)
    : content
  return !bare.toLowerCase().startsWith('data:')
}

function filterDecls(decls: Decl[], where: string, removed: string[]): Decl[] {
  const kept: Decl[] = []
  for (const decl of decls) {
    if (urlLooksExternal(decl.value)) {
      removed.push(`${where}:丢弃 url() 外链声明「${decl.prop}」(仅允许 data:)`)
      continue
    }
    if (/javascript:/i.test(decl.value)) {
      removed.push(`${where}:丢弃 javascript: 声明「${decl.prop}」`)
      continue
    }
    kept.push(decl)
  }
  return kept
}

function serializeDecls(decls: Decl[]): string {
  return decls.map(decl => `  ${decl.prop}: ${decl.value};`).join('\n')
}

/** 选择器逗号分组各自加 #app 前缀,压过组件 scoped 样式的属性选择器特异性 */
function scopeSelector(selector: string, where: string, removed: string[]): string | null {
  if (selector.includes(PROTECTED_TOKEN)) {
    removed.push(`丢弃 ${selector.slice(0, 60)}(主对话区受保护)`)
    return null
  }
  return selector
    .split(',')
    .map((part) => {
      const text = part.trim()
      if (!text)
        throw new Error(`选择器为空: ${selector.slice(0, 60)}`)
      return `#app ${text}`
    })
    .join(',\n')
}

interface TransformResult {
  hoisted: string[]
  scoped: string[]
}

/** 按契约转换:根级纯变量提升,其余规则加前缀;分组 at 规则递归 */
function transformNodes(nodes: ParsedRule[], removed: string[]): TransformResult {
  const result: TransformResult = { hoisted: [], scoped: [] }
  for (const node of nodes) {
    if (node.at === '') {
      transformStyleRule(node, result, removed)
      continue
    }
    if (PASS_THROUGH_AT.has(node.at)) {
      result.hoisted.push(serializePassthrough(node))
      continue
    }
    if (GROUPING_AT.has(node.at)) {
      const inner = transformNodes(node.children, removed)
      if (inner.hoisted.length) {
        result.hoisted.push(`@${node.at} ${node.head} {\n${inner.hoisted.join('\n')}\n}`)
      }
      if (inner.scoped.length) {
        result.scoped.push(`@${node.at} ${node.head} {\n${inner.scoped.join('\n')}\n}`)
      }
      continue
    }
    removed.push(`@${node.at} 不受支持,已忽略`)
  }
  return result
}

function transformStyleRule(node: ParsedRule, result: TransformResult, removed: string[]): void {
  const decls = filterDecls(node.decls, node.head.slice(0, 40) || '规则', removed)
  if (decls.length === 0)
    return
  const scopedSelector = scopeSelector(node.head, node.head.slice(0, 40), removed)

  // 根级选择器:变量提升为全局(继承进 .app);非变量声明无法绕开对话区,丢弃并说明
  if (ROOT_SELECTOR.test(node.head)) {
    const custom = decls.filter(isCustomProp)
    if (custom.length)
      result.hoisted.push(`${node.head} {\n${serializeDecls(custom)}\n}`)
    if (custom.length !== decls.length) {
      removed.push(`${node.head}:非变量声明会继承进主对话区,已忽略(请改用区域选择器)`)
    }
    return
  }
  if (!scopedSelector)
    return
  result.scoped.push(`${scopedSelector} {\n${serializeDecls(decls)}\n}`)
}

/** @keyframes/@font-face 等无选择器语义,原样提升(内容不加 #app 前缀) */
function serializePassthrough(node: ParsedRule): string {
  if (node.children.length === 0)
    return `@${node.at} ${node.head} {\n${serializeDecls(node.decls)}\n}`
  const inner = node.children.map((child) => {
    const decls = serializeDecls(child.decls)
    return `  ${child.head} {\n${decls}\n  }`
  })
  return `@${node.at} ${node.head} {\n${inner.join('\n')}\n}`
}

/**
 * 清洗主题文件:结构合法则返回可直接注入的 CSS 与被丢弃规则说明;
 * 结构损坏 / 超大 / 为空则抛错(fail-honest,调用方回退到无主题)。
 */
export function sanitizeThemeCss(source: string): SanitizeResult {
  if (new TextEncoder().encode(source).length > MAX_THEME_BYTES)
    throw new Error(`主题文件超过 ${Math.round(MAX_THEME_BYTES / 1024)} KB 上限`)
  const trimmed = source.trim()
  if (!trimmed)
    throw new Error('主题文件为空')
  const removed: string[] = []
  const { hoisted, scoped } = transformNodes(parseRules(stripComments(trimmed)), removed)
  const sections = [...hoisted]
  if (scoped.length)
    sections.push(`${SCOPE_RULE} {\n${scoped.join('\n')}\n}`)
  return {
    css: sections.join('\n\n'),
    removed,
  }
}

const STYLE_ID = 'sigma-theme-style'

/** 把清洗后的 CSS 挂到全局 <style>;传 null 移除(回到原版外观) */
export function mountThemeStyle(css: string | null): void {
  let tag = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (!css) {
    tag?.remove()
    return
  }
  if (!tag) {
    tag = document.createElement('style')
    tag.id = STYLE_ID
    document.head.appendChild(tag)
  }
  tag.textContent = css
}
