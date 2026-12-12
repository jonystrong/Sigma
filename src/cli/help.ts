// @env node
import process from 'node:process'

export interface BannerInfo {
  model: string
  mode: string
  cwd: string
}

/** 粗略宽度估算:CJK 全角按 2 列计,ANSI 转义不计(着色必须在计算 padding 之后进行) */
function displayWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    width += code > 0x2E7F
      ? 2
      : 1
  }
  return width
}

function credentialSource(): string {
  if (process.env.ANTHROPIC_API_KEY)
    return 'ANTHROPIC_API_KEY'
  if (process.env.ANTHROPIC_AUTH_TOKEN)
    return 'ANTHROPIC_AUTH_TOKEN'
  return 'SDK 默认解析(ant auth profile)'
}

/** 启动横幅:模型/权限/目录/凭证与命令提示;先按裸文本算 padding,再单独给标题着色 */
export function buildBanner(info: BannerInfo): string {
  const lines = [
    'Sigma',
    `模型  ${info.model}`,
    `权限  ${info.mode}`,
    `目录  ${info.cwd}`,
    `凭证  ${credentialSource()}`,
    `命令  /help 查看命令 · /exit 退出`,
  ]
  const width = Math.max(...lines.map(displayWidth))
  const rows = lines.map((line, index) => {
    const pad = ' '.repeat(width - displayWidth(line))
    const content = index === 0
      ? `\x1B[1m${line}\x1B[0m`
      : line
    return `│ ${content}${pad} │`
  })
  const edge = '─'.repeat(width + 2)
  return [
    `╭${edge}╮`,
    ...rows,
    `╰${edge}╯`,
  ].join('\n')
}
