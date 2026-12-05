import path from 'node:path'
import { app, BrowserWindow, ipcMain, screen } from 'electron'
import { ndiBridgeStatus, startNdiBridge, stopNdiBridge } from './ndiBridge'

let controlWindow: BrowserWindow | null = null
let outputWindow: BrowserWindow | null = null
let outputDisplayId: number | null = null

const isDev = !!process.env.VITE_DEV_SERVER_URL
const DEV_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173'

function loadRenderer(win: BrowserWindow, hash: string) {
  if (isDev) {
    void win.loadURL(`${DEV_URL}#${hash}`)
  } else {
    void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { hash })
  }
}

/** Pick the output display: a non-primary display if one exists, else primary. */
export function pickOutputDisplay(): Electron.Display {
  const displays = screen.getAllDisplays()
  const external = displays.find((d) => !d.primary)
  return external ?? displays[0]
}

function createControlWindow() {
  controlWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    title: 'BTVJ — Control',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  loadRenderer(controlWindow, 'control')
  controlWindow.on('closed', () => {
    controlWindow = null
  })
}

function createOutputWindow(displayId?: number) {
  const displays = screen.getAllDisplays()
  const display =
    displays.find((d) => d.id === displayId) ?? pickOutputDisplay()
  outputDisplayId = display.id

  if (outputWindow && !outputWindow.isDestroyed()) {
    outputWindow.setBounds(display.bounds)
    outputWindow.setFullScreen(true)
    outputWindow.show()
    return outputWindow
  }

  outputWindow = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    fullscreen: true,
    frame: false,
    backgroundColor: '#000000',
    title: 'BTVJ — Output',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  loadRenderer(outputWindow, 'output')
  outputWindow.on('closed', () => {
    outputWindow = null
  })
  return outputWindow
}

function outputState() {
  return {
    visible: !!outputWindow && outputWindow.isVisible(),
    fullscreen: !!outputWindow && outputWindow.isFullScreen(),
    displayId: outputDisplayId,
    displayCount: screen.getAllDisplays().length,
  }
}

function broadcastOutputState() {
  controlWindow?.webContents.send('btvj:output-state', outputState())
}

app.whenReady().then(() => {
  createControlWindow()

  // --- Displays / output window ---
  ipcMain.handle('btvj:get-displays', () =>
    screen.getAllDisplays().map((d) => ({
      id: d.id,
      label: d.label,
      primary: d.primary,
      bounds: d.bounds,
      size: d.size,
      scaleFactor: d.scaleFactor,
    })),
  )
  ipcMain.handle('btvj:show-output', (_e, displayId?: number) => {
    createOutputWindow(displayId)
    broadcastOutputState()
    return outputState()
  })
  ipcMain.handle('btvj:hide-output', () => {
    outputWindow?.hide()
    broadcastOutputState()
    return outputState()
  })
  ipcMain.handle('btvj:toggle-output-fullscreen', () => {
    if (!outputWindow) createOutputWindow()
    outputWindow?.setFullScreen(!outputWindow.isFullScreen())
    broadcastOutputState()
    return outputState()
  })
  ipcMain.handle('btvj:get-output-state', () => outputState())

  // --- Visual state relay: control window -> output window ---
  // The control window owns the params + audio analysis; it sends a
  // small state object every animation frame and main forwards it.
  ipcMain.on('btvj:visual-state', (_e, state) => {
    if (outputWindow && !outputWindow.isDestroyed()) {
      outputWindow.webContents.send('btvj:visual-state', state)
    }
  })

  // --- NDI helper (stub until crates/ndi-bridge is built) ---
  ipcMain.handle('btvj:ndi-start', (_e, opts: { syphonSource: string; ndiName: string }) =>
    startNdiBridge(opts),
  )
  ipcMain.handle('btvj:ndi-stop', () => stopNdiBridge())
  ipcMain.handle('btvj:ndi-status', () => ndiBridgeStatus())

  // --- Syphon/Spout (stub) ---
  // Real output will come via @napolab/texture-bridge, which needs
  // Electron 40+ shared textures. This build does NOT import it, so
  // the toggle is recorded here and is a no-op for now.
  let syphonEnabled = false
  ipcMain.handle('btvj:syphon-set', (_e, enabled: boolean) => {
    syphonEnabled = enabled
    console.log(
      '[syphon/spout] stub — toggle set to',
      enabled,
      '(needs @napolab/texture-bridge + Electron 40+, not wired up in v0.1)',
    )
    return { enabled: syphonEnabled, stub: true }
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createControlWindow()
  })
})

app.on('window-all-closed', () => {
  stopNdiBridge()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => stopNdiBridge())
