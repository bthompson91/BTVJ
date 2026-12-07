import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, screen } from 'electron'
import { ndiBridgeStatus, startNdiBridge, stopNdiBridge } from './ndiBridge'
import { satelliteFrame, satelliteStatus, startSatelliteServer, stopSatelliteServer } from './satelliteServer'
import { parseIsf, type IsfInput } from '../renderer/isf'

export type InstalledShaderMeta = {
  file: string
  id: string
  name: string
  description: string
  credit: string
  categories: string[]
  inputs: IsfInput[]
  skipped: string[]
  error?: string
}

/** Installed shaders live ONLY in the Electron userData folder —
 *  never in the repo. e.g. ~/Library/Application Support/BTVJ/shaders
 *  on macOS, %APPDATA%/BTVJ/shaders on Windows. */
export function shadersDir(): string {
  return path.join(app.getPath('userData'), 'shaders')
}

function ensureShadersDir() {
  fs.mkdirSync(shadersDir(), { recursive: true })
}

/** Plain filename only — no paths, no traversal. Returns null if bad. */
export function sanitiseShaderFile(name: string): string | null {
  const base = path.basename(name.trim())
  if (!base || base.length > 128) return null
  if (!/^[A-Za-z0-9._-]+\.fs$/i.test(base)) return null
  if (base.includes('..')) return null
  return base
}

function metaFor(file: string, source: string): InstalledShaderMeta {
  const parsed = parseIsf(source, file)
  if (!parsed.ok) {
    return {
      file, id: file.replace(/\.fs$/i, ''), name: file.replace(/\.fs$/i, ''),
      description: '', credit: '', categories: [], inputs: [], skipped: [],
      error: parsed.error,
    }
  }
  const s = parsed.shader
  return {
    file, id: s.id, name: s.name, description: s.description, credit: s.credit,
    categories: s.categories, inputs: s.inputs, skipped: s.skipped,
  }
}

function listInstalledShaders(): InstalledShaderMeta[] {
  ensureShadersDir()
  const files = fs.readdirSync(shadersDir()).filter((f) => /\.fs$/i.test(f)).sort()
  return files.map((file) => {
    try {
      return metaFor(file, fs.readFileSync(path.join(shadersDir(), file), 'utf8'))
    } catch (err) {
      return {
        file, id: file.replace(/\.fs$/i, ''), name: file.replace(/\.fs$/i, ''),
        description: '', credit: '', categories: [], inputs: [], skipped: [],
        error: err instanceof Error ? err.message : 'could not read file',
      }
    }
  })
}

let controlWindow: BrowserWindow | null = null
let outputWindow: BrowserWindow | null = null
let outputWindow2: BrowserWindow | null = null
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
  // v0.4.2: 1920×1080 is now the primary target — the control UI is
  // laid out for full HD. Clamp to the display so a 1280×720 screen
  // gets a 1280×720 window (whose max-height:800 CSS still fits)
  // instead of a 1920×1080 window overflowing the screen.
  const area = screen.getPrimaryDisplay().workAreaSize
  const width = Math.min(1920, area.width)
  const height = Math.min(1080, area.height)
  controlWindow = new BrowserWindow({
    width,
    height,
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

/** v0.6 second output: a windowed window at exact canvas pixels
 *  (e.g. 1366x336), fed the same VisualState as the main output.
 *  Windowed, not fullscreen — a true custom raster needs an OS/GPU
 *  custom resolution; this is the window at that size inside a
 *  standard raster, for the LED processor to crop.
 *  v0.6 Phase 2: optional displayId puts the window on a chosen
 *  display (top-left of that display's bounds). */
function createOutputWindow2(width?: number, height?: number, displayId?: number) {
  const w = Math.max(64, Math.min(8192, Math.floor(width ?? 1920)))
  const h = Math.max(64, Math.min(8192, Math.floor(height ?? 1080)))
  const display = displayId
    ? screen.getAllDisplays().find((d) => d.id === displayId)
    : undefined
  const x = display ? display.bounds.x : undefined
  const y = display ? display.bounds.y : undefined
  if (outputWindow2 && !outputWindow2.isDestroyed()) {
    outputWindow2.setSize(w, h)
    if (x !== undefined && y !== undefined) outputWindow2.setPosition(x, y)
    outputWindow2.show()
    return outputWindow2
  }
  outputWindow2 = new BrowserWindow({
    x,
    y,
    width: w,
    height: h,
    frame: true,
    backgroundColor: '#000000',
    title: `BTVJ — Output 2 (${w}x${h})`,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  loadRenderer(outputWindow2, 'output')
  outputWindow2.on('closed', () => {
    outputWindow2 = null
  })
  return outputWindow2
}

function output2State() {
  return {
    visible: !!outputWindow2 && outputWindow2.isVisible(),
    fullscreen: false,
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
  ipcMain.handle('btvj:show-output-2', (_e, opts?: { width?: number; height?: number; displayId?: number }) => {
    createOutputWindow2(opts?.width, opts?.height, opts?.displayId)
    return output2State()
  })
  ipcMain.handle('btvj:hide-output-2', () => {
    outputWindow2?.hide()
    return output2State()
  })

  // --- Visual state relay: control window -> output window ---
  // The control window owns the params + audio analysis; it sends a
  // small state object every animation frame and main forwards it.
  ipcMain.on('btvj:visual-state', (_e, state) => {
    if (outputWindow && !outputWindow.isDestroyed()) {
      outputWindow.webContents.send('btvj:visual-state', state)
    }
    if (outputWindow2 && !outputWindow2.isDestroyed()) {
      outputWindow2.webContents.send('btvj:visual-state', state)
    }
  })

  // --- NDI helper (stub until crates/ndi-bridge is built) ---
  ipcMain.handle('btvj:ndi-start', (_e, opts: { syphonSource: string; ndiName: string }) =>
    startNdiBridge(opts),
  )
  ipcMain.handle('btvj:ndi-stop', () => stopNdiBridge())
  ipcMain.handle('btvj:ndi-status', () => ndiBridgeStatus())

  // --- Satellite Screens (v0.8): built-in LAN server + MJPEG tiles ---
  ipcMain.handle('btvj:satellite-start', (_e, opts: { port: number; tileCount: number }) =>
    startSatelliteServer(opts?.port ?? 8931, opts?.tileCount ?? 4),
  )
  ipcMain.handle('btvj:satellite-stop', () => stopSatelliteServer())
  ipcMain.handle('btvj:satellite-status', () => satelliteStatus())
  ipcMain.on('btvj:satellite-frame', (_e, frame: { tile: number; data: ArrayBuffer }) => {
    if (!frame || typeof frame.tile !== 'number' || !frame.data) return
    satelliteFrame(frame.tile, Buffer.from(frame.data))
  })

  // --- Installed shaders (Ghost Arcade installs, userData only) ---
  ipcMain.handle('btvj:shaders-list', () => listInstalledShaders())
  ipcMain.handle('btvj:shaders-dir', () => shadersDir())
  ipcMain.handle('btvj:shaders-load', (_e, file: string) => {
    const safe = sanitiseShaderFile(file)
    if (!safe) throw new Error(`Bad shader filename: ${file}`)
    const source = fs.readFileSync(path.join(shadersDir(), safe), 'utf8')
    return { file: safe, source, meta: metaFor(safe, source) }
  })
  ipcMain.handle('btvj:shaders-uninstall', (_e, file: string) => {
    const safe = sanitiseShaderFile(file)
    if (!safe) throw new Error(`Bad shader filename: ${file}`)
    fs.unlinkSync(path.join(shadersDir(), safe))
    return { removed: safe }
  })
  ipcMain.handle('btvj:shaders-install', async (_e, url: string, fileHint?: string) => {
    // Download a .fs from a URL (the Ghost Arcade catalog), validate
    // the ISF header, and write it to userData/shaders. Nothing is
    // ever written into the repo.
    let parsedUrl: URL
    try {
      parsedUrl = new URL(url)
    } catch {
      throw new Error(`Not a valid URL: ${url}`)
    }
    if (parsedUrl.protocol !== 'https:') throw new Error('Only https: shader URLs are allowed.')
    const hint = fileHint ? sanitiseShaderFile(fileHint) : null
    const fromUrl = sanitiseShaderFile(path.basename(parsedUrl.pathname))
    const file = hint ?? fromUrl
    if (!file) throw new Error('Could not work out a safe .fs filename for that URL.')
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 20000)
    let source: string
    try {
      const res = await fetch(url, { signal: ctrl.signal })
      if (!res.ok) throw new Error(`Download returned HTTP ${res.status}.`)
      source = await res.text()
    } finally {
      clearTimeout(timer)
    }
    if (source.length > 2_000_000) throw new Error('Shader file is too large (> 2 MB).')
    const parsed = parseIsf(source, file)
    if (!parsed.ok) throw new Error(`Not a usable ISF shader: ${parsed.error}`)
    ensureShadersDir()
    fs.writeFileSync(path.join(shadersDir(), file), source, 'utf8')
    return metaFor(file, source)
  })

  // --- Lyric files + media manager (v0.6 Phase 2) ---
  ipcMain.handle('btvj:pick-text-file', async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [
        { name: 'Lyrics / subtitles', extensions: ['txt', 'srt'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (res.canceled || res.filePaths.length === 0) return null
    const file = res.filePaths[0]
    return { path: file, name: path.basename(file), content: fs.readFileSync(file, 'utf8') }
  })
  ipcMain.handle('btvj:read-text-file', (_e, filePath: string) => {
    // Re-read for the lyric player's live reload. Plain read —
    // no watcher is wired; the renderer polls this while live
    // reload is on.
    if (typeof filePath !== 'string' || !filePath) throw new Error('No file path.')
    return fs.readFileSync(filePath, 'utf8')
  })
  ipcMain.handle('btvj:check-file', (_e, filePath: string) => {
    if (typeof filePath !== 'string' || !filePath) return false
    try {
      return fs.existsSync(filePath)
    } catch {
      return false
    }
  })

  // --- Video clips + recording (v0.3) ---
  ipcMain.handle('btvj:pick-video-file', async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [
        {
          name: 'Video',
          extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'],
        },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (res.canceled || res.filePaths.length === 0) return null
    const file = res.filePaths[0]
    return { path: file, name: path.basename(file) }
  })
  ipcMain.handle('btvj:save-recording', async (_e, filename: string, data: ArrayBuffer) => {
    const safe = path.basename(String(filename || 'btvj.webm')).replace(/[^\w.-]/g, '_')
    const res = await dialog.showSaveDialog({
      defaultPath: safe,
      filters: [{ name: 'WebM video', extensions: ['webm'] }],
    })
    if (res.canceled || !res.filePath) return { saved: false }
    fs.writeFileSync(res.filePath, Buffer.from(data))
    return { saved: true, path: res.filePath }
  })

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
  stopSatelliteServer()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  stopNdiBridge()
  stopSatelliteServer()
})
