// Output recording — BTVJ v0.3.
//
// Records the mix canvas (the control window's preview canvas — it
// renders the identical mix to the output window, same decks,
// crossfader and pedals) with MediaRecorder and saves a .webm.
//
// Honest limits, documented in the README too:
//   - WebM only (VP9/VP8), not MP4 — MediaRecorder in Chromium has
//     no MP4 encoder. Convert afterwards with ffmpeg if you need MP4.
//   - The whole take is held in memory until you stop, then saved in
//     one write — very long takes will use a lot of RAM.
//   - In the Electron app the file goes through a Save dialog (main
//     process); in a plain browser tab it downloads instead.

import { useCallback, useEffect, useRef, useState } from 'react'

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  for (const t of [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ]) {
    if (MediaRecorder.isTypeSupported(t)) return t
  }
  return ''
}

function timestampName(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `btvj-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.webm`
}

export function useRecorder(getCanvas: () => HTMLCanvasElement | null) {
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [status, setStatus] = useState('')
  const [supported] = useState(
    () => typeof MediaRecorder !== 'undefined' && pickMimeType() !== '',
  )
  const recRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const startRef = useRef(0)

  useEffect(() => {
    if (!recording) return
    const id = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - startRef.current) / 1000)),
      250,
    )
    return () => window.clearInterval(id)
  }, [recording])

  const start = useCallback(() => {
    const canvas = getCanvas()
    if (!canvas) {
      setStatus('No preview canvas to record yet.')
      return
    }
    const mimeType = pickMimeType()
    if (!mimeType) {
      setStatus('MediaRecorder is not available in this window.')
      return
    }
    let stream: MediaStream
    try {
      stream = canvas.captureStream(30)
    } catch (err) {
      setStatus(`Could not capture the canvas: ${err instanceof Error ? err.message : err}`)
      return
    }
    const chunks: Blob[] = []
    chunksRef.current = chunks
    const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 12_000_000 })
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data)
    }
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: 'video/webm' })
      const name = timestampName()
      void (async () => {
        try {
          const buf = await blob.arrayBuffer()
          if (window.btvj) {
            const res = await window.btvj.saveRecording(name, buf)
            setStatus(
              res.saved
                ? `Saved recording: ${res.path ?? name} (${(blob.size / 1_048_576).toFixed(1)} MB)`
                : 'Save cancelled.',
            )
          } else {
            // Plain browser: trigger a download.
            const url = URL.createObjectURL(blob)
            const a = document.createElement('a')
            a.href = url
            a.download = name
            a.click()
            setTimeout(() => URL.revokeObjectURL(url), 5000)
            setStatus(`Downloaded recording ${name} (${(blob.size / 1_048_576).toFixed(1)} MB).`)
          }
        } catch (err) {
          setStatus(
            `Could not save recording: ${err instanceof Error ? err.message : err}`,
          )
        }
      })()
      stream.getTracks().forEach((t) => t.stop())
    }
    rec.onerror = () => setStatus('Recording failed — the recorder reported an error.')
    try {
      rec.start(500)
    } catch (err) {
      setStatus(`Could not start recording: ${err instanceof Error ? err.message : err}`)
      return
    }
    recRef.current = rec
    startRef.current = Date.now()
    setElapsed(0)
    setRecording(true)
    setStatus('Recording…')
  }, [getCanvas])

  const stop = useCallback(() => {
    const rec = recRef.current
    if (!rec || rec.state === 'inactive') {
      setRecording(false)
      return
    }
    setRecording(false)
    setStatus('Finishing recording…')
    rec.stop()
  }, [])

  return { recording, elapsed, status, supported, start, stop }
}
