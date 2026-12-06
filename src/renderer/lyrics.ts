// Lyric player — BTVJ v0.6 Phase 2 (report gap 11, Arkaos
// MediaMaster Lyric Player). A teleprompter tape: load a .txt or
// .srt file, step lines with Next / Previous / Reset, and re-read
// the file when it is edited. The current line is shown as the
// text overlay (the teleprompter tape), so it reaches the output
// exactly like any other overlay text.

export type LyricState = {
  lines: string[]
  index: number
  fileName: string | null
  /** Electron file path, when loaded through the app (enables
   *  re-read / live reload). Null for browser file-input loads. */
  filePath: string | null
  /** Auto-advance every N seconds (0 = off). */
  autoAdvanceSec: number
  enabled: boolean
  /** Re-read the file every 2s while on (Electron path only). */
  liveReload: boolean
}

export function defaultLyrics(): LyricState {
  return {
    lines: [],
    index: 0,
    fileName: null,
    filePath: null,
    autoAdvanceSec: 0,
    enabled: false,
    liveReload: false,
  }
}

const LYRICS_KEY = 'btvj.lyrics'

export function loadLyrics(): LyricState {
  try {
    const raw = JSON.parse(localStorage.getItem(LYRICS_KEY) ?? 'null') as unknown
    if (!raw || typeof raw !== 'object') return defaultLyrics()
    const r = raw as Partial<LyricState>
    const lines = Array.isArray(r.lines)
      ? r.lines.filter((l): l is string => typeof l === 'string').slice(0, 2000)
      : []
    return {
      lines,
      index:
        typeof r.index === 'number'
          ? Math.min(Math.max(0, Math.floor(r.index)), Math.max(0, lines.length - 1))
          : 0,
      fileName: typeof r.fileName === 'string' ? r.fileName : null,
      filePath: typeof r.filePath === 'string' ? r.filePath : null,
      autoAdvanceSec:
        typeof r.autoAdvanceSec === 'number'
          ? Math.min(600, Math.max(0, r.autoAdvanceSec))
          : 0,
      enabled: r.enabled === true && lines.length > 0,
      liveReload: false, // never restore live reload across launches
    }
  } catch {
    return defaultLyrics()
  }
}

export function saveLyrics(l: LyricState) {
  try {
    // Lines can be long; cap what we persist so one lyric file
    // can't blow out localStorage (5 MB-ish quota).
    const lines = l.lines.join('\n')
    const capped = lines.length > 200_000 ? lines.slice(0, 200_000).split('\n') : l.lines
    localStorage.setItem(
      LYRICS_KEY,
      JSON.stringify({ ...l, lines: capped, liveReload: false }),
    )
  } catch {
    /* storage unavailable */
  }
}

/**
 * Parse a .txt (one line per line) or .srt file (number, timestamp,
 * text blocks) into plain lyric lines. SRT timestamps and cue
 * numbers are dropped; multi-line cues are joined with a space.
 */
export function parseLyrics(text: string, fileName: string): string[] {
  const raw = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  if (/\.srt$/i.test(fileName)) {
    const blocks = raw.split(/\n\s*\n/)
    const lines: string[] = []
    for (const block of blocks) {
      const parts = block.split('\n').filter((l) => l.trim() !== '')
      // Drop the cue number and the timestamp line.
      const textLines = parts.filter(
        (l) => !/^\d+$/.test(l.trim()) && !/-->/.test(l),
      )
      const joined = textLines.map((l) => l.trim()).join(' ')
      if (joined) lines.push(joined)
    }
    return lines
  }
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
}
