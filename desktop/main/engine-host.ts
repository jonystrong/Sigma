import type { WebContents } from 'electron'
import type { AgentEngine, EngineEvent, GroupMeta } from '../../src/agent/types'
import type { PermissionMode } from '../../src/permissions/types'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
// @env node
import { homedir } from 'node:os'
import { basename, dirname } from 'node:path'
import { dialog, ipcMain, shell } from 'electron'
import { createAgentEngine } from '../../src/agent/engine'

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
  ipcMain.handle('sigma:abort', (_event, sessionId?: string) => engine.abort(sessionId))
  ipcMain.handle('sigma:running-sessions', () => engine.runningSessions())
  ipcMain.handle('sigma:new-session', (_event, cwd?: string) => engine.newSession(cwd))
  ipcMain.handle('sigma:list-sessions', () => engine.listSessions())
  ipcMain.handle('sigma:history', (_event, sessionId?: string) => engine.history(sessionId))
  ipcMain.handle('sigma:list-turns', (_event, sessionId?: string) => engine.listTurns(sessionId))
  ipcMain.handle('sigma:rewind-turn', (_event, index: number) => engine.rewindToTurn(index))
  ipcMain.handle('sigma:fork-turn', (_event, index: number) => engine.forkFromTurn(index))
  ipcMain.handle('sigma:search-sessions', (_event, query: string) => engine.searchSessions(query))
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
  ipcMain.handle('sigma:fetch-provider-models', (_event, input: { baseURL: string, apiKey: string }) => engine.fetchProviderModels(input))
  ipcMain.handle('sigma:set-fallback-model', (_event, id: string) => engine.setFallbackModel(id))
  ipcMain.handle('sigma:save-credentials', (_event, input: { authToken?: string, apiKey?: string, baseURL?: string }) => engine.saveCredentials(input))
  ipcMain.handle('sigma:resolve-permission', (_event, requestId: string, allow: boolean) => engine.resolvePermission(requestId, allow))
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

  return { attach }
}
