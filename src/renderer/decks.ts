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

import { newPedal, type PedalInstance } from './pedals'
import type { IsfInput, IsfValue } from './isf'
import type { Params } from './types'
import { validateMapping, type MappingState } from './mapping'

export type DeckSourceKind = 'shader' | 'clip' | 'camera'

export type DeckConfig = {
  kind: DeckSourceKind
  /** 'builtin' or an installed shader's file-stem id. Only used when kind is 'shader'. */
  shaderId: string
  pedals: PedalInstance[]
  /** Deck level into the mix, 0..1. */
  opacity: number
  /** Local video file path (Electron) or blob: URL (browser preview). */
  clipPath?: string
  clipName?: string
  /** Clip play/pause. */
  playing: boolean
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
  return { kind: 'shader', shaderId, pedals: [], opacity: 1, playing: true }
}

export function defaultDecks(): [DeckConfig, DeckConfig] {
  return [defaultDeck('builtin'), defaultDeck('builtin')]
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
      params: { ...(p.params ?? {}) },
    }))
}

function validDeck(raw: unknown, fallbackShader = 'builtin'): DeckConfig {
  const d = (raw ?? {}) as Partial<DeckConfig>
  const kind: DeckSourceKind =
    d.kind === 'clip' || d.kind === 'camera' ? d.kind : 'shader'
  return {
    kind,
    shaderId: typeof d.shaderId === 'string' && d.shaderId ? d.shaderId : fallbackShader,
    pedals: validPedals(d.pedals),
    opacity: typeof d.opacity === 'number' ? Math.min(1, Math.max(0, d.opacity)) : 1,
    clipPath: typeof d.clipPath === 'string' ? d.clipPath : undefined,
    clipName: typeof d.clipName === 'string' ? d.clipName : undefined,
    playing: d.playing !== false,
  }
}

export function loadDecks(): [DeckConfig, DeckConfig] {
  try {
    const raw = JSON.parse(localStorage.getItem(DECKS_KEY) ?? 'null') as unknown
    if (!Array.isArray(raw) || raw.length !== 2) return defaultDecks()
    return [validDeck(raw[0]), validDeck(raw[1])]
  } catch {
    return defaultDecks()
  }
}

export function saveDecks(decks: [DeckConfig, DeckConfig]) {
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
  decks: [DeckConfig, DeckConfig]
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
          Array.isArray((s as Scene).decks) && (s as Scene).decks.length === 2,
      )
      .map((s) => ({
        id: s.id,
        name: typeof s.name === 'string' && s.name ? s.name : 'Scene',
        decks: [validDeck(s.decks[0]), validDeck(s.decks[1])],
        params: s.params ?? ({} as Params),
        crossfade:
          typeof s.crossfade === 'number' ? Math.min(1, Math.max(0, s.crossfade)) : 0,
        isfValues: s.isfValues ?? {},
        overlay: s.overlay ?? { ...DEFAULT_OVERLAY },
        mapping: validateMapping(s.mapping) ?? undefined,
      }))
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
