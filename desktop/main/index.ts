// @env node
import type { WebContents } from 'electron'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { createEngineHost } from './engine-host'

// 开发态调试:F12 / Ctrl(⌘)+Shift+I 开关 DevTools。
// preventDefault 会同时拦下默认菜单的同名快捷键,避免"开一次又关一次"。
// 打包后不注册,终端用户无法打开控制台。
function bindDevToolsShortcut(contents: WebContents, mode: 'detach' | 'right' | 'bottom' = 'detach'): void {
  if (app.isPackaged)
    return

  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown')
      return
    const byF12 = input.key === 'F12'
    const byChord = input.shift && (input.control || input.meta) && input.key.toLowerCase() === 'i'
    if (!byF12 && !byChord)
      return
    event.preventDefault()
    if (contents.isDevToolsOpened())
      contents.closeDevTools()
    else
      contents.openDevTools({ mode })
  })
}

function iconPath(): string {
  // 开发态用源码里的图;打包后图标由 electron-builder 复制到 resources/icon.png
  return app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : resolve(process.cwd(), 'src/assets/sigma.png')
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
      // 右侧工具栏的内嵌网页预览使用 <webview>
      webviewTag: true,
    },
  })

  host.attach(win.webContents)
  bindDevToolsShortcut(win.webContents)

  // Markdown 链接安全策略:窗口内不打开新窗口、不导航;http(s) 一律交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url))
      void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (/^https?:\/\//i.test(url))
      event.preventDefault()
  })

  // 内嵌预览里的新窗口交给系统浏览器,并阻止预览页跳到非网页协议
  win.webContents.on('did-attach-webview', (_event, webContents) => {
    // 预览页是独立的 webContents,有自己的控制台,同样支持 F12
    bindDevToolsShortcut(webContents, 'bottom')
    webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url))
        void shell.openExternal(url)
      return { action: 'deny' }
    })
    webContents.on('will-navigate', (event, url) => {
      if (!/^(?:https?|file):\/\//i.test(url))
        event.preventDefault()
    })
  })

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
    // 本地开发:启动即弹出一个独立的控制台窗口,不挤占主界面布局。
    // 不想每次都弹,设 SIGMA_DEVTOOLS=0 即可
    if (process.env.SIGMA_DEVTOOLS !== '0')
      win.webContents.openDevTools({ mode: 'detach' })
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
