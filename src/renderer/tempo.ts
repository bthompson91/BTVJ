// Tap BPM — BTVJ v0.3.
//
// Tap the button on the beat; the BPM is the median of the last few
// tap intervals. The tap clock then drives a beat pulse that feeds
// the shader's u_beat (ring / brightness / strobe timing) in place
// of the audio beat detection. "Back to audio" returns to mic beat
// detection. No Ableton Link — that was not approved for v0.3.

import { useCallback, useRef, useState } from 'react'

export type BeatSource = 'audio' | 'tap'

const TEMPO_KEY = 'btvj.tempo'

function loadTempo(): { bpm: number | null; source: BeatSource } {
  try {
    const raw = JSON.parse(localStorage.getItem(TEMPO_KEY) ?? 'null') as unknown
    if (raw && typeof raw === 'object') {
      const r = raw as { bpm?: unknown; source?: unknown }
      return {
        bpm: typeof r.bpm === 'number' && r.bpm >= 20 && r.bpm <= 300 ? r.bpm : null,
        source: r.source === 'tap' ? 'tap' : 'audio',
      }
    }
  } catch {
    /* ignore */
  }
  return { bpm: null, source: 'audio' }
}

function saveTempo(bpm: number | null, source: BeatSource) {
  try {
    localStorage.setItem(TEMPO_KEY, JSON.stringify({ bpm, source }))
  } catch {
    /* ignore */
  }
}

export function useTapTempo() {
  const [initial] = useState(loadTempo)
  const [bpm, setBpm] = useState<number | null>(initial.bpm)
  const [source, setSource] = useState<BeatSource>(initial.source)
  const tapsRef = useRef<number[]>([])
  const lastTapRef = useRef<number>(0)
  const bpmRef = useRef<number | null>(initial.bpm)
  bpmRef.current = bpm

  const setSourceAndSave = useCallback((s: BeatSource) => {
    setSource(s)
    saveTempo(bpmRef.current, s)
  }, [])

  const tap = useCallback(() => {
    const now = performance.now()
    const taps = tapsRef.current
    if (taps.length > 0 && now - taps[taps.length - 1] > 3000) {
      // Long gap — start a fresh count.
      taps.length = 0
    }
    taps.push(now)
    if (taps.length > 8) taps.shift()
    lastTapRef.current = now
    if (taps.length >= 2) {
      const intervals: number[] = []
      for (let i = 1; i < taps.length; i++) intervals.push(taps[i] - taps[i - 1])
      intervals.sort((a, b) => a - b)
      const median = intervals[Math.floor(intervals.length / 2)]
      const next = Math.round(60000 / median)
      if (next >= 20 && next <= 300) {
        setBpm(next)
        bpmRef.current = next
        saveTempo(next, 'tap')
      }
    }
    setSource('tap')
  }, [])

  const backToAudio = useCallback(() => {
    tapsRef.current = []
    setSource('audio')
    saveTempo(bpmRef.current, 'audio')
  }, [])

  /** Beat pulse from the tap grid, 0..1. 1 on the beat, decaying fast. */
  const tapBeat = useCallback((nowMs: number): number => {
    const b = bpmRef.current
    if (!b || source !== 'tap') return 0
    const last = lastTapRef.current
    if (!last) return 0
    const interval = 60000 / b
    const elapsed = nowMs - last
    if (elapsed > interval * 4) return 0 // stale — taps stopped
    const phase = (elapsed % interval) / interval
    return Math.max(0, 1 - phase * 4)
  }, [source])

  /** Seconds per bar at the current BPM (for autopilot). Null if no BPM. */
  const secondsPerBar = bpm ? (60 / bpm) * 4 : null

  return {
    bpm, source, tap, backToAudio,
    setSource: setSourceAndSave,
    tapBeat, secondsPerBar,
  }
}
