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

const api = {
  getDisplays: (): Promise<DisplayInfo[]> =>
    ipcRenderer.invoke('btvj:get-displays'),
  showOutput: (displayId?: number): Promise<OutputState> =>
    ipcRenderer.invoke('btvj:show-output', displayId),
  hideOutput: (): Promise<OutputState> => ipcRenderer.invoke('btvj:hide-output'),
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
