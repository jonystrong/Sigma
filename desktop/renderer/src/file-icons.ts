/**
 * 文件类型图标映射。
 *
 * 图标来源：@crabnebula/file-icons v0.1.0（底层为 vscode-icons），
 * 许可证：MIT OR Apache-2.0。仅挑选常用扩展名对应的 SVG，避免整包引入。
 * SVG 放在 ./assets/file-icons/ 下，由 Vite 按需构建为资源 URL。
 */
const iconAssets = import.meta.glob<string>('./assets/file-icons/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
})

const urls: Record<string, string> = {}
for (const [path, url] of Object.entries(iconAssets)) {
  const id = path.match(/([^/]+)\.svg$/)?.[1]
  if (id)
    urls[id] = url
}

/** 扩展名 → 图标 ID（来自 file-icons 的匹配结果）。 */
const extensionIcons: Record<string, string> = {
  'ts': '598',
  'tsx': '503',
  'js': '288',
  'jsx': '485',
  'vue': '639',
  'svelte': '564',
  'astro': '28',
  'html': '248',
  'css': '114',
  'scss': '539',
  'sass': '535',
  'less': '315',
  'styl': '560',
  'json': '277',
  'jsonc': '277',
  'json5': '291',
  'yaml': '670',
  'yml': '670',
  'toml': '595',
  'ini': '264',
  'properties': '80',
  'env': '151',
  'md': '345',
  'mdx': '346',
  'rst': '500',
  'adoc': '11',
  'txt': '607',
  'log': '319',
  'xml': '663',
  'sql': '553',
  'db': '142',
  'sqlite': '525',
  'py': '458',
  'pyc': '53',
  'go': '222',
  'rs': '499',
  'java': '282',
  'kt': '303',
  'swift': '517',
  'rb': '477',
  'php': '435',
  'c': '92',
  'h': '119',
  'cpp': '110',
  'hpp': '120',
  'hh': '120',
  'cs': '112',
  'fs': '195',
  'scala': '537',
  'sh': '541',
  'ps1': '452',
  'bat': '55',
  'lua': '323',
  'pl': '442',
  'r': '486',
  'jl': '287',
  'ex': '171',
  'erl': '155',
  'hs': '247',
  'ml': '384',
  'dart': '141',
  'groovy': '227',
  'gradle': '226',
  'cmake': '90',
  'mk': '230',
  'dockerfile': '126',
  'pdf': '433',
  'doc': '648',
  'docx': '648',
  'xls': '172',
  'xlsx': '172',
  'ppt': '426',
  'pptx': '426',
  'png': '256',
  'jpg': '256',
  'jpeg': '256',
  'gif': '256',
  'webp': '256',
  'bmp': '256',
  'ico': '256',
  'svg': '565',
  'psd': '453',
  'ai': '17',
  'sketch': '543',
  'mp3': '8',
  'wav': '8',
  'ogg': '8',
  'flac': '8',
  'mp4': '623',
  'mov': '623',
  'avi': '623',
  'mkv': '623',
  'webm': '623',
  'zip': '673',
  'tar': '673',
  'gz': '673',
  'tgz': '673',
  'bz2': '673',
  'xz': '673',
  '7z': '673',
  'rar': '673',
  'wasm': '650',
  'map': '341',
  'tsbuildinfo': '599',
  'bin': '53',
  'exe': '53',
  'dll': '53',
  'so': '53',
  'class': '105',
  'jar': '281',
  'ttf': '189',
  'otf': '189',
  'woff': '189',
  'woff2': '189',
  'eot': '189',
  'ipynb': '279',
  'proto': '451',
  'gql': '205',
  'http': '249',
  'lockb': '65',
}

/** 特殊文件名 → 图标 ID。 */
const filenameIcons: Record<string, string> = {
  '.gitignore': '201',
  '.gitattributes': '201',
  '.gitmodules': '201',
  '.editorconfig': '154',
  '.npmrc': '362',
  '.nvmrc': '361',
  '.env': '151',
  '.eslintrc': '157',
  '.eslintrc.json': '157',
  '.prettierrc': '402',
  'docker-compose.yml': '670',
  'cmakelists.txt': '607',
  'readme.md': '345',
  'changelog.md': '345',
  'package.json': '362',
  'package-lock.json': '362',
  'pnpm-lock.yaml': '413',
  'yarn.lock': '667',
  'tsconfig.json': '579',
  'vite.config.ts': '621',
  'vitest.config.ts': '622',
  'makefile': '230',
  'dockerfile': '126',
  '.dockerignore': '126',
  'license': '607',
  'copying': '607',
}

/** 同一类文件的常见别名，指向已收录的扩展名。 */
const aliasExtensions: Record<string, string> = {
  mjs: 'js',
  cjs: 'js',
  mts: 'ts',
  cts: 'ts',
  htm: 'html',
  markdown: 'md',
  conf: 'ini',
  csv: 'txt',
  tsv: 'txt',
  kts: 'kt',
  cc: 'cpp',
  cxx: 'cpp',
  fsx: 'fs',
  bash: 'sh',
  zsh: 'sh',
  fish: 'sh',
  cmd: 'bat',
  exs: 'ex',
  make: 'mk',
  odt: 'doc',
  fig: 'sketch',
  lock: 'map',
  dylib: 'so',
  war: 'jar',
  rds: 'db',
  parquet: 'db',
  arrow: 'db',
  avro: 'db',
  graphql: 'gql',
  rest: 'http',
  postman: 'http',
}

function iconIdForName(name: string): string | undefined {
  const lower = name.toLowerCase()

  const exact = filenameIcons[lower]
  if (exact)
    return exact

  if (lower.startsWith('.env'))
    return extensionIcons.env
  if (lower.startsWith('.eslintrc'))
    return filenameIcons['.eslintrc']
  if (lower.startsWith('.prettierrc'))
    return filenameIcons['.prettierrc']

  const dot = lower.lastIndexOf('.')
  if (dot < 0)
    return undefined

  const ext = lower.slice(dot + 1)
  return extensionIcons[aliasExtensions[ext] ?? ext]
}

/** 返回文件图标的资源 URL；未知类型返回 undefined，由调用方决定兜底图标。 */
export function fileIconUrl(name: string): string | undefined {
  const id = iconIdForName(name)
  return id ? urls[id] : undefined
}
