// Parameter animation — BTVJ v0.6 Phase 2 (report gaps 5 + 6).
//
// Resolume model, BTVJ-sized: animate any knob on a loop
// (Timeline), link several params to one macro dial (Dashboard),
// follow a clip's playhead (Clip Position), and route an FFT band
// to any knob (per-parameter FFT).
//
// Targets are strings, so a link can point at anything animatable:
//   "param:speed" | "param:hue" | "param:scale" | "param:brightness" | "param:strobe"
//   "crossfade"
//   "layer:0:opacity" … "layer:3:opacity"
//   "pedal:<pedalId>:<knob>" | "pedal:<pedalId>:wet"
//   "isf:<shaderId>:<inputName>"
//
// Animation is applied per frame in the App tick (see
// computeFrameOverrides): animated values override the base values
// for that frame only — the knobs themselves never move, so nothing
// is ever written over the operator's settings. MIDI-learnable
// macro dials live here too ("macro:0" … "macro:3").

import type { AudioLevels, ParamKey, Params } from './types'
import { PARAM_DEFS } from './types'
import { PEDAL_DEFS } from './pedals'
import type { DeckConfig } from './decks'
import type { InstalledShaderMeta } from '../preload/preload'

export type Waveform = 'sine' | 'triangle' | 'square' | 'saw' | 'random'
export type AnimMode = 'loop' | 'pingpong' | 'oneshot'
export type RateUnit = 'hz' | 'beats'
export type AudioBand = 'bass' | 'mid' | 'treble' | 'level'

export const WAVEFORMS: { id: Waveform; label: string }[] = [
  { id: 'sine', label: 'Sine' },
  { id: 'triangle', label: 'Triangle' },
  { id: 'square', label: 'Square' },
  { id: 'saw', label: 'Saw' },
  { id: 'random', label: 'Random (stepped)' },
]

export const AUDIO_BANDS: { id: AudioBand; label: string }[] = [
  { id: 'bass', label: 'Bass' },
  { id: 'mid', label: 'Mid' },
  { id: 'treble', label: 'Treble' },
  { id: 'level', label: 'Level' },
]

export type AnimLink = {
  id: string
  target: string
  waveform: Waveform
  rate: number
  rateUnit: RateUnit
  /** 0..1 centre of the swing. */
  offset: number
  /** 0..1 swing around the offset (0.5 = full range). */
  depth: number
  mode: AnimMode
  enabled: boolean
}

export type MacroLink = {
  target: string
  /** -1..1: how far one full dial turn moves the target. */
  amount: number
}

export type MacroDial = {
  id: string
  name: string
  /** 0..1, MIDI-learnable ("macro:0" … "macro:3"). */
  value: number
  links: MacroLink[]
}

export type FftRoute = {
  id: string
  band: AudioBand
  target: string
  /** -1..1: how hard the band pushes the target. */
  amount: number
  enabled: boolean
}

export type ClipPositionLink = {
  id: string
  /** Which layer's clip playhead (0..3). */
  layer: number
  target: string
  offset: number
  depth: number
  enabled: boolean
}

export type AnimationState = {
  links: AnimLink[]
  macros: MacroDial[]
  fft: FftRoute[]
  clipLinks: ClipPositionLink[]
}

export function newAnimId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`
}

export function defaultAnimation(): AnimationState {
  return {
    links: [],
    macros: [0, 1, 2, 3].map((i) => ({
      id: `macro-${i}`,
      name: `Macro ${i + 1}`,
      value: 0,
      links: [],
    })),
    fft: [],
    clipLinks: [],
  }
}

const ANIM_KEY = 'btvj.animation'

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v))
}

function validTarget(t: unknown): string | null {
  if (typeof t !== 'string' || !t) return null
  if (
    t.startsWith('param:') ||
    t === 'crossfade' ||
    t.startsWith('layer:') ||
    t.startsWith('pedal:') ||
    t.startsWith('isf:')
  ) {
    return t
  }
  return null
}

export function loadAnimation(): AnimationState {
  try {
    const raw = JSON.parse(localStorage.getItem(ANIM_KEY) ?? 'null') as unknown
    if (!raw || typeof raw !== 'object') return defaultAnimation()
    const r = raw as Partial<AnimationState>
    const base = defaultAnimation()
    const links = Array.isArray(r.links)
      ? r.links
          .filter((l): l is AnimLink => !!l && typeof l === 'object' && validTarget((l as AnimLink).target) !== null)
          .slice(0, 16)
          .map((l) => ({
            id: typeof l.id === 'string' ? l.id : newAnimId('anim'),
            target: l.target,
            waveform: WAVEFORMS.some((w) => w.id === l.waveform) ? l.waveform : ('sine' as Waveform),
            rate: typeof l.rate === 'number' && Number.isFinite(l.rate) ? Math.min(10, Math.max(0.01, l.rate)) : 1,
            rateUnit: l.rateUnit === 'beats' ? ('beats' as RateUnit) : ('hz' as RateUnit),
            offset: typeof l.offset === 'number' ? clamp01(l.offset) : 0.5,
            depth: typeof l.depth === 'number' ? clamp01(l.depth) : 0.5,
            mode: l.mode === 'pingpong' || l.mode === 'oneshot' ? l.mode : ('loop' as AnimMode),
            enabled: l.enabled !== false,
          }))
      : []
    const macros = Array.isArray(r.macros) && r.macros.length > 0
      ? r.macros.slice(0, 4).map((m, i) => ({
          id: typeof m.id === 'string' ? m.id : `macro-${i}`,
          name: typeof m.name === 'string' && m.name ? m.name.slice(0, 24) : `Macro ${i + 1}`,
          value: typeof m.value === 'number' ? clamp01(m.value) : 0,
          links: Array.isArray(m.links)
            ? m.links
                .filter((x): x is MacroLink => !!x && typeof x === 'object' && validTarget((x as MacroLink).target) !== null)
                .slice(0, 8)
                .map((x) => ({
                  target: x.target,
                  amount: typeof x.amount === 'number' ? Math.min(1, Math.max(-1, x.amount)) : 0.5,
                }))
            : [],
        }))
      : base.macros
    while (macros.length < 4) {
      macros.push({ id: `macro-${macros.length}`, name: `Macro ${macros.length + 1}`, value: 0, links: [] })
    }
    const fft = Array.isArray(r.fft)
      ? r.fft
          .filter((f): f is FftRoute => !!f && typeof f === 'object' && validTarget((f as FftRoute).target) !== null)
          .slice(0, 16)
          .map((f) => ({
            id: typeof f.id === 'string' ? f.id : newAnimId('fft'),
            band: AUDIO_BANDS.some((b) => b.id === f.band) ? f.band : ('bass' as AudioBand),
            target: f.target,
            amount: typeof f.amount === 'number' ? Math.min(1, Math.max(-1, f.amount)) : 0.5,
            enabled: f.enabled !== false,
          }))
      : []
    const clipLinks = Array.isArray(r.clipLinks)
      ? r.clipLinks
          .filter((c): c is ClipPositionLink => !!c && typeof c === 'object' && validTarget((c as ClipPositionLink).target) !== null)
          .slice(0, 8)
          .map((c) => ({
            id: typeof c.id === 'string' ? c.id : newAnimId('clip'),
            layer: typeof c.layer === 'number' && c.layer >= 0 && c.layer <= 3 ? Math.floor(c.layer) : 0,
            target: c.target,
            offset: typeof c.offset === 'number' ? clamp01(c.offset) : 0,
            depth: typeof c.depth === 'number' ? clamp01(c.depth) : 1,
            enabled: c.enabled !== false,
          }))
      : []
    return { links, macros, fft, clipLinks }
  } catch {
    return defaultAnimation()
  }
}

export function saveAnimation(s: AnimationState) {
  try {
    localStorage.setItem(ANIM_KEY, JSON.stringify(s))
  } catch {
    /* storage unavailable */
  }
}

/* ---------------- waveform evaluation ---------------- */

/** Waveform value 0..1 at phase p (0..1 within one cycle). */
export function evalWaveform(wave: Waveform, phase: number, cycle: number): number {
  const p = ((phase % 1) + 1) % 1
  switch (wave) {
    case 'sine':
      return (Math.sin(p * Math.PI * 2) + 1) / 2
    case 'triangle':
      return p < 0.5 ? p * 2 : 2 - p * 2
    case 'square':
      return p < 0.5 ? 1 : 0
    case 'saw':
      return p
    case 'random': {
      // Stepped random: one stable value per cycle.
      const x = Math.sin(cycle * 12.9898 + 78.233) * 43758.5453
      return x - Math.floor(x)
    }
  }
}

/** Phase 0..1 (and whole-cycle count) for a link at time `t`.
 *  Beats use the tap BPM clock; with no BPM, 120 BPM is assumed. */
export function linkPhase(
  link: Pick<AnimLink, 'rate' | 'rateUnit' | 'mode'>,
  time: number,
  secondsPerBeat: number | null,
): { phase: number; cycle: number } {
  const cycles =
    link.rateUnit === 'beats'
      ? time / (secondsPerBeat ?? 0.5) * link.rate
      : time * link.rate
  if (link.mode === 'oneshot') {
    return { phase: Math.min(1, cycles), cycle: 0 }
  }
  if (link.mode === 'pingpong') {
    const m = cycles % 2
    return { phase: m > 1 ? 2 - m : m, cycle: Math.floor(cycles / 2) }
  }
  return { phase: cycles % 1, cycle: Math.floor(cycles) }
}

/* ---------------- target ranges ---------------- */

export type TargetRange = { min: number; max: number; label: string }

/** Resolve a target to its numeric range + a human label, from the
 *  live decks + installed shader inputs. Unknown targets (a pedal
 *  that was deleted, a shader that was uninstalled) return null
 *  and are skipped for the frame. */
export function resolveTarget(
  target: string,
  decks: DeckConfig[],
  installed: InstalledShaderMeta[],
): TargetRange | null {
  if (target.startsWith('param:')) {
    const key = target.slice('param:'.length) as ParamKey
    const def = PARAM_DEFS.find((d) => d.key === key)
    return def ? { min: def.min, max: def.max, label: def.label } : null
  }
  if (target === 'crossfade') return { min: 0, max: 1, label: 'Crossfader' }
  if (target.startsWith('layer:')) {
    const [, idx] = target.split(':')
    const i = Number(idx)
    if (!Number.isFinite(i) || i < 0 || i > 3) return null
    return { min: 0, max: 1, label: `Layer ${'ABCD'[i]} level` }
  }
  if (target.startsWith('pedal:')) {
    const [, id, key] = target.split(':')
    if (!id || !key) return null
    for (const d of decks) {
      const pedal = d.pedals.find((p) => p.id === id)
      if (!pedal) continue
      const def = PEDAL_DEFS.find((x) => x.type === pedal.type)
      if (key === 'wet') return { min: 0, max: 1, label: `${def?.label ?? pedal.type} wet/dry` }
      const knob = def?.knobs.find((k) => k.key === key)
      if (!knob) return null
      return { min: knob.min, max: knob.max, label: `${def?.label ?? pedal.type} ${knob.label}` }
    }
    return null
  }
  if (target.startsWith('isf:')) {
    const [, sid, name] = target.split(':')
    if (!sid || !name) return null
    const meta = installed.find((m) => m.id === sid)
    const input = meta?.inputs.find((i) => i.name === name)
    if (!input || (input.type !== 'float' && input.type !== 'long')) return null
    return { min: input.min ?? 0, max: input.max ?? 1, label: `${meta?.name ?? sid} ${name}` }
  }
  return null
}

/** Every animatable target, grouped for a <select>. */
export function listTargets(
  decks: DeckConfig[],
  installed: InstalledShaderMeta[],
): { group: string; id: string; label: string }[] {
  const out: { group: string; id: string; label: string }[] = []
  for (const d of PARAM_DEFS) out.push({ group: 'Global', id: `param:${d.key}`, label: d.label })
  out.push({ group: 'Global', id: 'crossfade', label: 'Crossfader' })
  decks.forEach((deck, i) => {
    out.push({ group: `Layer ${'ABCD'[i]}`, id: `layer:${i}:opacity`, label: `Layer ${'ABCD'[i]} level` })
    for (const pedal of deck.pedals) {
      const def = PEDAL_DEFS.find((x) => x.type === pedal.type)
      out.push({ group: `Layer ${'ABCD'[i]} pedals`, id: `pedal:${pedal.id}:wet`, label: `${def?.label ?? pedal.type} — wet/dry` })
      for (const knob of def?.knobs ?? []) {
        out.push({ group: `Layer ${'ABCD'[i]} pedals`, id: `pedal:${pedal.id}:${knob.key}`, label: `${def?.label ?? pedal.type} — ${knob.label}` })
      }
    }
  })
  for (const meta of installed) {
    for (const input of meta.inputs) {
      if (input.type !== 'float' && input.type !== 'long') continue
      out.push({ group: `Shader ${meta.name}`, id: `isf:${meta.id}:${input.name}`, label: `${meta.name} — ${input.name}` })
    }
  }
  return out
}

/* ---------------- per-frame overrides ---------------- */

export type FrameOverrides = {
  params: Partial<Params>
  crossfade: number | null
  /** Absolute layer opacities, when any layer target is animated. */
  layerOpacity: [number, number, number, number] | null
  /** pedalId -> knob -> absolute value. */
  pedalParams: Record<string, Record<string, number>>
  /** shaderId -> input -> absolute value. */
  isfValues: Record<string, Record<string, number>>
}

export type AnimContext = {
  time: number
  secondsPerBeat: number | null
  audio: AudioLevels
  /** Clip playhead 0..1 per layer (0 when no clip). */
  clipProgress: [number, number, number, number]
  /** Current normalised (0..1) value of a target — the base that
   *  macro/FFT additions push against. */
  baseNorm: (target: string) => number
}

/** Work out this frame's animated values. Pure: no React state,
 *  no side effects — the caller applies the result to the frame's
 *  params / deck inputs / relayed state. */
export function computeFrameOverrides(
  state: AnimationState,
  decks: DeckConfig[],
  installed: InstalledShaderMeta[],
  ctx: AnimContext,
): FrameOverrides {
  const out: FrameOverrides = {
    params: {},
    crossfade: null,
    layerOpacity: null,
    pedalParams: {},
    isfValues: {},
  }
  // Per target: an absolute "set" (animation / clip position) plus
  // additive pushes (macros / FFT).
  const set = new Map<string, number>()
  const add = new Map<string, number>()
  const push = (target: string, amount: number) => {
    add.set(target, (add.get(target) ?? 0) + amount)
  }

  for (const link of state.links) {
    if (!link.enabled) continue
    const { phase, cycle } = linkPhase(link, ctx.time, ctx.secondsPerBeat)
    const wave = evalWaveform(link.waveform, phase, cycle)
    // wave 0..1 -> swing around offset: offset ± depth.
    set.set(link.target, clamp01(link.offset + link.depth * (wave * 2 - 1)))
  }
  for (const macro of state.macros) {
    if (macro.value === 0) continue
    for (const l of macro.links) push(l.target, l.amount * macro.value)
  }
  for (const route of state.fft) {
    if (!route.enabled || route.amount === 0) continue
    push(route.target, ctx.audio[route.band] * route.amount)
  }
  for (const link of state.clipLinks) {
    if (!link.enabled) continue
    const progress = ctx.clipProgress[link.layer] ?? 0
    set.set(link.target, clamp01(link.offset + link.depth * progress))
  }

  if (set.size === 0 && add.size === 0) return out
  // Layer opacities start at the decks' own levels — an animation
  // on one layer must never black out the others.
  const layerOp: [number, number, number, number] = [
    decks[0]?.opacity ?? 1,
    decks[1]?.opacity ?? 1,
    decks[2]?.opacity ?? 1,
    decks[3]?.opacity ?? 1,
  ]
  let layerTouched = false
  for (const target of new Set([...set.keys(), ...add.keys()])) {
    const range = resolveTarget(target, decks, installed)
    if (!range) continue
    const norm = clamp01((set.has(target) ? set.get(target)! : ctx.baseNorm(target)) + (add.get(target) ?? 0))
    const value = range.min + norm * (range.max - range.min)
    if (target.startsWith('param:')) {
      ;(out.params as Record<string, number>)[target.slice('param:'.length)] = value
    } else if (target === 'crossfade') {
      out.crossfade = value
    } else if (target.startsWith('layer:')) {
      const i = Number(target.split(':')[1])
      if (Number.isFinite(i) && i >= 0 && i <= 3) {
        layerOp[i] = value
        layerTouched = true
      }
    } else if (target.startsWith('pedal:')) {
      const [, id, key] = target.split(':')
      if (!id || !key) continue
      ;(out.pedalParams[id] ??= {})[key] = value
    } else if (target.startsWith('isf:')) {
      const [, sid, name] = target.split(':')
      if (!sid || !name) continue
      ;(out.isfValues[sid] ??= {})[name] = value
    }
  }
  if (layerTouched) out.layerOpacity = layerOp
  return out
}
