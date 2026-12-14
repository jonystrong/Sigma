// @env node
import { join, resolve } from 'node:path'
import process from 'node:process'
import { app, BrowserWindow, ipcMain } from 'electron'
import { createEngineHost } from './engine-host'

function iconPath(): string {
  return resolve(process.cwd(), 'src/assets/sigma.png')
}

async function createWindow(): Promise<void> {
  const host = await createEngineHost()

  const win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Sigma',
    frame: false,
    icon: iconPath(),
    backgroundColor: '#101418',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      sandbox: false,
      contextIsolation: true,
    },
  })

  host.attach(win.webContents)

  // 自定义标题栏的窗口控制:minimize / toggle-maximize / close
  ipcMain.on('sigma:window-control', (_event, action: string) => {
    if (action === 'minimize') {
      win.minimize()
    }
    else if (action === 'toggle-maximize') {
      win.isMaximized()
        ? win.unmaximize()
        : win.maximize()
    }
    else if (action === 'close') {
      win.close()
    }
  })

  // 编辑菜单:作用于当前聚焦的输入框(撤销/重做/剪贴/复制/粘贴)
  const EDIT_ACTIONS = new Set(['undo', 'redo', 'cut', 'copy', 'paste'])
  ipcMain.on('sigma:edit-action', (_event, action: string) => {
    if (!EDIT_ACTIONS.has(action))
      return
    const webContents = win.webContents
    if (webContents.isDestroyed() || !webContents.isFocused())
      return
    switch (action) {
      case 'undo':
        webContents.undo()
        break
      case 'redo':
        webContents.redo()
        break
      case 'cut':
        webContents.cut()
        break
      case 'copy':
        webContents.copy()
        break
      case 'paste':
        webContents.paste()
        break
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  }
  else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  void createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0)
      void createWindow()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})
