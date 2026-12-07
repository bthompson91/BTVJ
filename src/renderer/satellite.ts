// Satellite Screens — BTVJ v0.8.
//
// The canvas is sliced into a fixed grid of tiles; each old
// phone / tablet / laptop on the same local network opens a
// satellite page in its browser and shows just its tile,
// fullscreen, so a pile of screens becomes one big display.
//
// Tiles are a plain grid over the current custom canvas (same
// rect idea as mapping surfaces' inputRect, but the grid is
// fixed — no per-tile placement, no camera calibration). Tile
// numbers are 1-based, row-major: tile 1 is top-left.
//
// The live mix is cropped per tile in the renderer (App.tsx
// tick) and sent to main as JPEGs over IPC; main serves them
// as MJPEG streams. Satellites are a downsampled copy — they
// lag the main output by a few hundred ms over Wi-Fi and are
// never frame-perfect. LAN-only, no cloud, no new service.

export type SatelliteSettings = {
  /** Grid columns, 1..4. */
  cols: number
  /** Grid rows, 1..4. */
  rows: number
  /** HTTP port the built-in server listens on. */
  port: number
  /** Frames per second sent to each tile: 10, 15 or 30. */
  fps: 10 | 15 | 30
  /** JPEG quality, 0.3..0.95. */
  quality: number
}

export const DEFAULT_SATELLITE: SatelliteSettings = {
  cols: 2,
  rows: 2,
  port: 8931,
  fps: 15,
  quality: 0.7,
}

export const SATELLITE_KEY = 'btvj.satellite'

/** Max tile width sent over the wire, in pixels. Tiles are
 *  downscaled to at most this wide (aspect preserved). */
export const SATELLITE_MAX_TILE_WIDTH = 640

/** Max tiles encoded in one tick — with more tiles than this,
 *  the encoder round-robins so every tile still refreshes, just
 *  less often. Streaming never stalls the main output. */
export const SATELLITE_MAX_ENCODES_PER_TICK = 8

const clampInt = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, Math.floor(v)))

export function validSatellite(raw: unknown): SatelliteSettings {
  const s = (raw ?? {}) as Partial<SatelliteSettings>
  const num = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return {
    cols: clampInt(num(s.cols, 2), 1, 4),
    rows: clampInt(num(s.rows, 2), 1, 4),
    port: clampInt(num(s.port, 8931), 1024, 65535),
    fps: s.fps === 10 || s.fps === 30 ? s.fps : 15,
    quality: Math.min(0.95, Math.max(0.3, num(s.quality, 0.7))),
  }
}

export function loadSatellite(): SatelliteSettings {
  try {
    return validSatellite(JSON.parse(localStorage.getItem(SATELLITE_KEY) ?? 'null'))
  } catch {
    return { ...DEFAULT_SATELLITE }
  }
}

export function saveSatellite(s: SatelliteSettings) {
  try {
    localStorage.setItem(SATELLITE_KEY, JSON.stringify(s))
  } catch {
    /* storage unavailable */
  }
}

export function tileCount(s: SatelliteSettings): number {
  return s.cols * s.rows
}

/**
 * Source rect of tile N (1-based, row-major) inside a canvas of
 * (canvasW, canvasH), in canvas pixels. Same rect idea as a
 * mapping surface's inputRect, but over the fixed grid.
 */
export function tileRect(
  tile: number,
  s: SatelliteSettings,
  canvasW: number,
  canvasH: number,
): { x: number; y: number; w: number; h: number } {
  const n = Math.min(tileCount(s), Math.max(1, Math.floor(tile)))
  const col = (n - 1) % s.cols
  const row = Math.floor((n - 1) / s.cols)
  return {
    x: (col * canvasW) / s.cols,
    y: (row * canvasH) / s.rows,
    w: canvasW / s.cols,
    h: canvasH / s.rows,
  }
}

/** Downscaled size for a tile rect, capped at SATELLITE_MAX_TILE_WIDTH. */
export function tileSendSize(rect: { w: number; h: number }): { w: number; h: number } {
  const scale = Math.min(1, SATELLITE_MAX_TILE_WIDTH / Math.max(1, rect.w))
  return {
    w: Math.max(2, Math.round(rect.w * scale)),
    h: Math.max(2, Math.round(rect.h * scale)),
  }
}

/** Join URL for the satellite server, e.g. http://192.168.1.5:8931/ */
export function satelliteJoinUrl(lanIp: string, port: number): string {
  return `http://${lanIp}:${port}/`
}

/** URL of one tile's satellite page. */
export function satelliteTileUrl(lanIp: string, port: number, tile: number): string {
  return `http://${lanIp}:${port}/satellite?tile=${tile}`
}
