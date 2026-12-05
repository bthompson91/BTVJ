import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

export type NdiStatus = {
  running: boolean
  reason: string
  pid?: number
  searched?: string[]
}

let child: ChildProcessWithoutNullStreams | null = null

function binaryName(): string {
  return process.platform === 'win32' ? 'ndi-bridge.exe' : 'ndi-bridge'
}

/** Where the helper could live, in order of preference. */
export function candidatePaths(): string[] {
  const name = binaryName()
  const appPath = app.getAppPath()
  return [
    // Packaged app (electron-builder extraResources -> resources/ndi-bridge/)
    path.join(process.resourcesPath, 'ndi-bridge', name),
    // Dev: built Rust crate next to the repo
    path.join(appPath, 'crates', 'ndi-bridge', 'target', 'release', name),
    path.join(appPath, 'crates', 'ndi-bridge', 'target', 'debug', name),
  ]
}

export function startNdiBridge(opts: {
  syphonSource: string
  ndiName: string
}): NdiStatus {
  if (child) return { running: true, reason: 'already running', pid: child.pid }
  const searched = candidatePaths()
  const bin = searched.find((p) => fs.existsSync(p))
  if (!bin) {
    console.log('[ndi-bridge] not built yet — searched:', searched)
    return { running: false, reason: 'not-built', searched }
  }
  console.log('[ndi-bridge] starting', bin, opts)
  child = spawn(bin, [
    '--syphon-source', opts.syphonSource,
    '--ndi-name', opts.ndiName,
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (d: Buffer) => console.log('[ndi-bridge]', d.toString().trim()))
  child.stderr.on('data', (d: Buffer) => console.log('[ndi-bridge:err]', d.toString().trim()))
  child.on('exit', (code) => {
    console.log('[ndi-bridge] exited with code', code)
    child = null
  })
  return { running: true, reason: 'started', pid: child.pid }
}

export function stopNdiBridge(): NdiStatus {
  if (!child) return { running: false, reason: 'not running' }
  child.kill()
  child = null
  return { running: false, reason: 'stopped' }
}

export function ndiBridgeStatus(): NdiStatus {
  return child
    ? { running: true, reason: 'running', pid: child.pid }
    : { running: false, reason: 'not running' }
}
