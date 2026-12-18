---
name: sigma-theme
description: 为 Sigma 桌面端编写「样式主题文件」(~/.sigma/themes/*.css)。当用户要求换主题、生成主题配色、玻璃质感、星空质感、四季主题等样式文件,或询问样式文件格式、兼容性规则、为什么主对话框不受主题影响时使用。主题可自定义除主对话框外全部区域的颜色与装饰元素;按本规范生成的文件与原版及内置预设(春夏秋冬/亮色玻璃/暗色星空)完全兼容。
---

# Sigma 样式主题文件规范 v1

你的任务:按本规范生成一个 **纯 CSS** 样式主题文件,写入 `~/.sigma/themes/<id>.css`。文件写好后,用户在标题栏「样式主题」下拉里选择即可生效(下拉展开时会重新扫描目录,无需重启)。内置预设(spring/summer/autumn/winter/light-glass/dark-starry)与所有用户主题共用同一套清洗与注入链路。

## 1. 文件要求(机器校验,不满足会被拒绝加载)

| 项 | 要求 |
|---|---|
| 路径 | `~/.sigma/themes/<id>.css`(Windows 即 `C:\Users\<用户>\.sigma\themes\`) |
| id | 只允许中文/字母/数字/下划线/连字符,不含点与路径分隔符 |
| 编码 | UTF-8 |
| 大小 | ≤ 256 KB |
| 语法 | 标准 CSS;大括号必须配对;**不支持源文件内嵌套规则**(不要写 `.a { .b {} }`) |

清洗器(`sanitizeThemeCss`)逐条处理规则;任何一条不合法只会被**丢弃并提示**,不会让整个文件失效——只有结构损坏(括号不配对、超大小、空文件)才整体拒绝。

## 2. 注入模型(为什么主对话框不受影响)

- 变量提升:写在 `:root` / `html` / `html.light` 下的**纯自定义属性**(`--*`)规则被提升为全局变量。
- 作用域包裹:其余所有规则自动包进 `@scope (.app) to (.chat-col)` 并给每个选择器加 `#app ` 前缀(提高特异性以压过组件 scoped 样式)。CSS 作用域在结构上保证规则**永远匹配不到主对话区子树**。
- 主对话区锁定:主对话框容器 `.chat-col` 带 `.theme-locked` 类,应用样式表已把原始调色板重新钉死;主题变量对它不生效。选择器里出现 `.chat-col` 的规则会被整条丢弃。
- 因此:`body` / `html` / `#app` 级规则在作用域外,不生效——改全局背景请用 `:root { --bg: ... }`。

**受保护范围(不要写这些选择器,写了也会被丢弃):** `.chat-col` 及其子树(聊天头部/消息流/输入框/排队消息)。主对话区样式 = 原版,这是产品契约,不是缺陷。

## 3. 可覆盖的变量表(全部可选,只写要改的)

| 变量 | 含义 |
|---|---|
| `--bg` | 应用底色 |
| `--panel` | 面板底色(侧栏/工具栏/菜单/弹层) |
| `--border` | 边框 |
| `--text` | 正文 |
| `--dim` | 次要文字 |
| `--accent` | 强调色(选中/链接/焦点) |
| `--danger` / `--warn` / `--ok` | 危险/警告/成功 |
| `--accent-soft` / `--accent-strong` | 强调色柔光底/高亮底(建议 rgba 8%/16%) |
| `--on-accent` | 强调色上的文字 |
| `--danger-soft` / `--danger-border` / `--on-danger` | 危险色派生 |
| `--ok-border` | 成功色描边 |
| `--overlay` | 遮罩层 |
| `--shadow-color` | 投影 |
| `--md-code-bg` | markdown 代码块底色 |
| `--hl-keyword` / `--hl-string` / `--hl-number` / `--hl-comment` / `--hl-title` / `--hl-built` / `--hl-attr` | 语法高亮 token 色 |

**明暗模式**:应用有 `html.light` 类切换。要两种模式都好看,就同时写 `:root {}`(暗色基调)与 `html.light {}`(亮色基调);只写 `:root` 则两种模式共用同一套值(玻璃/星空预设即此做法)。

## 4. 可定制的区域与选择器(作用域内)

| 区域 | 常用选择器 |
|---|---|
| 应用画布/背景 | `.app`(可加 `::before` 装饰层,记得 `position: relative` + `pointer-events: none`) |
| 标题栏 | `.titlebar`、`.bar-btn`、`.win-btn`、`.chip`、`.style-select` |
| 左侧会话栏 | `.sidebar` |
| 右侧工具栏 | `.tool-sidebar`、`.tabbar` |
| 下拉/弹层 | `.sel-menu`、`.menu`、`.backdrop`、`.panel` |
| 通用控件 | `button`、`input`、`textarea`、`select`(会同时影响对话区内控件的外观变量,颜色仍被锁定) |

**主题元素**:每个主题应带装饰元素(渐变发丝线、点阵纹理、光晕、星野等),用纯 CSS(gradient / radial-gradient / box-shadow / ::before / ::after)实现;`@keyframes` 允许(会被原样提升)。参考内置预设的写法。

## 5. 禁止事项(违规规则会被丢弃并提示用户)

1. `@import` / `@namespace` / `@charset` —— 一律丢弃(不允许外部引入)。
2. `url()` 只允许 `data:` 协议;网络/本地路径的 url 会被丢弃。
3. 选择器包含 `.chat-col` —— 整条丢弃(主对话区受保护)。
4. `javascript:` 值 —— 丢弃。
5. 源文件内嵌套规则 —— 解析报错,整个文件拒绝。

## 6. 文件模板(以此为准生成)

```css
/* Sigma 样式主题 · <主题名>(<id>)
   契约见 .claude/skills/sigma-theme/SKILL.md;
   主对话区(.chat-col)受保护,本文件不写它的选择器。 */

/* ===== 暗色基调 ===== */
:root {
  --bg: #101418;
  --panel: #171d24;
  --border: #2a323c;
  --text: #d7dde3;
  --dim: #8a949e;
  --accent: #4cc9f0;
  --danger: #e5484d;
  --warn: #f5a524;
  --ok: #4ade80;
  --accent-soft: rgb(76 201 240 / 8%);
  --accent-strong: rgb(76 201 240 / 14%);
  --on-accent: #12313a;
  --danger-soft: rgb(229 72 77 / 8%);
  --danger-border: #5a2a2d;
  --ok-border: #2f4a38;
  --on-danger: #ffffff;
  --overlay: rgb(0 0 0 / 55%);
  --shadow-color: rgb(0 0 0 / 50%);
  --md-code-bg: #0d1117;
  --hl-keyword: #c678dd;
  --hl-string: #98c379;
  --hl-number: #d19a66;
  --hl-comment: #7f848e;
  --hl-title: #61afef;
  --hl-built: #e5c07b;
  --hl-attr: #d19a66;
}

/* ===== 亮色基调(可选;只写 :root 时删除本段) ===== */
html.light {
  /* 同上变量,亮色取值 */
}

/* ===== 主题元素 ===== */
.titlebar {
  position: relative;
  border-bottom-color: transparent;
}

.titlebar::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  background: linear-gradient(90deg, <强调色>, <辅助色>);
}

.app {
  background:
    radial-gradient(55% 40% at 100% 0%, <柔光 rgba>, transparent 70%),
    var(--bg);
}

.sidebar {
  background-image: radial-gradient(circle at 10px 14px, <纹理 rgba> 3px, transparent 3.5px);
  background-size: 96px 96px;
}
```

## 7. 生成流程(按顺序执行)

1. 和用户确认:主题名 / id / 基调(暗、亮、双模式)/ 关键色与装饰元素(如"樱粉+花瓣点阵")。
2. 按第 6 节模板写完整 CSS;变量改动保持成对(改 `--accent` 时同步 `--accent-soft`/`--accent-strong`/`--on-accent`,保证对比度)。
3. 自查第 1、5 节的机器校验项(括号配对、无 @import、url 仅 data:、无 `.chat-col`、≤256KB、无嵌套)。
4. 用 write_file 写入 `~/.sigma/themes/<id>.css`;告诉用户在标题栏「样式主题」下拉选择(展开即刷新列表)。
5. 用户反馈"某区域没生效"时:先查该选择器是否在作用域内(第 4 节)、是否被第 5 节规则丢弃;应用会在通知流里列出被忽略的规则数,可据此修正后重写文件。

## 8. 兼容性保证(原版升级不破坏主题)

- 只依赖第 3 节变量与第 4 节选择器;不要依赖具体组件的内部类名(如消息条目、按钮内部结构)。
- 未写到的变量自动回退到当前模式的原版值;新增变量对旧主题无影响(向后兼容)。
- 内置预设文件 `desktop/renderer/src/themes/*.css` 是最佳参考实现;生成前可读取其一对照。
