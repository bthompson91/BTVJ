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
  const elsRef = useRef<(HTMLVideoElement | null)[]>([null, null, null, null])
  const streamsRef = useRef<(MediaStream | null)[]>([null, null, null, null])
  const [camStatus, setCamStatus] = useState<VideoStatus[]>(['off', 'off', 'off', 'off'])
  const [camError, setCamError] = useState<string[]>(['', '', '', ''])
  const [clipError, setClipError] = useState<string[]>(['', '', '', ''])
  // --- Clip transport (v0.6 Phase 2) ---
  /** Beat Loop anchor: where the re-loop slice starts (set when the
   *  loop is switched on). */
  const beatAnchorRef = useRef<(number | null)[]>([null, null, null, null])
  const beatLoopRef = useRef<(0 | 1 | 2 | 4)[]>([0, 0, 0, 0])
  /** Bounce (ping-pong): true while stepping backwards. */
  const bounceRevRef = useRef<boolean[]>([false, false, false, false])

  const ensureVideo = useCallback((deck: number): HTMLVideoElement => {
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
    (deck: number): HTMLVideoElement | null => elsRef.current[deck] ?? null,
    [],
  )

  const setCam = useCallback((deck: number, status: VideoStatus, error = '') => {
    setCamStatus((prev) => {
      const next = [...prev]
      next[deck] = status
      return next
    })
    setCamError((prev) => {
      const next = [...prev]
      next[deck] = error
      return next
    })
  }, [])

  /** Bring a deck's video element in line with its config. Call
   *  whenever the deck config changes (kind / clipPath / playing). */
  const applyDeck = useCallback(
    async (deck: number, config: DeckConfig) => {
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
    (deck: number, playing: boolean) => {
      const el = elsRef.current[deck]
      if (!el) return
      if (playing) void el.play().catch(() => undefined)
      else el.pause()
    },
    [],
  )

  const videoTime = useCallback((deck: number): number => {
    const el = elsRef.current[deck]
    return el ? el.currentTime || 0 : 0
  }, [])

  const videoDuration = useCallback((deck: number): number => {
    const el = elsRef.current[deck]
    const d = el?.duration
    return typeof d === 'number' && Number.isFinite(d) ? d : 0
  }, [])

  /** Jump a clip deck to an absolute time (cue point, random jump). */
  const jumpToTime = useCallback((deck: number, t: number) => {
    const el = elsRef.current[deck]
    if (!el) return
    const d = videoDuration(deck)
    const clamped = d > 0 ? Math.min(Math.max(0, t), d - 0.01) : Math.max(0, t)
    try {
      el.currentTime = clamped
    } catch {
      /* seek failed — leave it */
    }
    bounceRevRef.current[deck] = false
  }, [videoDuration])

  /** Random-position jump: somewhere between the in and out points
   *  (or the whole clip when no trim is set). */
  const jumpRandom = useCallback(
    (deck: number, config: DeckConfig) => {
      const d = videoDuration(deck)
      if (d <= 0) return
      const lo = config.inPoint ?? 0
      const hi = config.outPoint && config.outPoint > lo ? config.outPoint : d
      jumpToTime(deck, lo + Math.random() * Math.max(0.01, hi - lo))
    },
    [jumpToTime, videoDuration],
  )

  /**
   * Per-frame clip transport: in/out trim, play modes, Beat Loop.
   * Call every animation frame from the control tick (the output
   * window follows via the existing videoTimes sync). `dt` is
   * seconds since the last tick. Returns 'once-done' when a
   * play-once / play-once-and-hold clip reaches its out point, so
   * the caller can flip the deck's playing flag.
   *
   * Bounce is the honest compromise: HTML video cannot play
   * backwards, so the reverse leg is frame-stepped — the element
   * is paused and currentTime is walked back at ~1x speed. It
   * looks like reverse playback at low frame rates; short loops
   * hide it best.
   */
  const tickTransport = useCallback(
    (
      deck: number,
      config: DeckConfig,
      secondsPerBeat: number | null,
      dt: number,
    ): 'once-done' | null => {
      const el = elsRef.current[deck]
      if (!el || config.kind !== 'clip' || !config.clipPath) return null
      const dur = videoDuration(deck)
      if (dur <= 0 || el.readyState < 2) return null
      const inT = config.inPoint ?? 0
      const outT = config.outPoint && config.outPoint > inT ? config.outPoint : dur

      // Bounce reverse leg runs while the element is PAUSED (the
      // reverse is frame-stepped by walking currentTime back), so
      // it must be checked before the paused early-return below.
      if (bounceRevRef.current[deck]) {
        const t = el.currentTime
        const next = t - dt
        if (next <= inT) {
          bounceRevRef.current[deck] = false
          try {
            el.currentTime = inT
          } catch {
            /* ignore */
          }
          void el.play().catch(() => undefined)
        } else {
          try {
            el.currentTime = next
          } catch {
            /* ignore */
          }
        }
        return null
      }

      if (!config.playing || el.paused) {
        // Paused decks don't advance — but keep the Beat Loop
        // anchor honest for when play resumes.
        if (config.beatLoop === 0) beatAnchorRef.current[deck] = null
        return null
      }
      let t = el.currentTime

      // Beat Loop anchor: (re)set when the loop is switched on.
      if (config.beatLoop !== beatLoopRef.current[deck]) {
        beatLoopRef.current[deck] = config.beatLoop
        beatAnchorRef.current[deck] = config.beatLoop > 0 ? Math.max(inT, t) : null
        bounceRevRef.current[deck] = false
      }
      if (config.beatLoop > 0 && secondsPerBeat) {
        const anchor = beatAnchorRef.current[deck] ?? inT
        const len = config.beatLoop * secondsPerBeat
        if (t >= anchor + len) {
          try {
            el.currentTime = anchor
          } catch {
            /* ignore */
          }
          return null
        }
        if (t < anchor) {
          try {
            el.currentTime = anchor
          } catch {
            /* ignore */
          }
          return null
        }
      }

      if (t < inT) {
        try {
          el.currentTime = inT
        } catch {
          /* ignore */
        }
        return null
      }
      if (t >= outT) {
        if (config.playMode === 'bounce') {
          bounceRevRef.current[deck] = true
          el.pause()
          return null
        }
        if (config.playMode === 'once') {
          el.pause()
          return 'once-done'
        }
        if (config.playMode === 'once-hold') {
          // Hold on the last frame, just before the out point.
          try {
            el.currentTime = Math.max(inT, outT - 0.04)
          } catch {
            /* ignore */
          }
          el.pause()
          return 'once-done'
        }
        // loop (default): back to the in point.
        try {
          el.currentTime = inT
        } catch {
          /* ignore */
        }
      }
      return null
    },
    [videoDuration],
  )

  const setClipErrorAt = useCallback((deck: number, error: string) => {
    setClipError((prev) => {
      const next = [...prev]
      next[deck] = error
      return next
    })
  }, [])

  return {
    ensureVideo, getVideo, applyDeck, setClipPlaying, videoTime, videoDuration,
    jumpToTime, jumpRandom, tickTransport,
    camStatus, camError, clipError, setClipErrorAt,
  }
}
