import { contextBridge, ipcRenderer } from 'electron'
import type { IsfInput } from '../renderer/isf'
import type { VisualState } from '../renderer/types'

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

export type DisplayInfo = {
  id: number
  label: string
  primary: boolean
  bounds: { x: number; y: number; width: number; height: number }
  size: { width: number; height: number }
  scaleFactor: number
}

export type OutputState = {
  visible: boolean
  fullscreen: boolean
  displayId: number | null
  displayCount: number
}

export type SatelliteStatus = {
  running: boolean
  port: number
  lanIp: string
  tileCount: number
  clients: Record<number, number>
  totalClients: number
}

const api = {
  getDisplays: (): Promise<DisplayInfo[]> =>
    ipcRenderer.invoke('btvj:get-displays'),
  showOutput: (displayId?: number): Promise<OutputState> =>
    ipcRenderer.invoke('btvj:show-output', displayId),
  hideOutput: (): Promise<OutputState> => ipcRenderer.invoke('btvj:hide-output'),
  // v0.6 second output: a second window at canvas size, same VisualState.
  // v0.6 Phase 2: displayId puts it on a chosen display.
  showOutput2: (opts?: { width?: number; height?: number; displayId?: number }): Promise<OutputState> =>
    ipcRenderer.invoke('btvj:show-output-2', opts),
  hideOutput2: (): Promise<OutputState> => ipcRenderer.invoke('btvj:hide-output-2'),
  toggleOutputFullscreen: (): Promise<OutputState> =>
    ipcRenderer.invoke('btvj:toggle-output-fullscreen'),
  getOutputState: (): Promise<OutputState> =>
    ipcRenderer.invoke('btvj:get-output-state'),
  onOutputState: (cb: (s: OutputState) => void) => {
    const listener = (_e: unknown, s: OutputState) => cb(s)
    ipcRenderer.on('btvj:output-state', listener)
    return () => { ipcRenderer.removeListener('btvj:output-state', listener) }
  },

  // Visual state relay (control -> output, via main)
  sendVisualState: (state: VisualState) =>
    ipcRenderer.send('btvj:visual-state', state),
  onVisualState: (cb: (s: VisualState) => void) => {
    const listener = (_e: unknown, s: VisualState) => cb(s)
    ipcRenderer.on('btvj:visual-state', listener)
    return () => { ipcRenderer.removeListener('btvj:visual-state', listener) }
  },

  // NDI helper stub
  ndiStart: (opts: { syphonSource: string; ndiName: string }) =>
    ipcRenderer.invoke('btvj:ndi-start', opts) as Promise<{
      running: boolean
      reason: string
      pid?: number
      searched?: string[]
    }>,
  ndiStop: () =>
    ipcRenderer.invoke('btvj:ndi-stop') as Promise<{ running: boolean; reason: string }>,
  ndiStatus: () =>
    ipcRenderer.invoke('btvj:ndi-status') as Promise<{ running: boolean; reason: string }>,

  // Syphon/Spout stub
  syphonSet: (enabled: boolean) =>
    ipcRenderer.invoke('btvj:syphon-set', enabled) as Promise<{
      enabled: boolean
      stub: boolean
    }>,

  // Video clips + recording (v0.3)
  pickVideoFile: () =>
    ipcRenderer.invoke('btvj:pick-video-file') as Promise<{
      path: string
      name: string
    } | null>,
  saveRecording: (filename: string, data: ArrayBuffer) =>
    ipcRenderer.invoke('btvj:save-recording', filename, data) as Promise<{
      saved: boolean
      path?: string
    }>,

  // Lyric files + media manager (v0.6 Phase 2)
  pickTextFile: () =>
    ipcRenderer.invoke('btvj:pick-text-file') as Promise<{
      path: string
      name: string
      content: string
    } | null>,
  readTextFile: (filePath: string) =>
    ipcRenderer.invoke('btvj:read-text-file', filePath) as Promise<string>,
  checkFile: (filePath: string) =>
    ipcRenderer.invoke('btvj:check-file', filePath) as Promise<boolean>,

  // Satellite Screens (v0.8): built-in LAN server + MJPEG tiles.
  // Frames go renderer -> main as one-way sends (no reply), so a
  // slow phone can never stall the mix.
  satelliteStart: (opts: { port: number; tileCount: number }) =>
    ipcRenderer.invoke('btvj:satellite-start', opts) as Promise<SatelliteStatus>,
  satelliteStop: () =>
    ipcRenderer.invoke('btvj:satellite-stop') as Promise<SatelliteStatus>,
  satelliteStatus: () =>
    ipcRenderer.invoke('btvj:satellite-status') as Promise<SatelliteStatus>,
  sendSatelliteFrame: (tile: number, data: ArrayBuffer) =>
    ipcRenderer.send('btvj:satellite-frame', { tile, data }),

  // Installed shaders (userData/shaders, never the repo)
  shadersList: () =>
    ipcRenderer.invoke('btvj:shaders-list') as Promise<InstalledShaderMeta[]>,
  shadersDir: () =>
    ipcRenderer.invoke('btvj:shaders-dir') as Promise<string>,
  shadersLoad: (file: string) =>
    ipcRenderer.invoke('btvj:shaders-load', file) as Promise<{
      file: string
      source: string
      meta: InstalledShaderMeta
    }>,
  shadersInstall: (url: string, fileHint?: string) =>
    ipcRenderer.invoke('btvj:shaders-install', url, fileHint) as Promise<InstalledShaderMeta>,
  shadersUninstall: (file: string) =>
    ipcRenderer.invoke('btvj:shaders-uninstall', file) as Promise<{ removed: string }>,
}

export type BtvjApi = typeof api

contextBridge.exposeInMainWorld('btvj', api)
