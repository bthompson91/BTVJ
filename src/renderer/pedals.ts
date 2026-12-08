// Pedalboard DSP — BTVJ v0.2.
//
// The chain is "VHS yellow RCA -> guitar pedal -> TV": the visual
// signal runs through a chain of built-in pedal emulations. There is
// NO real VST/AU access — these are built-in emulations, by design.
//
// Where each pedal lives:
//   - GLSL (post-process, per-pixel, on the GPU): ALL eight pedals.
//     The shader output (built-in or ISF) is rendered to a texture,
//     then the post pass in visuals.ts runs the chain in order and
//     draws the result to the screen. Per-pixel work stays on the GPU.
//   - JS (control envelopes only): the COMPRESSOR. It is an envelope
//     processor, so it runs on the audio levels in App.tsx (threshold /
//     ratio / speed on bass/mid/treble/level) before those levels
//     reach the shader. Every other pedal is GLSL-only.
//
// Pedal -> GLSL mapping (see visuals.ts, post pass):
//   distortion: tanh soft-clip on colour, tone blends toward luminance
//   overdrive:  gentler tanh clip (lower drive range than distortion)
//   bitcrusher: quantised UV (sample-rate hold = blocky pixels) +
//               quantised colour levels
//   delay:      feedback trails — mixes the current frame with the
//               previous post-processed frame (ping-pong feedback
//               texture), feedback amount = trails length
//   chorus:     two detuned delayed copies (LFO-modulated UV offsets)
//   flanger:    one very short LFO-modulated delayed copy + feedback
//   phaser:     LFO-swept phase copies + sinusoidal notch on colour
//   compressor: brightness compression curve on luminance
//               (the JS envelope follower does the audio-side work;
//                the GLSL stage compresses the picture's luminance)
//
// v0.4 — VIDEO FX pedals (ids 9-17). Same chain, same post pass,
// same UI (add / bypass / knobs / MIDI Learn / persist).
// They are picture effects, not audio DSP, so each def carries
// kind: 'video' and the pedal label shows a VIDEO FX tag.
//   vhs:        horizontal tracking jitter + dropout bands + noise
//   chroma:     RGB channel shift (red/blue pulled apart)
//   blur:       9-tap box blur, amount = blur radius
//   pixelate:   UV quantise into blocks (colour untouched)
//   posterize:  quantise colour levels (no UV change)
//   invert:     1 - colour (wet/dry gives partial invert)
//   vignette:   darkened corners, amount = strength
//   scanlines:  CRT scanlines + flicker + slight barrel curve
//   huesat:     hue rotation + saturation boost/cut (YIQ matrix)
//
// v0.8.1 — THREE KNOBS, NO MORE. Every pedal type has exactly 3
// knobs: the three a player would actually reach for on a real
// stompbox. The old 4th params are gone (compressor attack/release
// became one Speed knob driving both; mask lost Invert). A pedal's
// knobs are p0/p1/p2 in the post shader (p3 is always 0 now).
// "wet" is the per-pedal mix (v0.8.3: the Mix knob is back as a
// flip view — one big knob, 0 = dry, 1 = fully effected).
// "enabled" is the bypass toggle (the footswitch).
// Chain order is the order in the array.

export type PedalType =
  | 'distortion'
  | 'overdrive'
  | 'bitcrusher'
  | 'delay'
  | 'chorus'
  | 'flanger'
  | 'phaser'
  | 'compressor'
  | 'vhs'
  | 'chroma'
  | 'blur'
  | 'pixelate'
  | 'posterize'
  | 'invert'
  | 'vignette'
  | 'scanlines'
  | 'huesat'
  | 'mask'

/** Audio DSP emulations vs picture (video FX) pedals. */
export type PedalKind = 'audio' | 'video'

export type PedalKnobDef = {
  key: string
  label: string
  min: number
  max: number
  default: number
  step?: number
}

export type PedalDef = {
  type: PedalType
  kind: PedalKind
  label: string
  description: string
  knobs: PedalKnobDef[]
}

export type PedalInstance = {
  id: string
  type: PedalType
  enabled: boolean
  /** Wet/dry mix, 0 = dry signal, 1 = fully effected. v0.8.3:
   *  the Mix knob is back — one big knob per pedal, shown when the
   *  pedal card is flipped to Mix (see showMix). */
  wet: number
  /** True while the card is flipped to the single Mix knob. The
   *  three parameter knobs are hidden, not deleted — their values
   *  stay saved and come back when you flip back. */
  showMix: boolean
  params: Record<string, number>
}

export const PEDAL_DEFS: PedalDef[] = [
  {
    type: 'distortion',
    kind: 'audio',
    label: 'Distortion',
    description: 'Hard tanh soft-clip on colour. Drive = clip amount, Tone = bright/dark, Level = output volume.',
    knobs: [
      { key: 'drive', label: 'Drive', min: 1, max: 10, default: 4, step: 0.1 },
      { key: 'tone', label: 'Tone', min: 0, max: 1, default: 0.6, step: 0.01 },
      { key: 'level', label: 'Level', min: 0, max: 2, default: 1, step: 0.01 },
    ],
  },
  {
    type: 'overdrive',
    kind: 'audio',
    label: 'Overdrive',
    description: 'Gentle tanh clip — warmer and quieter than distortion.',
    knobs: [
      { key: 'drive', label: 'Drive', min: 1, max: 5, default: 2, step: 0.1 },
      { key: 'tone', label: 'Tone', min: 0, max: 1, default: 0.6, step: 0.01 },
      { key: 'level', label: 'Level', min: 0, max: 2, default: 1, step: 0.01 },
    ],
  },
  {
    type: 'bitcrusher',
    kind: 'audio',
    label: 'Bitcrusher',
    description: 'Quantises colour levels and holds pixels in blocks.',
    knobs: [
      { key: 'bits', label: 'Bits', min: 1, max: 8, default: 4, step: 1 },
      { key: 'rate', label: 'Hold', min: 8, max: 256, default: 64, step: 1 },
      { key: 'level', label: 'Level', min: 0, max: 2, default: 1, step: 0.01 },
    ],
  },
  {
    type: 'delay',
    kind: 'audio',
    label: 'Delay',
    description: 'Feedback trails — the picture echoes into itself.',
    knobs: [
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.95, default: 0.5, step: 0.01 },
      { key: 'time', label: 'Time', min: 0, max: 1, default: 0.3, step: 0.01 },
      { key: 'level', label: 'Level', min: 0, max: 1, default: 1, step: 0.01 },
    ],
  },
  {
    type: 'chorus',
    kind: 'audio',
    label: 'Chorus',
    description: 'Two detuned copies shimmering against the original.',
    knobs: [
      { key: 'rate', label: 'Rate', min: 0.1, max: 5, default: 1, step: 0.05 },
      { key: 'depth', label: 'Depth', min: 0, max: 1, default: 0.5, step: 0.01 },
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 0.67, step: 0.01 },
    ],
  },
  {
    type: 'flanger',
    kind: 'audio',
    label: 'Flanger',
    description: 'Short modulated delay with feedback — jet-plane sweep.',
    knobs: [
      { key: 'rate', label: 'Rate', min: 0.1, max: 5, default: 0.8, step: 0.05 },
      { key: 'depth', label: 'Depth', min: 0, max: 1, default: 0.5, step: 0.01 },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.9, default: 0.3, step: 0.01 },
    ],
  },
  {
    type: 'phaser',
    kind: 'audio',
    label: 'Phaser',
    description: 'Sweeping notches — phase-shifted copies wash over the picture.',
    knobs: [
      { key: 'rate', label: 'Rate', min: 0.1, max: 5, default: 0.6, step: 0.05 },
      { key: 'depth', label: 'Depth', min: 0, max: 1, default: 0.5, step: 0.01 },
      { key: 'stages', label: 'Stages', min: 1, max: 8, default: 4, step: 1 },
    ],
  },
  {
    type: 'compressor',
    kind: 'audio',
    label: 'Compressor',
    description: 'Tames loud peaks in the audio envelopes and the picture brightness. Speed drives attack + release together — fast = snappy, slow = smooth.',
    knobs: [
      { key: 'threshold', label: 'Threshold', min: 0, max: 1, default: 0.5, step: 0.01 },
      { key: 'ratio', label: 'Ratio', min: 1, max: 20, default: 4, step: 0.5 },
      { key: 'speed', label: 'Speed', min: 0, max: 1, default: 0.5, step: 0.01 },
    ],
  },
  {
    type: 'vhs',
    kind: 'video',
    label: 'VHS Tracking',
    description: 'Worn-tape tracking: horizontal jitter, dropouts and noise.',
    knobs: [
      { key: 'jitter', label: 'Jitter', min: 0, max: 1, default: 0.5, step: 0.01 },
      { key: 'dropout', label: 'Dropout', min: 0, max: 1, default: 0.3, step: 0.01 },
      { key: 'noise', label: 'Noise', min: 0, max: 1, default: 0.25, step: 0.01 },
    ],
  },
  {
    type: 'chroma',
    kind: 'video',
    label: 'Chromatic Aberration',
    description: 'Pulls the red and blue channels apart. Edge = shift grows toward the edges; Green = green-channel shift.',
    knobs: [
      { key: 'amount', label: 'Amount', min: 0, max: 0.05, default: 0.012, step: 0.001 },
      { key: 'edge', label: 'Edge', min: 0, max: 1, default: 0, step: 0.01 },
      { key: 'green', label: 'Green', min: -0.05, max: 0.05, default: 0, step: 0.001 },
    ],
  },
  {
    type: 'blur',
    kind: 'video',
    label: 'Blur',
    description: 'Soft 9-tap blur. Amount = blur radius, Bright = post gain, Soft = wide halo blend.',
    knobs: [
      { key: 'amount', label: 'Amount', min: 0, max: 8, default: 2, step: 0.1 },
      { key: 'bright', label: 'Bright', min: 0, max: 2, default: 1, step: 0.01 },
      { key: 'soft', label: 'Soft', min: 0, max: 1, default: 0, step: 0.01 },
    ],
  },
  {
    type: 'pixelate',
    kind: 'video',
    label: 'Pixelate',
    description: 'Blocks the picture into chunky pixels.',
    knobs: [
      { key: 'size', label: 'Block size', min: 2, max: 64, default: 12, step: 1 },
      { key: 'aspect', label: 'Aspect', min: 0.25, max: 4, default: 1, step: 0.05 },
      { key: 'offset', label: 'Offset', min: 0, max: 1, default: 0, step: 0.01 },
    ],
  },
  {
    type: 'posterize',
    kind: 'video',
    label: 'Posterize',
    description: 'Flattens colours into a few flat levels.',
    knobs: [
      { key: 'levels', label: 'Levels', min: 2, max: 16, default: 5, step: 1 },
      { key: 'dither', label: 'Dither', min: 0, max: 1, default: 0, step: 0.01 },
      { key: 'gamma', label: 'Gamma', min: 0.25, max: 3, default: 1, step: 0.01 },
    ],
  },
  {
    type: 'invert',
    kind: 'video',
    label: 'Invert',
    description: 'Flips the colours. Solarize inverts only the brights; Saturation tints the result.',
    knobs: [
      { key: 'amount', label: 'Amount', min: 0, max: 1, default: 1, step: 0.01 },
      { key: 'solarize', label: 'Solarize', min: 0, max: 1, default: 0, step: 0.01 },
      { key: 'saturation', label: 'Saturation', min: 0, max: 2, default: 1, step: 0.01 },
    ],
  },
  {
    type: 'vignette',
    kind: 'video',
    label: 'Vignette',
    description: 'Darkens the corners, like an old lens.',
    knobs: [
      { key: 'amount', label: 'Amount', min: 0, max: 1, default: 0.6, step: 0.01 },
      { key: 'size', label: 'Size', min: 0, max: 0.8, default: 0.35, step: 0.01 },
      { key: 'feather', label: 'Feather', min: 0.05, max: 1, default: 0.5, step: 0.01 },
    ],
  },
  {
    type: 'scanlines',
    kind: 'video',
    label: 'Scanlines / CRT',
    description: 'CRT scanlines, a touch of barrel curve and flicker.',
    knobs: [
      { key: 'amount', label: 'Scanlines', min: 0, max: 1, default: 0.6, step: 0.01 },
      { key: 'curve', label: 'Curve', min: 0, max: 1, default: 0.3, step: 0.01 },
      { key: 'flicker', label: 'Flicker', min: 0, max: 1, default: 0.2, step: 0.01 },
    ],
  },
  {
    type: 'huesat',
    kind: 'video',
    label: 'Hue / Saturation',
    description: 'Rotate the hue and boost or cut saturation.',
    knobs: [
      { key: 'hue', label: 'Hue shift', min: -1, max: 1, default: 0, step: 0.01 },
      { key: 'saturation', label: 'Saturation', min: 0, max: 2, default: 1, step: 0.01 },
      { key: 'bright', label: 'Bright', min: 0, max: 2, default: 1, step: 0.01 },
    ],
  },
  {
    type: 'mask',
    kind: 'video',
    label: 'Mask',
    description:
      'v0.5 — a mask as a pedal: cut the picture to a rectangle or ellipse, right in the chain. Bypass it like any pedal, reorder it, MIDI-toggle it. (Polygon masks live on a mapping surface, not in a pedal — see Mapping.)',
    knobs: [
      { key: 'shape', label: 'Shape (0 rect, 1 ellipse)', min: 0, max: 1, default: 0, step: 1 },
      { key: 'feather', label: 'Feather', min: 0, max: 0.2, default: 0.02, step: 0.005 },
      { key: 'size', label: 'Size', min: 0.1, max: 1, default: 0.8, step: 0.01 },
    ],
  },
]

/** GLSL type enum for a pedal slot (must match visuals.ts). */
export const PEDAL_TYPE_ID: Record<PedalType, number> = {
  distortion: 1,
  overdrive: 2,
  bitcrusher: 3,
  delay: 4,
  chorus: 5,
  flanger: 6,
  phaser: 7,
  compressor: 8,
  vhs: 9,
  chroma: 10,
  blur: 11,
  pixelate: 12,
  posterize: 13,
  invert: 14,
  vignette: 15,
  scanlines: 16,
  huesat: 17,
  mask: 18,
}

export const MAX_PEDALS = 8

export function defaultParams(type: PedalType): Record<string, number> {
  const def = PEDAL_DEFS.find((d) => d.type === type)
  const out: Record<string, number> = {}
  for (const k of def?.knobs ?? []) out[k.key] = k.default
  return out
}

export function newPedal(type: PedalType): PedalInstance {
  return {
    id: `${type}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`,
    type,
    enabled: true,
    wet: 1,
    showMix: false,
    params: defaultParams(type),
  }
}

/**
 * One Speed knob drives attack + release together (v0.8.1): fast =
 * short attack and release, slow = long attack and release.
 * Interpolated in log space between the slow and fast ends.
 */
export function compressorSpeedToTimes(speed: number): { attack: number; release: number } {
  const s = Math.min(1, Math.max(0, speed))
  const lerpLog = (slow: number, fast: number) => Math.exp(Math.log(slow) + (Math.log(fast) - Math.log(slow)) * s)
  return { attack: lerpLog(0.2, 0.001), release: lerpLog(0.8, 0.01) }
}

/**
 * JS-side compressor: an envelope follower on the audio levels.
 * The GLSL compressor stage handles the picture's luminance; this
 * handles the envelopes that feed every shader (bass/mid/treble/
 * level/beat). Gain reduction is smoothed with the pedal's Speed
 * (attack when gain is falling, release when recovering), per band.
 */
export type CompressorState = {
  gain: { bass: number; mid: number; treble: number; level: number }
}

export function createCompressorState(): CompressorState {
  return { gain: { bass: 1, mid: 1, treble: 1, level: 1 } }
}

export function applyCompressorToLevels(
  levels: { bass: number; mid: number; treble: number; level: number; beat: number },
  pedal: PedalInstance,
  state: CompressorState,
  dtSeconds: number,
): { bass: number; mid: number; treble: number; level: number; beat: number } {
  const threshold = pedal.params.threshold ?? 0.5
  const ratio = Math.max(1, pedal.params.ratio ?? 4)
  const { attack, release } = compressorSpeedToTimes(pedal.params.speed ?? 0.5)
  const out = { ...levels }
  for (const band of ['bass', 'mid', 'treble', 'level'] as const) {
    const v = levels[band]
    const target = v > threshold && v > 0 ? (threshold + (v - threshold) / ratio) / v : 1
    const current = state.gain[band]
    // Attack when gain is falling (compressing), release when recovering.
    const tau = target < current ? attack : release
    const alpha = 1 - Math.exp(-Math.max(dtSeconds, 0.001) / tau)
    const gain = current + (target - current) * alpha
    state.gain[band] = gain
    out[band] = v * gain
  }
  return out
}

/** Knob values for a pedal, in p0/p1/p2 order for the post shader.
 *  Every pedal has exactly 3 knobs now, so p3 is always 0. */
export function pedalKnobValues(pedal: PedalInstance): [number, number, number, number] {
  const def = PEDAL_DEFS.find((d) => d.type === pedal.type)
  const keys = (def?.knobs ?? []).map((k) => k.key)
  return [
    pedal.params[keys[0]] ?? 0,
    pedal.params[keys[1]] ?? 0,
    pedal.params[keys[2]] ?? 0,
    0,
  ]
}

/**
 * v0.8.1 migration: keep only the pedal type's current 3 knobs,
 * fill any missing ones with defaults, drop anything else. Old
 * saves (and presets) carrying removed params — compressor
 * attack/release, mask invert — load fine; the dead params are
 * just ignored, never crash, never come back.
 */
export function validPedalParams(
  type: PedalType,
  raw: unknown,
): Record<string, number> {
  const def = PEDAL_DEFS.find((d) => d.type === type)
  const out: Record<string, number> = {}
  const src = (raw ?? {}) as Record<string, unknown>
  for (const k of def?.knobs ?? []) {
    const v = src[k.key]
    out[k.key] = typeof v === 'number' && Number.isFinite(v)
      ? Math.min(k.max, Math.max(k.min, v))
      : k.default
  }
  return out
}
