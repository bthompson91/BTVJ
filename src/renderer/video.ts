// Video sources — BTVJ v0.3.
//
// A deck can be a shader, a video clip, or a live camera. The clip /
// camera is a plain HTMLVideoElement per deck; the WebGL renderer
// uploads its current frame into the deck's scene texture every frame,
// so the clip / camera runs through that deck's pedalboard exactly
// like a shader does.
//
// Clip picking: in the Electron app the main process shows a file
// dialog and returns a real path (the output window loads the same
// path with file://). In a plain browser tab, a file input gives an
// object URL instead — that only works in the control window, there
// is no output window there anyway.
// Camera: each window (control + output) opens its own getUserMedia
// stream. On most systems the camera can be opened twice; if the
// output window's open fails, that deck falls back to black in the
// output and the control preview keeps working.

import { useCallback, useRef, useState } from 'react'
import type { DeckConfig } from './decks'

export type VideoStatus = 'off' | 'loading' | 'on' | 'denied' | 'error'

export function filePathToUrl(path: string): string {
  if (/^(blob|https?|file):/.test(path)) return path
  // Windows path (C:\...) vs POSIX (/...).
  const posix = path.replace(/\\/g, '/')
  return posix.startsWith('/') ? `file://${posix}` : `file:///${posix}`
}

export const CAMERA_DEVICE_KEY = 'btvj.cameraDeviceId'

/** Camera device chosen in Settings (persisted). The output window
 *  reads the same key, so both windows use the same camera. */
export function getCameraDeviceId(): string {
  try {
    return localStorage.getItem(CAMERA_DEVICE_KEY) ?? ''
  } catch {
    return ''
  }
}

export function useVideoSources() {
  const elsRef = useRef<(HTMLVideoElement | null)[]>([null, null])
  const streamsRef = useRef<(MediaStream | null)[]>([null, null])
  const [camStatus, setCamStatus] = useState<[VideoStatus, VideoStatus]>(['off', 'off'])
  const [camError, setCamError] = useState<[string, string]>(['', ''])
  const [clipError, setClipError] = useState<[string, string]>(['', ''])

  const ensureVideo = useCallback((deck: 0 | 1): HTMLVideoElement => {
    let el = elsRef.current[deck]
    if (!el) {
      el = document.createElement('video')
      el.loop = true
      el.muted = true
      el.playsInline = true
      el.preload = 'auto'
      el.crossOrigin = 'anonymous'
      elsRef.current[deck] = el
    }
    return el
  }, [])

  const getVideo = useCallback(
    (deck: 0 | 1): HTMLVideoElement | null => elsRef.current[deck],
    [],
  )

  const setCam = useCallback((deck: 0 | 1, status: VideoStatus, error = '') => {
    setCamStatus((prev) => {
      const next: [VideoStatus, VideoStatus] = [...prev]
      next[deck] = status
      return next
    })
    setCamError((prev) => {
      const next: [string, string] = [...prev]
      next[deck] = error
      return next
    })
  }, [])

  /** Bring a deck's video element in line with its config. Call
   *  whenever the deck config changes (kind / clipPath / playing). */
  const applyDeck = useCallback(
    async (deck: 0 | 1, config: DeckConfig) => {
      const el = ensureVideo(deck)
      if (config.kind === 'camera') {
        if (streamsRef.current[deck]) return // already running
        setCam(deck, 'loading')
        try {
          const deviceId = getCameraDeviceId()
          const stream = await navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: 1280 },
              height: { ideal: 720 },
              ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
            },
            audio: false,
          })
          streamsRef.current[deck] = stream
          el.srcObject = stream
          el.src = ''
          await el.play().catch(() => undefined)
          setCam(deck, 'on')
        } catch (err) {
          const name = err instanceof DOMException ? err.name : 'error'
          setCam(
            deck,
            name === 'NotAllowedError' ? 'denied' : 'error',
            name === 'NotAllowedError'
              ? 'Camera permission denied.'
              : `Could not open camera: ${name}`,
          )
        }
        return
      }
      // Not a camera deck: stop any camera stream for this deck.
      if (streamsRef.current[deck]) {
        streamsRef.current[deck]?.getTracks().forEach((t) => t.stop())
        streamsRef.current[deck] = null
        el.srcObject = null
        setCam(deck, 'off')
      }
      if (config.kind === 'clip' && config.clipPath) {
        const url = filePathToUrl(config.clipPath)
        if (el.dataset.src !== url) {
          el.dataset.src = url
          el.src = url
          el.load()
        }
        if (config.playing) await el.play().catch(() => undefined)
        else el.pause()
      } else {
        el.pause()
        if (el.dataset.src) {
          delete el.dataset.src
          el.removeAttribute('src')
          el.load()
        }
      }
    },
    [ensureVideo, setCam],
  )

  const setClipPlaying = useCallback(
    (deck: 0 | 1, playing: boolean) => {
      const el = elsRef.current[deck]
      if (!el) return
      if (playing) void el.play().catch(() => undefined)
      else el.pause()
    },
    [],
  )

  const videoTime = useCallback((deck: 0 | 1): number => {
    const el = elsRef.current[deck]
    return el ? el.currentTime || 0 : 0
  }, [])

  const setClipErrorAt = useCallback((deck: 0 | 1, error: string) => {
    setClipError((prev) => {
      const next: [string, string] = [...prev]
      next[deck] = error
      return next
    })
  }, [])

  return {
    ensureVideo, getVideo, applyDeck, setClipPlaying, videoTime,
    camStatus, camError, clipError, setClipErrorAt,
  }
}
