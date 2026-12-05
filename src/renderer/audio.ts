import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_AUDIO, type AudioLevels } from './types'

export type MicStatus = 'off' | 'starting' | 'on' | 'denied' | 'unavailable' | 'error'

const BANDS = {
  bass: [20, 150],
  mid: [150, 2000],
  treble: [2000, 12000],
} as const

/**
 * Mic -> Web Audio AnalyserNode. Runs its own rAF loop and writes the
 * latest levels into `levelsRef` every frame (cheap, no React renders).
 * A throttled snapshot is kept in state for the level meters (~10 Hz).
 * Bass drives scale/beat, treble drives hue, overall level drives
 * brightness — the wiring itself lives in App.tsx / the shader.
 */
const SENS_KEY = 'btvj.audioSensitivity'
const SMOOTH_KEY = 'btvj.audioSmoothing'
const DEVICE_KEY = 'btvj.audioDeviceId'

function loadNumber(key: string, fallback: number): number {
  try {
    const v = Number(localStorage.getItem(key) ?? '')
    return Number.isFinite(v) ? v : fallback
  } catch {
    return fallback
  }
}

export function useAudioAnalyser() {
  const [micStatus, setMicStatus] = useState<MicStatus>('off')
  const [micError, setMicError] = useState('')
  // v0.4: sensitivity/smoothing are settings — persisted, not reset
  // on every launch.
  const [sensitivity, setSensitivityState] = useState(() => loadNumber(SENS_KEY, 1))
  const [smoothing, setSmoothingState] = useState(() => loadNumber(SMOOTH_KEY, 0.5))
  const [meter, setMeter] = useState<AudioLevels>(DEFAULT_AUDIO)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [deviceId, setDeviceIdState] = useState<string>(() => {
    try {
      return localStorage.getItem(DEVICE_KEY) ?? ''
    } catch {
      return ''
    }
  })

  const levelsRef = useRef<AudioLevels>({ ...DEFAULT_AUDIO })
  const sensitivityRef = useRef(sensitivity)
  const smoothingRef = useRef(smoothing)
  const ctxRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const rafRef = useRef(0)
  const lastBeatRef = useRef(0)

  sensitivityRef.current = sensitivity
  smoothingRef.current = smoothing

  useEffect(() => {
    let lastMeter = 0
    const tick = () => {
      rafRef.current = requestAnimationFrame(tick)
      const analyser = analyserRef.current
      const ctx = ctxRef.current
      if (!analyser || !ctx) return

      const freq = new Uint8Array(analyser.frequencyBinCount)
      analyser.getByteFrequencyData(freq)
      const hzPerBin = ctx.sampleRate / 2 / freq.length
      const band = (lo: number, hi: number) => {
        const a = Math.max(0, Math.floor(lo / hzPerBin))
        const b = Math.min(freq.length - 1, Math.ceil(hi / hzPerBin))
        let sum = 0
        for (let i = a; i <= b; i++) sum += freq[i]
        return sum / Math.max(1, b - a + 1) / 255
      }

      const prev = levelsRef.current
      const alpha = 1 - smoothingRef.current // smoothing 0 = instant, 0.9 = slow
      const lerp = (p: number, t: number) => p + (t - p) * alpha
      const sens = sensitivityRef.current
      const bass = lerp(prev.bass, Math.min(1, band(...BANDS.bass) * sens))
      const mid = lerp(prev.mid, Math.min(1, band(...BANDS.mid) * sens))
      const treble = lerp(prev.treble, Math.min(1, band(...BANDS.treble) * sens))
      const level = lerp(prev.level, Math.min(1, (bass + mid + treble) / 3))

      // Beat: bass spike above threshold, min 250 ms between beats.
      const now = performance.now()
      let beat = prev.beat * 0.92
      if (bass > 0.55 && now - lastBeatRef.current > 250) {
        beat = 1
        lastBeatRef.current = now
      }
      levelsRef.current = { bass, mid, treble, level, beat }

      if (now - lastMeter > 100) {
        lastMeter = now
        setMeter(levelsRef.current)
      }
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
  }, [])

  const setSensitivity = useCallback((v: number) => {
    setSensitivityState(v)
    try {
      localStorage.setItem(SENS_KEY, String(v))
    } catch {
      /* ignore */
    }
  }, [])

  const setSmoothing = useCallback((v: number) => {
    setSmoothingState(v)
    try {
      localStorage.setItem(SMOOTH_KEY, String(v))
    } catch {
      /* ignore */
    }
  }, [])

  // List audio inputs (labels appear once mic permission is granted).
  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    try {
      const list = await navigator.mediaDevices.enumerateDevices()
      setDevices(list.filter((d) => d.kind === 'audioinput'))
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void refreshDevices()
    if (navigator.mediaDevices) {
      navigator.mediaDevices.addEventListener('devicechange', refreshDevices)
      return () =>
        navigator.mediaDevices.removeEventListener('devicechange', refreshDevices)
    }
    return undefined
  }, [refreshDevices])

  const stopMicRef = useRef<() => void>(() => undefined)

  const setAudioDevice = useCallback(
    (id: string) => {
      setDeviceIdState(id)
      try {
        localStorage.setItem(DEVICE_KEY, id)
      } catch {
        /* ignore */
      }
      // Changing the input takes effect immediately: restart the mic
      // on the new device if it was running.
      if (micStatus === 'on') {
        stopMicRef.current()
        // startMic reads deviceId from a ref (see below).
        deviceIdRef.current = id
        void startMicRef.current()
      }
    },
    [micStatus],
  )

  const deviceIdRef = useRef(deviceId)
  deviceIdRef.current = deviceId
  const startMicRef = useRef<() => Promise<void>>(async () => undefined)

  const startMic = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMicStatus('unavailable')
      setMicError('getUserMedia is not available in this window.')
      return
    }
    setMicStatus('starting')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          ...(deviceIdRef.current
            ? { deviceId: { exact: deviceIdRef.current } }
            : {}),
        },
      })
      const ctx = new AudioContext()
      const src = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 2048
      analyser.smoothingTimeConstant = 0.4
      src.connect(analyser)
      ctxRef.current = ctx
      analyserRef.current = analyser
      streamRef.current = stream
      setMicStatus('on')
      void refreshDevices() // device labels appear once permission is granted
    } catch (err) {
      const name = err instanceof DOMException ? err.name : 'error'
      setMicStatus(name === 'NotAllowedError' ? 'denied' : 'error')
      setMicError(
        name === 'NotAllowedError'
          ? 'Mic permission denied. Enable microphone access and try again.'
          : `Could not start mic: ${name}`,
      )
    }
  }, [])

  const stopMic = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    void ctxRef.current?.close()
    streamRef.current = null
    ctxRef.current = null
    analyserRef.current = null
    levelsRef.current = { ...DEFAULT_AUDIO }
    setMeter(DEFAULT_AUDIO)
    setMicStatus('off')
  }, [])

  // Keep the refs used by setAudioDevice pointing at the live fns.
  startMicRef.current = startMic
  stopMicRef.current = stopMic

  return {
    micStatus, micError, meter, levelsRef,
    sensitivity, setSensitivity, smoothing, setSmoothing,
    startMic, stopMic, devices, deviceId, setAudioDevice, refreshDevices,
  }
}
