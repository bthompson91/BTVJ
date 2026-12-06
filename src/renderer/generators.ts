// Built-in generative sources — BTVJ v0.6 Phase 1 (report gap 7).
//
// File-free visuals, selectable per layer as source kind
// 'generator' — a built-in source bank (Lines, Line Landscape,
// Blobs, Spiral, Checkerboard, Gradient, Grid, Rings, Sine Wave,
// Static, Solid Colour). One GEN_FRAG shader with a mode uniform;
// params are speed / density / hue per generator, shown as sliders.
// Sound-reactive where sensible: bass pumps scale, beat flashes,
// treble shifts hue — the same FFT the kaleidoscope already gets.

export type GeneratorId =
  | 'lines'
  | 'linelandscape'
  | 'blobs'
  | 'spiral'
  | 'checkerboard'
  | 'gradient'
  | 'grid'
  | 'rings'
  | 'sinewave'
  | 'static'
  | 'solid'

export type GeneratorParams = {
  /** Animation speed multiplier, 0..3. */
  speed: number
  /** Density / count / line count, 0.25..4 (per-generator meaning). */
  density: number
  /** Hue offset, 0..1. */
  hue: number
}

export const DEFAULT_GEN_PARAMS: GeneratorParams = { speed: 1, density: 1, hue: 0.5 }

export const GENERATOR_DEFS: {
  id: GeneratorId
  label: string
  description: string
  /** GLSL mode number in GEN_FRAG. */
  mode: number
}[] = [
  { id: 'lines', label: 'Lines', description: 'Moving scanlines — the LED-wall classic.', mode: 0 },
  { id: 'linelandscape', label: 'Line Landscape', description: 'Animated noise lines, a wavy landscape.', mode: 1 },
  { id: 'blobs', label: 'Blobs', description: 'Four blobs merging and splitting.', mode: 2 },
  { id: 'spiral', label: 'Spiral', description: 'A rotating spiral that breathes on the bass.', mode: 3 },
  { id: 'checkerboard', label: 'Checkerboard', description: 'Hard checkerboard, scrolling on the beat.', mode: 4 },
  { id: 'gradient', label: 'Gradient', description: 'A slow two-colour wash.', mode: 5 },
  { id: 'grid', label: 'Grid', description: 'A glowing grid — calibration-friendly.', mode: 6 },
  { id: 'rings', label: 'Rings', description: 'Concentric rings pulsing out from the centre.', mode: 7 },
  { id: 'sinewave', label: 'Sine Wave', description: 'Stacked sine ribbons.', mode: 8 },
  { id: 'static', label: 'Static', description: 'TV static — pure VHS noise.', mode: 9 },
  { id: 'solid', label: 'Solid Colour', description: 'One flat colour (hue slider picks it).', mode: 10 },
]

export function generatorMode(id: GeneratorId): number {
  return GENERATOR_DEFS.find((g) => g.id === id)?.mode ?? 0
}

export function validGenParams(raw: unknown): GeneratorParams {
  const p = (raw ?? {}) as Partial<GeneratorParams>
  const clamp = (v: unknown, lo: number, hi: number, d: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d
  return {
    speed: clamp(p.speed, 0, 3, 1),
    density: clamp(p.density, 0.25, 4, 1),
    hue: clamp(p.hue, 0, 1, 0.5),
  }
}

export function validGeneratorId(raw: unknown): GeneratorId {
  // v0.6.1 rename: old saved ids map to the new generic names.
  if (raw === 'linescape') return 'linelandscape'
  if (raw === 'metaballs') return 'blobs'
  return GENERATOR_DEFS.some((g) => g.id === raw) ? (raw as GeneratorId) : 'lines'
}
