export type ParamKey = 'speed' | 'hue' | 'scale' | 'brightness' | 'strobe'

export type Params = Record<ParamKey, number>

export type AudioLevels = {
  bass: number // 0..1, ~20-150 Hz
  mid: number // 0..1, ~150-2000 Hz
  treble: number // 0..1, ~2-12 kHz
  level: number // 0..1, overall
  beat: number // 0..1, decays after a bass hit
}

export type VisualState = {
  params: Params
  /** v0.8.1 — raw Mixer knob values (before the audio-reactive
   *  `eff` scaling). The output window's master-controls pass
   *  uses these; `params` above is the audio-reactive set the
   *  kaleidoscope's scale still reads. */
  masterParams?: Params
  audio: AudioLevels
  time: number // seconds, monotonic
  /** 'builtin' or an installed shader's file-stem id. */
  shaderId: string
  /** ISF input values for the active shader (empty for built-in). */
  isfValues?: Record<string, import('./isf').IsfValue>
  /**
   * Full .fs source + parsed inputs, sent only when the active shader
   * changes (the output window caches it by shaderId). Lets the output
   * window compile the same shader without reading userData itself,
   * so installed shaders also work in a plain browser preview.
   */
  shaderSource?: string
  shaderInputs?: import('./isf').IsfInput[]
  /** Pedalboard chain, in order — applied as a post pass in both windows. */
  pedals?: import('./pedals').PedalInstance[]
  // ---- v0.3: A/B decks ----
  /** Two decks, [A, B]. When present the output window renders the
   *  crossfaded mix of these instead of the legacy single shader above. */
  decks?: [import('./decks').DeckState, import('./decks').DeckState, import('./decks').DeckState, import('./decks').DeckState]
  /** Crossfader: 0 = deck A only, 1 = deck B only. */
  crossfade?: number
  /** Text overlay on the output (and preview). */
  overlay?: import('./decks').OverlayState
  /** v0.5: projection mapping state (surfaces, masks, test
   *  pattern). The output window renders the same warp. */
  mapping?: import('./mapping').MappingState
  /** v0.6: custom canvas (render size + fit mode) — the output
   *  window renders at this size, not at its window size. */
  canvas?: import('./canvas').CanvasState
  /** v0.6: per-layer transition progress 0..1 (1 = fully in). */
  transitions?: import('./transitions').TransitionRuntime[]
  /** v0.6 Phase 2: master pedal chain — applied to the whole
   *  composite after COMP_FRAG, before present (both windows). */
  masterPedals?: import('./pedals').PedalInstance[]
  /** Per-deck video clock (seconds) for clip sync in the output window. */
  videoTimes?: [number, number, number, number]
  /** Per-deck clip playing state. */
  videoPlaying?: [boolean, boolean, boolean, boolean]
}

export const DEFAULT_PARAMS: Params = {
  speed: 1,
  hue: 0.5,
  scale: 1,
  brightness: 1,
  strobe: 0,
}

export const PARAM_DEFS: {
  key: ParamKey
  label: string
  min: number
  max: number
  step: number
}[] = [
  { key: 'speed', label: 'Speed', min: 0, max: 3, step: 0.01 },
  { key: 'hue', label: 'Hue', min: 0, max: 1, step: 0.01 },
  { key: 'scale', label: 'Scale', min: 0.5, max: 2, step: 0.01 },
  { key: 'brightness', label: 'Brightness', min: 0, max: 1.5, step: 0.01 },
  { key: 'strobe', label: 'Strobe', min: 0, max: 1, step: 0.01 },
]

export const DEFAULT_AUDIO: AudioLevels = {
  bass: 0,
  mid: 0,
  treble: 0,
  level: 0,
  beat: 0,
}
