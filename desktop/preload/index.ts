// @env node
import { contextBridge, ipcRenderer } from 'electron'

const bridge = {
  snapshot: (sessionId?: string): Promise<unknown> => ipcRenderer.invoke('sigma:snapshot', sessionId),
  send: (text: string): Promise<unknown> => ipcRenderer.invoke('sigma:send', text),
  inject: (text: string, sessionId?: string): Promise<unknown> => ipcRenderer.invoke('sigma:inject', text, sessionId),
  abort: (sessionId?: string, mode?: 'pause' | 'cancel' | 'discard'): Promise<void> => ipcRenderer.invoke('sigma:abort', sessionId, mode),
  resumeFromCheckpoint: (sessionId?: string): Promise<unknown> => ipcRenderer.invoke('sigma:resume-checkpoint', sessionId),
  listCheckpoints: (): Promise<unknown> => ipcRenderer.invoke('sigma:list-checkpoints'),
  runningSessions: (): Promise<unknown> => ipcRenderer.invoke('sigma:running-sessions'),
  newSession: (cwd?: string | null): Promise<void> => ipcRenderer.invoke('sigma:new-session', cwd),
  listSessions: (): Promise<unknown> => ipcRenderer.invoke('sigma:list-sessions'),
  history: (sessionId?: string): Promise<unknown> => ipcRenderer.invoke('sigma:history', sessionId),
  listTurns: (sessionId?: string): Promise<unknown> => ipcRenderer.invoke('sigma:list-turns', sessionId),
  rewindToTurn: (index: number): Promise<void> => ipcRenderer.invoke('sigma:rewind-turn', index),
  forkFromTurn: (index: number): Promise<void> => ipcRenderer.invoke('sigma:fork-turn', index),
  searchSessions: (query: string): Promise<unknown> => ipcRenderer.invoke('sigma:search-sessions', query),
  listFileChanges: (sessionId?: string): Promise<unknown> => ipcRenderer.invoke('sigma:list-file-changes', sessionId),
  clearFileChanges: (sessionId?: string): Promise<void> => ipcRenderer.invoke('sigma:clear-file-changes', sessionId),
  resumeSession: (id: string): Promise<void> => ipcRenderer.invoke('sigma:resume-session', id),
  removeSession: (id: string): Promise<void> => ipcRenderer.invoke('sigma:remove-session', id),
  listModelProfiles: (): Promise<unknown> => ipcRenderer.invoke('sigma:list-model-profiles'),
  saveModelProfile: (profile: unknown): Promise<void> => ipcRenderer.invoke('sigma:save-model-profile', profile),
  removeModelProfile: (id: string): Promise<void> => ipcRenderer.invoke('sigma:remove-model-profile', id),
  activateModelProfile: (id: string, modelId?: string): Promise<void> =>
    ipcRenderer.invoke('sigma:activate-model-profile', id, modelId),
  fetchProviderModels: (input: { baseURL: string, apiKey: string, fullURL?: boolean, authField?: string }): Promise<unknown> =>
    ipcRenderer.invoke('sigma:fetch-provider-models', input),
  setFallbackModel: (id: string): Promise<void> => ipcRenderer.invoke('sigma:set-fallback-model', id),
  windowControl: (action: 'minimize' | 'toggle-maximize' | 'close'): void =>
    void ipcRenderer.send('sigma:window-control', action),
  editAction: (action: 'undo' | 'redo' | 'cut' | 'copy' | 'paste'): void =>
    void ipcRenderer.send('sigma:edit-action', action),
  runCommand: (raw: string): Promise<unknown> => ipcRenderer.invoke('sigma:run-command', raw),
  getPermissionMode: (): Promise<unknown> => ipcRenderer.invoke('sigma:get-permission-mode'),
  setPermissionMode: (mode: string): Promise<void> => ipcRenderer.invoke('sigma:set-permission-mode', mode),
  pickFiles: (): Promise<unknown> => ipcRenderer.invoke('sigma:pick-files'),
  pickDirectory: (): Promise<unknown> => ipcRenderer.invoke('sigma:pick-directory'),
  setWorkingDirectory: (dir: string): Promise<void> => ipcRenderer.invoke('sigma:set-working-directory', dir),
  showCredentialsFolder: (): Promise<void> => ipcRenderer.invoke('sigma:show-credentials-folder'),
  getCredentialsPath: (): Promise<string> => ipcRenderer.invoke('sigma:get-credentials-path'),
  setCredentialsPath: (path: string): Promise<void> => ipcRenderer.invoke('sigma:set-credentials-path', path),
  pickCredentialsFile: (): Promise<string | null> => ipcRenderer.invoke('sigma:pick-credentials-file'),
  getGroupMeta: (): Promise<unknown> => ipcRenderer.invoke('sigma:get-group-meta'),
  setGroupMeta: (cwd: string, meta: unknown): Promise<unknown> => ipcRenderer.invoke('sigma:set-group-meta', cwd, meta),
  openPath: (path: string): Promise<void> => ipcRenderer.invoke('sigma:open-path', path),
  listWorkspaceFiles: (sessionId?: string): Promise<unknown> => ipcRenderer.invoke('sigma:list-workspace-files', sessionId),
  readWorkspaceFile: (path: string, sessionId?: string): Promise<unknown> => ipcRenderer.invoke('sigma:read-workspace-file', path, sessionId),
  readWorkspaceMedia: (path: string, sessionId?: string): Promise<unknown> => ipcRenderer.invoke('sigma:read-workspace-media', path, sessionId),
  listUserThemes: (): Promise<unknown> => ipcRenderer.invoke('sigma:list-user-themes'),
  readUserTheme: (id: string): Promise<unknown> => ipcRenderer.invoke('sigma:read-user-theme', id),
  openWorkspaceTerminal: (sessionId?: string): Promise<void> => ipcRenderer.invoke('sigma:open-workspace-terminal', sessionId),
  openBrowserPreview: (url?: string, sessionId?: string): Promise<unknown> => ipcRenderer.invoke('sigma:open-browser-preview', url, sessionId),
  resolveBrowserPreview: (url?: string, sessionId?: string): Promise<unknown> => ipcRenderer.invoke('sigma:resolve-browser-preview', url, sessionId),
  readFileContent: (path: string): Promise<unknown> => ipcRenderer.invoke('sigma:read-file', path),
  saveAttachment: (input: { name: string, mimeType: string, data: string }): Promise<unknown> =>
    ipcRenderer.invoke('sigma:save-attachment', input),
  removeAttachment: (path: string): Promise<void> => ipcRenderer.invoke('sigma:remove-attachment', path),
  getModels: (): Promise<unknown> => ipcRenderer.invoke('sigma:get-models'),
  addModel: (id: string): Promise<void> => ipcRenderer.invoke('sigma:add-model', id),
  removeModel: (id: string): Promise<void> => ipcRenderer.invoke('sigma:remove-model', id),
  switchModel: (id: string): Promise<void> => ipcRenderer.invoke('sigma:switch-model', id),
  saveCredentials: (input: { authToken?: string, apiKey?: string, baseURL?: string }): Promise<void> =>
    ipcRenderer.invoke('sigma:save-credentials', input),
  resolvePermission: (requestId: string, allow: boolean): void =>
    void ipcRenderer.invoke('sigma:resolve-permission', requestId, allow),
  resolveChoice: (requestId: string, decision: unknown): void =>
    void ipcRenderer.invoke('sigma:resolve-choice', requestId, decision),
  resolveAutoModeGrant: (requestId: string, allow: boolean, ttlMinutes?: number): void =>
    void ipcRenderer.invoke('sigma:resolve-auto-grant', requestId, allow, ttlMinutes),
  persist: (): Promise<void> => ipcRenderer.invoke('sigma:persist'),
  onEngineEvent: (callback: (event: unknown) => void): (() => void) => {
    const listener = (_event: unknown, payload: unknown): void => callback(payload)
    ipcRenderer.on('sigma:event', listener)
    return () => {
      ipcRenderer.removeListener('sigma:event', listener)
    }
  },
}

export type SigmaBridge = typeof bridge

contextBridge.exposeInMainWorld('sigma', bridge)
