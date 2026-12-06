// Alley-style converter — BTVJ v0.6 Phase 2 (report gap 15).
//
// Re-encode a clip to .webm (VP9/VP8, whatever this Chromium
// supports) by playing it through a hidden <video> element, drawing
// each frame to a canvas, and recording the canvas stream with
// MediaRecorder. It runs in real time — a 3-minute clip takes
// 3 minutes — and it is video-only: BTVJ plays clips muted, so
// there is no audio track to carry over. The result is saved
// through the app's Save dialog (Electron) or downloaded (browser).
//
// Honest limits: no faster-than-realtime encode (there is no
// ffmpeg bundled), no audio, and the output is WebM only —
// MediaRecorder in Chromium has no MP4 encoder.

export type ConvertProgress = {
  /** 0..1 through the source clip. */
  progress: number
  elapsedSec: number
}

export type ConvertResult = { ok: true; blob: Blob } | { ok: false; reason: string }

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  for (const t of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
    if (MediaRecorder.isTypeSupported(t)) return t
  }
  return ''
}

export function converterSupported(): boolean {
  return (
    typeof MediaRecorder !== 'undefined' &&
    pickMimeType() !== '' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof (document.createElement('canvas') as HTMLCanvasElement).captureStream === 'function'
  )
}

/**
 * Convert a clip URL (file:// path via filePathToUrl, or a blob:
 * URL) to a .webm Blob. Calls onProgress as it goes; abort via the
 * AbortSignal. The video plays muted at 1x, so progress tracks
 * wall-clock time.
 */
export async function convertClipToWebm(
  srcUrl: string,
  onProgress: (p: ConvertProgress) => void,
  signal: AbortSignal,
): Promise<ConvertResult> {
  const mime = pickMimeType()
  if (!mime) return { ok: false, reason: 'MediaRecorder / WebM is not available in this window.' }
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.crossOrigin = 'anonymous'
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return { ok: false, reason: 'Could not get a 2D canvas context.' }

  try {
    await new Promise<void>((resolve, reject) => {
      const onErr = () => reject(new Error('Could not load the source clip.'))
      video.addEventListener('error', onErr, { once: true })
      video.addEventListener('loadedmetadata', () => resolve(), { once: true })
      video.src = srcUrl
      video.load()
      signal.addEventListener('abort', () => reject(new Error('Cancelled.')), { once: true })
    })
    if (signal.aborted) return { ok: false, reason: 'Cancelled.' }
    const w = video.videoWidth || 1280
    const h = video.videoHeight || 720
    canvas.width = w
    canvas.height = h
    const duration = video.duration
    if (!Number.isFinite(duration) || duration <= 0) {
      return { ok: false, reason: 'The source clip has no usable duration.' }
    }
    const stream = canvas.captureStream(30)
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 })
    const chunks: Blob[] = []
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data)
    }
    const done = new Promise<Blob>((resolve, reject) => {
      rec.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }))
      rec.onerror = () => reject(new Error('Recording failed.'))
      signal.addEventListener('abort', () => {
        try {
          rec.stop()
        } catch {
          /* already stopped */
        }
        reject(new Error('Cancelled.'))
      }, { once: true })
    })
    const start = performance.now()
    const draw = () => {
      if (video.ended || video.paused) return
      ctx.drawImage(video, 0, 0, w, h)
      onProgress({
        progress: Math.min(1, video.currentTime / duration),
        elapsedSec: (performance.now() - start) / 1000,
      })
      requestAnimationFrame(draw)
    }
    rec.start(500)
    await video.play()
    draw()
    await new Promise<void>((resolve) => {
      video.addEventListener('ended', () => resolve(), { once: true })
      signal.addEventListener('abort', () => resolve(), { once: true })
    })
    try {
      rec.stop()
    } catch {
      /* already stopped */
    }
    if (signal.aborted) return { ok: false, reason: 'Cancelled.' }
    const blob = await done
    return { ok: true, blob }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  } finally {
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
}
