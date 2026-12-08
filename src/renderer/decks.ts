// A/B mixing decks + scenes / cue list — BTVJ v0.3.
//
// A deck is one side of the mix. Each deck has its own source
// (a shader, a video clip, or a live camera) and its own pedal
// chain; the global params (speed/hue/scale/...) are shared, as in
// v0.2. The output is the crossfaded mix of the two decks.
//
// A scene is a saved "look": both decks (source + shader + pedals +
// clip), the global params, the crossfader position, the ISF input
// values for the shaders in the decks, and the text overlay. Scenes
// live in localStorage (btvj.scenes) — they are a performance tool,
// not files in the repo.

import { newPedal, validPedalParams, type PedalInstance, type PedalType } from './pedals'
import type { IsfInput, IsfValue } from './isf'
import type { Params } from './types'
import { validateMapping, type MappingState } from './mapping'
import {
  DEFAULT_GEN_PARAMS,
  validGenParams,
  validGeneratorId,
  type GeneratorId,
  type GeneratorParams,
} from './generators'
import {
  DEFAULT_TRANSITION_PARAMS,
  validTransitionId,
  validTransitionParams,
  type TransitionId,
  type TransitionParams,
} from './transitions'
import {
  DEFAULT_CAMERA,
  validCamera,
  type CameraState,
} from './gamepad'

export type DeckSourceKind = 'shader' | 'clip' | 'camera' | 'generator'

/** Per-layer blend mode (composite pass, standard set). */
export type BlendMode =
  | 'add'
  | 'multiply'
  | 'screen'
  | 'lighten'
  | 'darken'
  | 'difference'
  | 'lumakey'
  | 'alpha'
  | '50add'

export const BLEND_MODES: { id: BlendMode; label: string }[] = [
  { id: 'add', label: 'Add (default)' },
  { id: 'multiply', label: 'Multiply' },
  { id: 'screen', label: 'Screen' },
  { id: 'lighten', label: 'Lighten' },
  { id: 'darken', label: 'Darken' },
  { id: 'difference', label: 'Difference' },
  { id: 'lumakey', label: 'Luma Key' },
  { id: 'alpha', label: 'Alpha' },
  { id: '50add', label: '50Add' },
]

/** v0.6: 4 layers (A, B, C, D). A/B keep the crossfader; C/D are
 *  overlay layers with per-layer opacity + blend mode. */
export const LAYER_LABELS = ['A', 'B', 'C', 'D'] as const
export type LayerIndex = 0 | 1 | 2 | 3

export type DeckConfig = {
  kind: DeckSourceKind
  /** 'builtin' or an installed shader's file-stem id. Only used when kind is 'shader'. */
  shaderId: string
  /** Generator id + params. Only used when kind is 'generator'. */
  generatorId: GeneratorId
  genParams: GeneratorParams
  pedals: PedalInstance[]
  /** Deck level into the mix, 0..1. */
  opacity: number
  /** Local video file path (Electron) or blob: URL (browser preview). */
  clipPath?: string
  clipName?: string
  /** Clip play/pause. */
  playing: boolean
  /** v0.6 layer compositing. */
  blend: BlendMode
  /** Solo: when any layer is soloed, only soloed layers are heard/seen. */
  solo: boolean
  /** Bypass: layer is skipped in the composite (pedals still run). */
  bypassed: boolean
  /** Per-layer render-res reduction (0.5 / 0.75 / 1.0) — the
   *  Render small, composite big: render at a reduced res, composite up. */
  renderScale: 0.5 | 0.75 | 1
  /** Transition fired when this layer's source changes / a scene fires. */
  transition: TransitionId
  transitionParams: TransitionParams
  /** v0.7 — FPS camera for this layer's visual: strafe pan (x),
   *  pitch pan (y), dolly zoom, yaw rotation. Applied in the deck
   *  render pass, before the pedals, so the moved image is what
   *  the pedals and the composite see. */
  camera: CameraState
  /** v0.6 Phase 2 — clip transport. Cue points
   *  are named marks at a time in the clip; in/out trim the loop;
   *  playMode picks the loop behaviour; beatLoop re-loops a
   *  1/2/4-beat slice live (0 = off). Only meaningful for kind
   *  'clip'; harmless for other kinds. */
  cuePoints: CuePoint[]
  inPoint: number | null
  outPoint: number | null
  playMode: PlayMode
  beatLoop: 0 | 1 | 2 | 4
}

/** One named cue mark on the tape counter (seconds into the clip). */
export type CuePoint = {
  id: string
  name: string
  time: number
}

/** Clip play modes: loop / bounce (ping-pong) / play once / play
 *  once and hold on the last frame. */
export type PlayMode = 'loop' | 'bounce' | 'once' | 'once-hold'

export const PLAY_MODES: { id: PlayMode; label: string }[] = [
  { id: 'loop', label: 'Loop' },
  { id: 'bounce', label: 'Bounce (ping-pong)' },
  { id: 'once', label: 'Play once' },
  { id: 'once-hold', label: 'Play once & hold' },
]

export function newCuePointId(): string {
  return `cue-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`
}

/** What a deck looks like on the wire to the output window. */
export type DeckState = DeckConfig & {
  isfValues?: Record<string, IsfValue>
  /** Full .fs source + parsed inputs, sent only when the deck's shader changes. */
  shaderSource?: string
  shaderInputs?: IsfInput[]
}

export type OverlayPosition =
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'centre'

export type OverlayState = {
  text: string
  visible: boolean
  position: OverlayPosition
  /** Font size in px on the preview; the output window scales it up. */
  size: number
}

export const DEFAULT_OVERLAY: OverlayState = {
  text: 'BTVJ',
  visible: false,
  position: 'bottom-left',
  size: 28,
}

export function defaultDeck(shaderId = 'builtin'): DeckConfig {
  return {
    kind: 'shader', shaderId,
    generatorId: 'lines', genParams: { ...DEFAULT_GEN_PARAMS },
    pedals: [], opacity: 1, playing: true,
    blend: 'add', solo: false, bypassed: false, renderScale: 1,
    transition: 'fade', transitionParams: { ...DEFAULT_TRANSITION_PARAMS },
    camera: { ...DEFAULT_CAMERA },
    cuePoints: [], inPoint: null, outPoint: null, playMode: 'loop', beatLoop: 0,
  }
}

export function defaultDecks(): [DeckConfig, DeckConfig, DeckConfig, DeckConfig] {
  return [defaultDeck('builtin'), defaultDeck('builtin'), defaultDeck('builtin'), defaultDeck('builtin')]
}

const DECKS_KEY = 'btvj.decks'

function validPedals(raw: unknown): PedalInstance[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      (p): p is PedalInstance =>
        !!p && typeof p === 'object' && typeof (p as PedalInstance).type === 'string',
    )
    .slice(0, 8)
    .map((p) => ({
      id: typeof p.id === 'string' ? p.id : newPedal(p.type).id,
      type: p.type,
      enabled: p.enabled !== false,
      wet: typeof p.wet === 'number' ? Math.min(1, Math.max(0, p.wet)) : 1,
      showMix: (p as PedalInstance).showMix === true,
      params: validPedalParams(p.type as PedalType, p.params),
    }))
}

function validCuePoints(raw: unknown): CuePoint[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((c): c is CuePoint => !!c && typeof c === 'object' && typeof (c as CuePoint).time === 'number')
    .slice(0, 16)
    .map((c, i) => ({
      id: typeof c.id === 'string' && c.id ? c.id : `cue-${i}`,
      name: typeof c.name === 'string' && c.name ? c.name.slice(0, 24) : `Cue ${i + 1}`,
      time: Math.max(0, c.time),
    }))
    .sort((a, b) => a.time - b.time)
}

function validDeck(raw: unknown, fallbackShader = 'builtin'): DeckConfig {
  const d = (raw ?? {}) as Partial<DeckConfig>
  const kind: DeckSourceKind =
    d.kind === 'clip' || d.kind === 'camera' || d.kind === 'generator' ? d.kind : 'shader'
  const blend: BlendMode = BLEND_MODES.some((b) => b.id === d.blend) ? (d.blend as BlendMode) : 'add'
  const playMode: PlayMode =
    d.playMode === 'bounce' || d.playMode === 'once' || d.playMode === 'once-hold' ? d.playMode : 'loop'
  return {
    kind,
    shaderId: typeof d.shaderId === 'string' && d.shaderId ? d.shaderId : fallbackShader,
    generatorId: validGeneratorId(d.generatorId),
    genParams: validGenParams(d.genParams),
    pedals: validPedals(d.pedals),
    opacity: typeof d.opacity === 'number' ? Math.min(1, Math.max(0, d.opacity)) : 1,
    clipPath: typeof d.clipPath === 'string' ? d.clipPath : undefined,
    clipName: typeof d.clipName === 'string' ? d.clipName : undefined,
    playing: d.playing !== false,
    blend,
    solo: d.solo === true,
    bypassed: d.bypassed === true,
    renderScale: d.renderScale === 0.5 || d.renderScale === 0.75 ? d.renderScale : 1,
    transition: validTransitionId(d.transition),
    transitionParams: validTransitionParams(d.transitionParams),
    camera: validCamera(d.camera),
    cuePoints: validCuePoints(d.cuePoints),
    inPoint: typeof d.inPoint === 'number' && Number.isFinite(d.inPoint) && d.inPoint >= 0 ? d.inPoint : null,
    outPoint: typeof d.outPoint === 'number' && Number.isFinite(d.outPoint) && d.outPoint > 0 ? d.outPoint : null,
    playMode,
    beatLoop: d.beatLoop === 1 || d.beatLoop === 2 || d.beatLoop === 4 ? d.beatLoop : 0,
  }
}

export function loadDecks(): [DeckConfig, DeckConfig, DeckConfig, DeckConfig] {
  try {
    const raw = JSON.parse(localStorage.getItem(DECKS_KEY) ?? 'null') as unknown
    if (!Array.isArray(raw) || (raw.length !== 2 && raw.length !== 4)) return defaultDecks()
    // v0.5 saves had 2 decks — pad with fresh C/D layers.
    const decks = raw.map((d) => validDeck(d)) as DeckConfig[]
    while (decks.length < 4) decks.push(defaultDeck('builtin'))
    return decks as [DeckConfig, DeckConfig, DeckConfig, DeckConfig]
  } catch {
    return defaultDecks()
  }
}

export function saveDecks(decks: [DeckConfig, DeckConfig, DeckConfig, DeckConfig]) {
  try {
    localStorage.setItem(DECKS_KEY, JSON.stringify(decks))
  } catch {
    /* storage unavailable */
  }
}

export function loadOverlay(): OverlayState {
  try {
    const raw = JSON.parse(localStorage.getItem('btvj.overlay') ?? 'null') as unknown
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_OVERLAY }
    const o = raw as Partial<OverlayState>
    return {
      text: typeof o.text === 'string' ? o.text : DEFAULT_OVERLAY.text,
      visible: o.visible === true,
      position:
        o.position === 'top-right' ||
        o.position === 'bottom-left' ||
        o.position === 'bottom-right' ||
        o.position === 'centre'
          ? o.position
          : 'bottom-left',
      size: typeof o.size === 'number' ? Math.min(120, Math.max(12, o.size)) : 28,
    }
  } catch {
    return { ...DEFAULT_OVERLAY }
  }
}

export function saveOverlay(o: OverlayState) {
  try {
    localStorage.setItem('btvj.overlay', JSON.stringify(o))
  } catch {
    /* storage unavailable */
  }
}

/* ---------------- Scenes / cue list ---------------- */

export type Scene = {
  id: string
  name: string
  decks: [DeckConfig, DeckConfig, DeckConfig, DeckConfig]
  params: Params
  crossfade: number // 0 = deck A only, 1 = deck B only
  /** ISF input values for the shaders used in the decks, keyed by shader id. */
  isfValues: Record<string, Record<string, IsfValue>>
  overlay: OverlayState
  /** v0.5: the mapping + mask set, so a venue's mapping comes back
   *  with the look. Optional — older scenes have none. */
  mapping?: MappingState
}

const SCENES_KEY = 'btvj.scenes'

export function loadScenes(): Scene[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SCENES_KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw
      .filter(
        (s): s is Scene =>
          !!s && typeof s === 'object' && typeof (s as Scene).id === 'string' &&
          Array.isArray((s as Scene).decks) && (((s as Scene).decks as unknown as unknown[]).length === 2 || ((s as Scene).decks as unknown as unknown[]).length === 4),
      )
      .map((s) => {
        const decks = (s.decks as unknown[]).map((d) => validDeck(d))
        while (decks.length < 4) decks.push(defaultDeck('builtin'))
        return {
        id: s.id,
        name: typeof s.name === 'string' && s.name ? s.name : 'Scene',
        decks: decks as [DeckConfig, DeckConfig, DeckConfig, DeckConfig],
        params: s.params ?? ({} as Params),
        crossfade:
          typeof s.crossfade === 'number' ? Math.min(1, Math.max(0, s.crossfade)) : 0,
        isfValues: s.isfValues ?? {},
        overlay: s.overlay ?? { ...DEFAULT_OVERLAY },
        mapping: validateMapping(s.mapping) ?? undefined,
        }
      })
  } catch {
    return []
  }
}

export function saveScenes(scenes: Scene[]) {
  try {
    localStorage.setItem(SCENES_KEY, JSON.stringify(scenes))
  } catch {
    /* storage unavailable */
  }
}

export function newSceneId(): string {
  return `scene-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`
}
