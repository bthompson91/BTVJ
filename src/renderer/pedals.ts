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
//     ratio / attack / release on bass/mid/treble/level) before those
//     levels reach the shader. Every other pedal is GLSL-only.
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
// A pedal's knobs are p0/p1/p2 in the post shader. "wet" is the
// per-pedal mix (0 = bypassed signal, 1 = fully effected); "enabled"
// is the bypass toggle. Chain order is the order in the array.

export type PedalType =
  | 'distortion'
  | 'overdrive'
  | 'bitcrusher'
  | 'delay'
  | 'chorus'
  | 'flanger'
  | 'phaser'
  | 'compressor'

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
  label: string
  description: string
  knobs: PedalKnobDef[]
}

export type PedalInstance = {
  id: string
  type: PedalType
  enabled: boolean
  wet: number // 0..1
  params: Record<string, number>
}

export const PEDAL_DEFS: PedalDef[] = [
  {
    type: 'distortion',
    label: 'Distortion',
    description: 'Hard tanh soft-clip on colour. Drive = clip amount, Tone = bright/dark.',
    knobs: [
      { key: 'drive', label: 'Drive', min: 1, max: 10, default: 4, step: 0.1 },
      { key: 'tone', label: 'Tone', min: 0, max: 1, default: 0.6, step: 0.01 },
    ],
  },
  {
    type: 'overdrive',
    label: 'Overdrive',
    description: 'Gentle tanh clip — warmer and quieter than distortion.',
    knobs: [
      { key: 'drive', label: 'Drive', min: 1, max: 5, default: 2, step: 0.1 },
      { key: 'tone', label: 'Tone', min: 0, max: 1, default: 0.6, step: 0.01 },
    ],
  },
  {
    type: 'bitcrusher',
    label: 'Bitcrusher',
    description: 'Quantises colour levels and holds pixels in blocks.',
    knobs: [
      { key: 'bits', label: 'Bits', min: 1, max: 8, default: 4, step: 1 },
      { key: 'rate', label: 'Hold', min: 8, max: 256, default: 64, step: 1 },
    ],
  },
  {
    type: 'delay',
    label: 'Delay',
    description: 'Feedback trails — the picture echoes into itself.',
    knobs: [
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.95, default: 0.5, step: 0.01 },
      { key: 'time', label: 'Time', min: 0, max: 1, default: 0.3, step: 0.01 },
    ],
  },
  {
    type: 'chorus',
    label: 'Chorus',
    description: 'Two detuned copies shimmering against the original.',
    knobs: [
      { key: 'rate', label: 'Rate', min: 0.1, max: 5, default: 1, step: 0.05 },
      { key: 'depth', label: 'Depth', min: 0, max: 1, default: 0.5, step: 0.01 },
    ],
  },
  {
    type: 'flanger',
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
    label: 'Compressor',
    description: 'Tames loud peaks in the audio envelopes and the picture brightness.',
    knobs: [
      { key: 'threshold', label: 'Threshold', min: 0, max: 1, default: 0.5, step: 0.01 },
      { key: 'ratio', label: 'Ratio', min: 1, max: 20, default: 4, step: 0.5 },
      { key: 'attack', label: 'Attack', min: 0.001, max: 0.5, default: 0.01, step: 0.005 },
      { key: 'release', label: 'Release', min: 0.01, max: 1, default: 0.2, step: 0.01 },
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
    params: defaultParams(type),
  }
}

/**
 * JS-side compressor: an envelope follower on the audio levels.
 * The GLSL compressor stage handles the picture's luminance; this
 * handles the envelopes that feed every shader (bass/mid/treble/
 * level/beat). Gain reduction is smoothed with the pedal's attack
 * (gain falling) and release (gain recovering) times, per band.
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
  const attack = Math.max(0.001, pedal.params.attack ?? 0.01)
  const release = Math.max(0.01, pedal.params.release ?? 0.2)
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

/** Knob values for a pedal, in p0/p1/p2 order for the post shader. */
export function pedalKnobValues(pedal: PedalInstance): [number, number, number, number] {
  const def = PEDAL_DEFS.find((d) => d.type === pedal.type)
  const keys = (def?.knobs ?? []).map((k) => k.key)
  return [
    pedal.params[keys[0]] ?? 0,
    pedal.params[keys[1]] ?? 0,
    pedal.params[keys[2]] ?? 0,
    pedal.params[keys[3]] ?? 0,
  ]
}
