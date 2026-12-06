// Transitions as objects — BTVJ v0.6 Phase 1 (report gap 4).
//
// Parameterised transitions: each has 2-4 params + a fade time, and is
// MIDI-triggerable. A transition runs when a layer's source changes
// or a scene fires: progress 0..1 is driven in the tick, and the
// composite pass applies the transition to that layer's picture
// (reveal / warp / pixelate / slide) while it runs. At progress 1
// the layer is fully in. The A/B crossfader stays as-is —
// transitions are per-layer, on top of the fader.

export type TransitionId =
  | 'fade'
  | 'wipe'
  | 'blinds'
  | 'mask'
  | 'distortion'
  | 'pixelate'
  | 'slide'
  | 'swipe'

export type TransitionParams = {
  /** Generic param 0 (meaning per transition, see defs). */
  p0: number
  p1: number
  p2: number
  /** Fade time in seconds. */
  duration: number
}

export const DEFAULT_TRANSITION_PARAMS: TransitionParams = {
  p0: 0.5,
  p1: 0.5,
  p2: 0.5,
  duration: 0.8,
}

export const TRANSITION_DEFS: {
  id: TransitionId
  label: string
  description: string
  /** GLSL transition number in the composite pass. */
  mode: number
  params: { key: 'p0' | 'p1' | 'p2'; label: string; min: number; max: number }[]
}[] = [
  {
    id: 'fade', label: 'Fade', mode: 0,
    description: 'Simple opacity ramp — the classic.',
    params: [],
  },
  {
    id: 'wipe', label: 'Wipe', mode: 1,
    description: 'A hard edge sweeps across the frame.',
    params: [{ key: 'p0', label: 'Direction (0 L→R, 1 R→L)', min: 0, max: 1 }],
  },
  {
    id: 'blinds', label: 'Blinds', mode: 2,
    description: 'Horizontal slats open one by one.',
    params: [{ key: 'p0', label: 'Slats', min: 2, max: 16 }],
  },
  {
    id: 'mask', label: 'Mask', mode: 3,
    description: 'A circle (or rect) reveal grows from the centre.',
    params: [
      { key: 'p0', label: 'Shape (0 circle, 1 rect)', min: 0, max: 1 },
      { key: 'p1', label: 'Feather', min: 0, max: 0.5 },
    ],
  },
  {
    id: 'distortion', label: 'Distortion', mode: 4,
    description: 'The new picture warps in, settling as it lands.',
    params: [{ key: 'p0', label: 'Warp amount', min: 0, max: 1 }],
  },
  {
    id: 'pixelate', label: 'Pixelate', mode: 5,
    description: 'Chunky blocks resolve into the picture.',
    params: [{ key: 'p0', label: 'Block size', min: 4, max: 64 }],
  },
  {
    id: 'slide', label: 'Slide', mode: 6,
    description: 'The picture slides in from the side.',
    params: [{ key: 'p0', label: 'Direction (0 L, 1 R, 2 T, 3 B)', min: 0, max: 3 }],
  },
  {
    id: 'swipe', label: 'Swipe', mode: 7,
    description: 'A diagonal swipe with a soft leading edge.',
    params: [{ key: 'p0', label: 'Angle', min: 0, max: 1 }],
  },
]

export function transitionMode(id: TransitionId): number {
  return TRANSITION_DEFS.find((t) => t.id === id)?.mode ?? 0
}

export function validTransitionId(raw: unknown): TransitionId {
  return TRANSITION_DEFS.some((t) => t.id === raw) ? (raw as TransitionId) : 'fade'
}

export function validTransitionParams(raw: unknown): TransitionParams {
  const p = (raw ?? {}) as Partial<TransitionParams>
  const clamp = (v: unknown, lo: number, hi: number, d: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d
  return {
    p0: clamp(p.p0, 0, 64, 0.5),
    p1: clamp(p.p1, 0, 1, 0.5),
    p2: clamp(p.p2, 0, 1, 0.5),
    duration: clamp(p.duration, 0.1, 5, 0.8),
  }
}

/** Runtime state for one layer's in-flight transition. */
export type TransitionRuntime = {
  /** 0..1; 1 = fully in (idle). */
  progress: number
  /** Seconds since the transition started. */
  elapsed: number
}

export function newTransitionRuntime(): TransitionRuntime {
  return { progress: 1, elapsed: 0 }
}

/** Advance a transition by dt seconds; returns the new progress. */
export function stepTransition(
  rt: TransitionRuntime,
  dt: number,
  duration: number,
): TransitionRuntime {
  if (rt.progress >= 1) return rt
  const elapsed = rt.elapsed + dt
  return { elapsed, progress: Math.min(1, elapsed / Math.max(0.05, duration)) }
}
