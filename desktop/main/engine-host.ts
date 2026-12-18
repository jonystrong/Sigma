import type { WebContents } from 'electron'
import type { AgentEngine, AuthField, EngineEvent, GroupMeta } from '../../src/agent/types'
import type { ChoiceDecision } from '../../src/interaction/types'
import type { PermissionMode } from '../../src/permissions/types'
import type { InterruptMode } from '../../src/pipeline/types'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
// @env node
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dialog, ipcMain, shell } from 'electron'
import { createAgentEngine } from '../../src/agent/engine'

interface WorkspaceEntry {
  name: string
  path: string
  kind: 'file' | 'directory'
  size?: number
  children?: WorkspaceEntry[]
}

/** 查看文件夹时默认跳过依赖与构建产物,避免把树撑爆 */
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.sigma',
  'out',
  'release',
  'dist',
  'build',
  'coverage',
  '.cache',
])
const MAX_WORKSPACE_ENTRIES = 800
const PREVIEW_MAX_CHARS = 200000
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.pdf',
  '.zip',
  '.gz',
  '.7z',
  '.rar',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.mp3',
  '.mp4',
  '.mov',
  '.wasm',
])

/** 媒体预览:扩展名 → MIME;键集合即白名单,表外文件不进媒体预览(与渲染层 mediaKindOf 对应) */
const MEDIA_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
}

/** 媒体预览大小上限:超出走 fail-honest 提示,不把超大 base64 塞进渲染层 */
const MEDIA_MAX_BYTES = 64 * 1024 * 1024

/** 用户样式主题目录:AI 或用户把 *.css 放进来即可在标题栏选用(与渲染层 256KB 上限一致) */
const USER_THEME_DIR = join(homedir(), '.sigma', 'themes')
const USER_THEME_MAX_BYTES = 256 * 1024
/** 主题 id 只允许字母/数字/下划线/连字符/CJK,防路径拼接 */
const USER_THEME_ID_RE = /^[\p{L}\p{N}_-]+$/u

/** 依次探测工作区里的静态页面入口(index.html → dist → build) */
function findStaticIndex(cwd: string): string | null {
  for (const candidate of [
    join(cwd, 'index.html'),
    join(cwd, 'dist', 'index.html'),
    join(cwd, 'build', 'index.html'),
  ]) {
    if (existsSync(candidate))
      return candidate
  }
  return null
}

/** 从 package.json 的 dev 脚本猜开发服务器端口(3000 或 Vite 默认 5173) */
async function devServerPort(cwd: string): Promise<number> {
  let port = 5173
  try {
    const pkg = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
    if (/3000/.test(pkg.scripts?.dev ?? ''))
      port = 3000
  }
  catch {
    // 解析失败时仍按 Vite 默认端口尝试
  }
  return port
}

/** 产物入口:解析指定的本地 HTML 页面(工作区内路径或 file://);不匹配则返回 null 走默认探测 */
function resolveLocalPage(cwd: string, url: string): { kind: 'file', target: string } | null {
  if (/^https?:\/\//i.test(url) || !/\.html?$/i.test(url))
    return null
  const candidate = url.startsWith('file://')
    ? fileURLToPath(url)
    : resolve(cwd, url)
  const page = insideWorkspace(cwd, candidate)
  if (!existsSync(page))
    throw new Error(`页面不存在: ${candidate}`)
  return { kind: 'file', target: pathToFileURL(page).href }
}

/** 所有路径先做工作区内校验,阻止渲染层借预览读取任意文件 */
function insideWorkspace(root: string, requested: string): string {
  const base = resolve(root)
  const target = resolve(requested)
  const rel = relative(base, target)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error(`路径不在工作区内: ${requested}`)
  return target
}

async function scanWorkspace(
  dir: string,
  depth: number,
  counter: { value: number, truncated: boolean },
): Promise<WorkspaceEntry[]> {
  if (depth > 6 || counter.value >= MAX_WORKSPACE_ENTRIES)
    return []
  const items = await readdir(dir, { withFileTypes: true })
  items.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) {
      return a.isDirectory()
        ? -1
        : 1
    }
    return a.name.localeCompare(b.name, 'zh-CN')
  })
  const entries: WorkspaceEntry[] = []
  for (const item of items) {
    if (counter.value >= MAX_WORKSPACE_ENTRIES) {
      counter.truncated = true
      break
    }
    if (IGNORED_DIRS.has(item.name))
      continue
    const full = join(dir, item.name)
    if (item.isDirectory()) {
      const children = await scanWorkspace(full, depth + 1, counter)
      counter.value++
      entries.push({
        name: item.name,
        path: full,
        kind: 'directory',
        // vue3-file-tree 对所有 folder 无条件递归 children,空数组也必须是数组,
        // 否则 undefined 会在库内 `for...of` 触发 "n is not iterable"
        children,
      })
    }
    else if (item.isFile()) {
      counter.value++
      const info = await stat(full).catch(() => null)
      entries.push({
        name: item.name,
        path: full,
        kind: 'file',
        ...(info
          ? { size: info.size }
          : {}),
      })
    }
  }
  return entries
}

/** 引擎宿主:在主进程持有 AgentEngine,经 IPC 暴露给渲染层 */
export async function createEngineHost(): Promise<{ attach: (webContents: WebContents) => void }> {
  const engine: AgentEngine = await createAgentEngine()
  const sinks = new Set<(event: EngineEvent) => void>()
  engine.onEvent(event => sinks.forEach(sink => sink(event)))

  const attach = (webContents: WebContents): void => {
    const sink = (event: EngineEvent): void => {
      if (!webContents.isDestroyed())
        webContents.send('sigma:event', event)
    }
    sinks.add(sink)
  }

  ipcMain.handle('sigma:snapshot', (_event, sessionId?: string) => engine.snapshot(sessionId))
  ipcMain.handle('sigma:send', (_event, text: string) => engine.sendMessage(text))
  ipcMain.handle('sigma:inject', (_event, text: string, sessionId?: string) => engine.injectMessage(text, sessionId))
  ipcMain.handle('sigma:abort', (_event, sessionId?: string, mode?: InterruptMode) => engine.abort(sessionId, mode))
  ipcMain.handle('sigma:resume-checkpoint', (_event, sessionId?: string) => engine.resumeFromCheckpoint(sessionId))
  ipcMain.handle('sigma:list-checkpoints', () => engine.listCheckpoints())
  ipcMain.handle('sigma:running-sessions', () => engine.runningSessions())
  ipcMain.handle('sigma:new-session', (_event, cwd?: string | null) => engine.newSession(cwd))
  ipcMain.handle('sigma:list-sessions', () => engine.listSessions())
  ipcMain.handle('sigma:history', (_event, sessionId?: string) => engine.history(sessionId))
  ipcMain.handle('sigma:list-turns', (_event, sessionId?: string) => engine.listTurns(sessionId))
  ipcMain.handle('sigma:rewind-turn', (_event, index: number) => engine.rewindToTurn(index))
  ipcMain.handle('sigma:fork-turn', (_event, index: number) => engine.forkFromTurn(index))
  ipcMain.handle('sigma:search-sessions', (_event, query: string) => engine.searchSessions(query))
  ipcMain.handle('sigma:list-file-changes', (_event, sessionId?: string) => engine.listFileChanges(sessionId))
  ipcMain.handle('sigma:clear-file-changes', (_event, sessionId?: string) => engine.clearFileChanges(sessionId))
  ipcMain.handle('sigma:resume-session', (_event, id: string) => engine.resumeSession(id))
  ipcMain.handle('sigma:remove-session', (_event, id: string) => engine.removeSession(id))
  ipcMain.handle('sigma:get-models', () => engine.getModels())
  ipcMain.handle('sigma:add-model', (_event, id: string) => engine.addModel(id))
  ipcMain.handle('sigma:remove-model', (_event, id: string) => engine.removeModel(id))
  ipcMain.handle('sigma:switch-model', (_event, id: string) => engine.switchModel(id))
  ipcMain.handle('sigma:list-model-profiles', () => engine.listModelProfiles())
  ipcMain.handle('sigma:save-model-profile', (_event, profile) => engine.saveModelProfile(profile))
  ipcMain.handle('sigma:remove-model-profile', (_event, id: string) => engine.removeModelProfile(id))
  ipcMain.handle('sigma:activate-model-profile', (_event, id: string, modelId?: string) => engine.activateModelProfile(id, modelId))
  ipcMain.handle('sigma:fetch-provider-models', (_event, input: { baseURL: string, apiKey: string, fullURL?: boolean, authField?: AuthField }) => engine.fetchProviderModels(input))
  ipcMain.handle('sigma:set-fallback-model', (_event, id: string) => engine.setFallbackModel(id))
  ipcMain.handle('sigma:save-credentials', (_event, input: { authToken?: string, apiKey?: string, baseURL?: string }) => engine.saveCredentials(input))
  ipcMain.handle('sigma:resolve-permission', (_event, requestId: string, allow: boolean) => engine.resolvePermission(requestId, allow))
  ipcMain.handle('sigma:resolve-choice', (_event, requestId: string, decision: ChoiceDecision) => engine.resolveChoice(requestId, decision))
  ipcMain.handle('sigma:resolve-auto-grant', (_event, requestId: string, allow: boolean, ttlMinutes?: number) => engine.resolveAutoModeGrant(requestId, allow, ttlMinutes))
  ipcMain.handle('sigma:persist', () => engine.persist())
  ipcMain.handle('sigma:run-command', (_event, raw: string) => engine.runCommand(raw))
  ipcMain.handle('sigma:get-permission-mode', () => engine.getPermissionMode())
  ipcMain.handle('sigma:set-permission-mode', (_event, mode: PermissionMode) => engine.setPermissionMode(mode))
  ipcMain.handle('sigma:pick-files', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
    })
    if (result.canceled)
      return []
    return result.filePaths.map(path => ({
      path,
      name: basename(path),
    }))
  })
  ipcMain.handle('sigma:pick-directory', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
    })
    if (result.canceled || result.filePaths.length === 0)
      return null
    return result.filePaths[0]
  })
  ipcMain.handle('sigma:set-working-directory', (_event, dir: string) => engine.setWorkingDirectory(dir))
  // 点凭证状态:按引擎里当前生效的凭证路径,在资源管理器里定位文件;还没建就打开它所在目录
  ipcMain.handle('sigma:show-credentials-folder', () => {
    const file = engine.getCredentialsPath()
    if (existsSync(file)) {
      shell.showItemInFolder(file)
      return
    }
    const dir = dirname(file)
    void shell.openPath(existsSync(dir)
      ? dir
      : homedir())
  })
  ipcMain.handle('sigma:get-credentials-path', () => engine.getCredentialsPath())
  ipcMain.handle('sigma:set-credentials-path', (_event, path: string) => engine.setCredentialsPath(path))
  ipcMain.handle('sigma:get-group-meta', () => engine.getGroupMeta())
  ipcMain.handle('sigma:set-group-meta', (_event, cwd: string, meta: GroupMeta | null) => engine.setGroupMeta(cwd, meta))
  // 打开某个组的工作目录(目录已不存在时如实抛错,由渲染层提示)
  ipcMain.handle('sigma:open-path', async (_event, path: string) => {
    if (!existsSync(path))
      throw new Error(`目录不存在: ${path}`)
    const error = await shell.openPath(path)
    if (error)
      throw new Error(error)
  })
  ipcMain.handle('sigma:pick-credentials-file', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [
        {
          name: 'JSON',
          extensions: ['json'],
        },
      ],
    })
    if (result.canceled || result.filePaths.length === 0)
      return null
    return result.filePaths[0]
  })
  // 附件读取:文本按 utf8 截断到 20000 字符,超出由渲染层如实标注
  const ATTACHMENT_MAX_CHARS = 20000
  ipcMain.handle('sigma:read-file', async (_event, filePath: string) => {
    const content = await readFile(filePath, 'utf8')
    return {
      path: filePath,
      name: basename(filePath),
      truncated: content.length > ATTACHMENT_MAX_CHARS,
      content: content.slice(0, ATTACHMENT_MAX_CHARS),
    }
  })

  // 粘贴/上传的图片与文件:落盘到当前会话记录目录下的 attachments,删除会话时一并清掉
  ipcMain.handle('sigma:save-attachment', (_event, input: { name: string, mimeType: string, data: string }) =>
    engine.saveAttachment(input))
  ipcMain.handle('sigma:remove-attachment', (_event, path: string) => engine.removeAttachment(path))

  // 右侧工具栏:列出会话所属工作目录的文件树(跳过依赖/构建目录并限制节点数)
  // 传 sessionId 则按该会话的目录,避免多组并发时串到全局当前目录
  ipcMain.handle('sigma:list-workspace-files', async (_event, sessionId?: string) => {
    const root = resolve(sessionId
      ? engine.cwdOf(sessionId)
      : engine.cwd)
    const counter = { value: 0, truncated: false }
    return {
      root,
      entries: await scanWorkspace(root, 0, counter),
      truncated: counter.truncated,
      ignored: [...IGNORED_DIRS],
    }
  })

  // 文件预览:限制在工作区内;二进制与超大文件只给提示,不把乱码塞进 UI
  ipcMain.handle('sigma:read-workspace-file', async (_event, requested: string, sessionId?: string) => {
    const target = insideWorkspace(sessionId
      ? engine.cwdOf(sessionId)
      : engine.cwd, requested)
    const info = await stat(target).catch(() => null)
    if (!info || info.isDirectory())
      throw new Error(`不是可预览的文件: ${requested}`)
    const ext = extname(target).toLowerCase()
    if (BINARY_EXTENSIONS.has(ext)) {
      return {
        path: target,
        name: basename(target),
        content: '二进制文件,暂不支持在标签页内预览。',
        truncated: false,
        isBinary: true,
      }
    }
    const buffer = await readFile(target)
    if (buffer.includes(0)) {
      return {
        path: target,
        name: basename(target),
        content: '检测到二进制内容,暂不支持在标签页内预览。',
        truncated: false,
        isBinary: true,
      }
    }
    const content = buffer.toString('utf8')
    return {
      path: target,
      name: basename(target),
      content: content.slice(0, PREVIEW_MAX_CHARS),
      truncated: content.length > PREVIEW_MAX_CHARS,
      isBinary: false,
    }
  })

  // 产物媒体预览:图片/视频以 data URL 返回;限工作区内、白名单扩展名、大小上限
  ipcMain.handle('sigma:read-workspace-media', async (_event, requested: string, sessionId?: string) => {
    const target = insideWorkspace(sessionId
      ? engine.cwdOf(sessionId)
      : engine.cwd, requested)
    const ext = extname(target).toLowerCase()
    const mime = MEDIA_MIME[ext]
    if (!mime)
      throw new Error(`不支持的媒体格式: ${ext || '(无扩展名)'}`)
    const info = await stat(target).catch(() => null)
    if (!info || info.isDirectory())
      throw new Error(`不是可预览的文件: ${requested}`)
    if (info.size > MEDIA_MAX_BYTES)
      throw new Error(`文件超过媒体预览上限(${Math.round(MEDIA_MAX_BYTES / 1024 / 1024)} MB),请在系统中打开`)
    const buffer = await readFile(target)
    return {
      path: target,
      name: basename(target),
      mime,
      size: info.size,
      dataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
    }
  })

  // 用户样式主题:列出 ~/.sigma/themes/*.css(标题栏选择器数据源)
  ipcMain.handle('sigma:list-user-themes', async () => {
    const names = await readdir(USER_THEME_DIR).catch(() => [] as string[])
    const themes: Array<{ id: string, name: string }> = []
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.css'))
        continue
      const info = await stat(join(USER_THEME_DIR, name)).catch(() => null)
      if (!info?.isFile() || info.size > USER_THEME_MAX_BYTES)
        continue
      themes.push({
        id: basename(name, '.css'),
        name,
      })
    }
    return themes
  })

  // 读取单个用户主题:id 白名单 + 目录越界校验 + 大小上限
  ipcMain.handle('sigma:read-user-theme', async (_event, id: string) => {
    if (!USER_THEME_ID_RE.test(id))
      throw new Error(`非法主题 id: ${id}`)
    const target = resolve(USER_THEME_DIR, `${id}.css`)
    const rel = relative(USER_THEME_DIR, target)
    if (rel.startsWith('..') || isAbsolute(rel))
      throw new Error(`主题路径越界: ${id}`)
    const info = await stat(target).catch(() => null)
    if (!info?.isFile())
      throw new Error(`主题文件不存在: ${id}.css`)
    if (info.size > USER_THEME_MAX_BYTES)
      throw new Error(`主题文件超过 ${Math.round(USER_THEME_MAX_BYTES / 1024)} KB 上限`)
    return { id, name: `${id}.css`, css: await readFile(target, 'utf8') }
  })

  // 一键打开当前目录的终端;优先系统终端,失败则退回资源管理器
  ipcMain.handle('sigma:open-workspace-terminal', async (_event, sessionId?: string) => {
    const cwd = resolve(sessionId
      ? engine.cwdOf(sessionId)
      : engine.cwd)
    const fallback = (): void => {
      void shell.openPath(cwd)
    }
    const launch = (command: string, args: string[]): void => {
      try {
        const child = spawn(command, args, {
          cwd,
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        })
        child.once('error', fallback)
        child.unref()
      }
      catch {
        fallback()
      }
    }
    if (process.platform === 'win32') {
      const safeCwd = cwd.replaceAll('\'', '\'\'')
      launch('cmd.exe', [
        '/c',
        'start',
        '',
        'powershell.exe',
        '-NoExit',
        '-Command',
        `Set-Location -LiteralPath '${safeCwd}'`,
      ])
    }
    else if (process.platform === 'darwin') {
      launch('open', ['-a', 'Terminal', cwd])
    }
    else {
      launch('x-terminal-emulator', ['--working-directory', cwd])
    }
  })

  // 预览地址解析:显式 URL > 工作区 index.html > 开发服务器端口 > 目录兜底。
  // 内嵌预览只取地址,不主动打开外部程序;系统浏览器按钮才调用 open-browser-preview。
  const resolvePreviewTarget = async (url?: string, sessionId?: string): Promise<{ kind: 'url' | 'file' | 'folder', target: string }> => {
    const cwd = resolve(sessionId
      ? engine.cwdOf(sessionId)
      : engine.cwd)
    if (url) {
      if (/^https?:\/\//i.test(url))
        return { kind: 'url', target: url }
      // 产物预览:指定本地 HTML 页面(工作区内路径或 file://),存在才返回,否则显式报错
      const page = resolveLocalPage(cwd, url)
      if (page)
        return page
    }
    const index = findStaticIndex(cwd)
    if (index)
      return { kind: 'file', target: pathToFileURL(index).href }
    if (existsSync(join(cwd, 'package.json')))
      return { kind: 'url', target: `http://localhost:${await devServerPort(cwd)}` }
    return { kind: 'folder', target: cwd }
  }

  ipcMain.handle('sigma:resolve-browser-preview', (_event, url?: string, sessionId?: string) => resolvePreviewTarget(url, sessionId))

  ipcMain.handle('sigma:open-browser-preview', async (_event, url?: string, sessionId?: string) => {
    const result = await resolvePreviewTarget(url, sessionId)
    if (result.kind === 'folder')
      await shell.openPath(result.target)
    else
      await shell.openExternal(result.target)
    return result
  })

  return { attach }
}
