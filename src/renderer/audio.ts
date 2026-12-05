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
export function useAudioAnalyser() {
  const [micStatus, setMicStatus] = useState<MicStatus>('off')
  const [micError, setMicError] = useState('')
  const [sensitivity, setSensitivity] = useState(1)
  const [smoothing, setSmoothing] = useState(0.5)
  const [meter, setMeter] = useState<AudioLevels>(DEFAULT_AUDIO)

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

  const startMic = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMicStatus('unavailable')
      setMicError('getUserMedia is not available in this window.')
      return
    }
    setMicStatus('starting')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false },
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

  return {
    micStatus, micError, meter, levelsRef,
    sensitivity, setSensitivity, smoothing, setSmoothing,
    startMic, stopMic,
  }
}
