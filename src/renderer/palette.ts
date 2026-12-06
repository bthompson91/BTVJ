// Colour palette animation + eyedropper — BTVJ v0.6 Phase 2
// (report gap 10). A little tape-box of 4–6 colours that cycles on
// the beat and drives the hue knob; click the preview to pick a
// colour off the picture and drop it into the palette.

export type PaletteState = {
  /** 4–6 hex colours. */
  colours: string[]
  /** Currently active slot. */
  current: number
  /** Step to the next colour on each beat. */
  cycleOnBeat: boolean
  /** Drive the global hue from the current colour. */
  drivesHue: boolean
}

export const DEFAULT_PALETTE_COLOURS = [
  '#ff2e63',
  '#f2c531',
  '#2affc4',
  '#2a7fc0',
  '#8b3fd9',
  '#ff6b1a',
]

export function defaultPalette(): PaletteState {
  return {
    colours: [...DEFAULT_PALETTE_COLOURS],
    current: 0,
    // Off by default (integrator fix, v0.6): the palette must not
    // hijack the hue on a fresh launch — the operator turns it on.
    cycleOnBeat: false,
    drivesHue: false,
  }
}

const PALETTE_KEY = 'btvj.palette'

function validHex(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = /^#([0-9a-fA-F]{6})$/.exec(v.trim())
  return m ? `#${m[1].toLowerCase()}` : null
}

export function loadPalette(): PaletteState {
  try {
    const raw = JSON.parse(localStorage.getItem(PALETTE_KEY) ?? 'null') as unknown
    if (!raw || typeof raw !== 'object') return defaultPalette()
    const r = raw as Partial<PaletteState>
    const colours = Array.isArray(r.colours)
      ? r.colours.map(validHex).filter((c): c is string => !!c).slice(0, 6)
      : []
    return {
      colours: colours.length >= 2 ? colours : [...DEFAULT_PALETTE_COLOURS],
      current:
        typeof r.current === 'number'
          ? Math.min(Math.max(0, Math.floor(r.current)), Math.max(0, colours.length - 1))
          : 0,
      cycleOnBeat: r.cycleOnBeat === true,
      drivesHue: r.drivesHue === true,
    }
  } catch {
    return defaultPalette()
  }
}

export function savePalette(p: PaletteState) {
  try {
    localStorage.setItem(PALETTE_KEY, JSON.stringify(p))
  } catch {
    /* storage unavailable */
  }
}

/** Hex colour -> hue 0..1 (HSL hue). */
export function hexToHue(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max === min) return 0
  const d = max - min
  let h: number
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
  else if (max === g) h = ((b - r) / d + 2) / 6
  else h = ((r - g) / d + 4) / 6
  return h
}

/** 0..255 RGB triple -> hex. */
export function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) =>
    Math.round(Math.min(255, Math.max(0, v)))
      .toString(16)
      .padStart(2, '0')
  return `#${h(r)}${h(g)}${h(b)}`
}
