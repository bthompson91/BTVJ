// Gamepad camera control — BTVJ v0.7.
//
// A connected game controller can be patched into a deck, and the
// deck's visual is then flown like a first-person camera:
//
//   LEFT stick  = MOVE:  X = strafe left/right (pan sideways),
//                        Y = forward/back (dolly in/out — zoom).
//   RIGHT stick = LOOK:  X = yaw (rotate the view),
//                        Y = pitch (tilt the view up/down).
//   LT = precision (slow, fine moves), RT = sprint (fast moves).
//   A / Cross = reset the camera. LB / RB = nudge the hue down/up.
//   Bumpers and A are edge-triggered (fire once per press).
//
// The visual is a flat plane, so "pitch" has no horizon to tilt
// against — it moves the view vertically, which reads as looking
// up/down. Yaw is an in-plane rotation of the view.
//
// This module is pure logic + the Gamepad API polling surface, so
// the mapping math can be unit-tested without a pad connected
// (the sandbox has no gamepad). The WebGL side lives in
// visuals.ts (camera pass), the per-deck state in decks.ts.

export type CameraState = {
  /** Strafe pan, -1..1 (fraction of the frame height). */
  x: number
  /** Pitch / vertical pan, -1..1. */
  y: number
  /** Dolly zoom, 0.25..8 (1 = no zoom). */
  zoom: number
  /** Yaw, radians, -PI..PI. */
  rot: number
}

export const DEFAULT_CAMERA: CameraState = { x: 0, y: 0, zoom: 1, rot: 0 }

export const CAMERA_LIMITS = {
  pan: 1,
  zoomMin: 0.25,
  zoomMax: 8,
} as const

export function validCamera(raw: unknown): CameraState {
  const c = (raw ?? {}) as Partial<CameraState>
  const num = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return clampCamera({
    x: num(c.x, 0),
    y: num(c.y, 0),
    zoom: num(c.zoom, 1),
    rot: num(c.rot, 0),
  })
}

export function clampCamera(c: CameraState): CameraState {
  const wrapRot = (r: number) => {
    while (r > Math.PI) r -= Math.PI * 2
    while (r < -Math.PI) r += Math.PI * 2
    return r
  }
  return {
    x: Math.min(CAMERA_LIMITS.pan, Math.max(-CAMERA_LIMITS.pan, c.x)),
    y: Math.min(CAMERA_LIMITS.pan, Math.max(-CAMERA_LIMITS.pan, c.y)),
    zoom: Math.min(CAMERA_LIMITS.zoomMax, Math.max(CAMERA_LIMITS.zoomMin, c.zoom)),
    rot: wrapRot(c.rot),
  }
}

export function isCameraIdentity(c: CameraState): boolean {
  return c.x === 0 && c.y === 0 && c.zoom === 1 && c.rot === 0
}

/** Per-deck gamepad patch + feel. padIndex is the Gamepad API
 *  index (null = no pad patched in). */
export type DeckGamepad = {
  padIndex: number | null
  /** Stick deadzone, 0..0.5. */
  deadzone: number
  /** Overall move/look speed multiplier, 0.25..3. */
  sensitivity: number
}

export const DEFAULT_DECK_GAMEPAD: DeckGamepad = {
  padIndex: null,
  deadzone: 0.15,
  sensitivity: 1,
}

export type GamepadSettings = {
  decks: [DeckGamepad, DeckGamepad, DeckGamepad, DeckGamepad]
  /** Which deck the keyboard / mouse-look drives. */
  focusDeck: 0 | 1 | 2 | 3
}

export const DEFAULT_GAMEPAD_SETTINGS: GamepadSettings = {
  decks: [
    { ...DEFAULT_DECK_GAMEPAD },
    { ...DEFAULT_DECK_GAMEPAD },
    { ...DEFAULT_DECK_GAMEPAD },
    { ...DEFAULT_DECK_GAMEPAD },
  ],
  focusDeck: 0,
}

const GAMEPAD_KEY = 'btvj.gamepad'

function validDeckGamepad(raw: unknown): DeckGamepad {
  const d = (raw ?? {}) as Partial<DeckGamepad>
  const pad =
    typeof d.padIndex === 'number' && Number.isInteger(d.padIndex) && d.padIndex >= 0
      ? d.padIndex
      : null
  const dz =
    typeof d.deadzone === 'number' && Number.isFinite(d.deadzone)
      ? Math.min(0.5, Math.max(0, d.deadzone))
      : DEFAULT_DECK_GAMEPAD.deadzone
  const sens =
    typeof d.sensitivity === 'number' && Number.isFinite(d.sensitivity)
      ? Math.min(3, Math.max(0.25, d.sensitivity))
      : DEFAULT_DECK_GAMEPAD.sensitivity
  return { padIndex: pad, deadzone: dz, sensitivity: sens }
}

export function loadGamepadSettings(): GamepadSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(GAMEPAD_KEY) ?? 'null') as unknown
    if (!raw || typeof raw !== 'object') return structuredClone(DEFAULT_GAMEPAD_SETTINGS)
    const s = raw as Partial<GamepadSettings>
    const decks = Array.isArray(s.decks) ? s.decks.map(validDeckGamepad) : []
    while (decks.length < 4) decks.push({ ...DEFAULT_DECK_GAMEPAD })
    return {
      decks: decks.slice(0, 4) as GamepadSettings['decks'],
      focusDeck:
        s.focusDeck === 1 || s.focusDeck === 2 || s.focusDeck === 3 ? s.focusDeck : 0,
    }
  } catch {
    return structuredClone(DEFAULT_GAMEPAD_SETTINGS)
  }
}

export function saveGamepadSettings(s: GamepadSettings) {
  try {
    localStorage.setItem(GAMEPAD_KEY, JSON.stringify(s))
  } catch {
    /* storage unavailable */
  }
}

/** A connected pad, as the UI shows it. */
export type PadInfo = {
  index: number
  id: string
  /** Short name for the picker (first 32 chars of the pad id). */
  label: string
  connected: boolean
}

export function pollGamepads(): PadInfo[] {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return []
  const pads = navigator.getGamepads()
  const out: PadInfo[] = []
  for (const p of pads) {
    if (!p || !p.connected) continue
    out.push({
      index: p.index,
      id: p.id,
      label: p.id.length > 32 ? `${p.id.slice(0, 32)}…` : p.id,
      connected: true,
    })
  }
  return out
}

/** Live stick/button readout for one pad (Settings test panel). */
export type PadLive = {
  index: number
  axes: number[]
  buttons: { pressed: boolean; value: number }[]
}

export function readPadLive(index: number): PadLive | null {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return null
  const p = navigator.getGamepads()[index]
  if (!p || !p.connected) return null
  return {
    index: p.index,
    axes: [...p.axes],
    buttons: p.buttons.map((b) => ({ pressed: b.pressed, value: b.value })),
  }
}

/** Apply the deadzone: inside it the stick reads 0; outside it the
 *  range is rescaled so full deflection is still 1. */
export function applyDeadzone(v: number, deadzone: number): number {
  if (Math.abs(v) < deadzone) return 0
  const sign = v < 0 ? -1 : 1
  return sign * Math.min(1, (Math.abs(v) - deadzone) / (1 - deadzone))
}

/** Normalised FPS input for one frame, from a pad + its settings. */
export type CameraInput = {
  /** Strafe: -1 left, +1 right. */
  moveX: number
  /** Dolly: +1 forward (zoom in), -1 back (zoom out). Stick up is
   *  forward, so the raw Y axis is negated. */
  moveY: number
  /** Yaw: +1 look right, -1 look left. */
  lookX: number
  /** Pitch: +1 look up, -1 look down. Stick up is up, so the raw
   *  Y axis is negated. */
  lookY: number
  /** LT held: precision (slow). RT held: sprint (fast). */
  precision: boolean
  sprint: boolean
  /** Edge-triggered (true only on the frame the button goes down). */
  resetPressed: boolean
  hueDownPressed: boolean
  hueUpPressed: boolean
}

const NO_INPUT: CameraInput = {
  moveX: 0,
  moveY: 0,
  lookX: 0,
  lookY: 0,
  precision: false,
  sprint: false,
  resetPressed: false,
  hueDownPressed: false,
  hueUpPressed: false,
}

/** Previous button states, per pad index, for edge detection. */
const prevButtons = new Map<number, boolean[]>()

export function readPadInput(padIndex: number, settings: DeckGamepad): CameraInput {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return NO_INPUT
  const pad = navigator.getGamepads()[padIndex]
  if (!pad || !pad.connected) return NO_INPUT
  const dz = settings.deadzone
  const ax = (i: number) => applyDeadzone(pad.axes[i] ?? 0, dz)
  const btn = (i: number) => pad.buttons[i]?.pressed ?? false
  const val = (i: number) => pad.buttons[i]?.value ?? 0
  const prev = prevButtons.get(padIndex) ?? []
  const edge = (i: number) => btn(i) && !prev[i]
  const input: CameraInput = {
    moveX: ax(0),
    moveY: -ax(1),
    lookX: ax(2),
    lookY: -ax(3),
    precision: val(6) > 0.25,
    sprint: val(7) > 0.25,
    resetPressed: edge(0),
    hueDownPressed: edge(4),
    hueUpPressed: edge(5),
  }
  prevButtons.set(
    padIndex,
    pad.buttons.map((b) => b.pressed),
  )
  return input
}

/** Speed multipliers: precision 0.25x, sprint 2.5x (sprint wins
 *  if both triggers are held). */
export function speedMultiplier(input: Pick<CameraInput, 'precision' | 'sprint'>): number {
  if (input.sprint) return 2.5
  if (input.precision) return 0.25
  return 1
}

/**
 * Step a camera by one frame of FPS input. dt in seconds.
 * Pan/strafe speed 0.6 frame-heights per second, yaw 1.8 rad/s,
 * dolly is exponential so zoom feels even across the range.
 * Returns a new (clamped) camera — the input is never mutated.
 */
export function stepCamera(
  cam: CameraState,
  input: CameraInput,
  dt: number,
  sensitivity: number,
): CameraState {
  const speed = speedMultiplier(input) * sensitivity
  const panRate = 0.6 * speed * dt
  const yawRate = 1.8 * speed * dt
  const next: CameraState = {
    x: cam.x + input.moveX * panRate,
    y: cam.y + input.lookY * panRate,
    zoom: cam.zoom * Math.exp(input.moveY * 1.2 * speed * dt),
    rot: cam.rot + input.lookX * yawRate,
  }
  return clampCamera(next)
}

/** Keyboard state for the FPS keys (WASD move, Q/E yaw, arrows
 *  look, Shift precision). Held keys are tracked by the caller. */
export function keysToInput(keys: ReadonlySet<string>): CameraInput {
  const has = (k: string) => keys.has(k)
  return {
    moveX: (has('KeyD') ? 1 : 0) - (has('KeyA') ? 1 : 0),
    moveY: (has('KeyW') ? 1 : 0) - (has('KeyS') ? 1 : 0),
    lookX: (has('ArrowRight') ? 1 : 0) - (has('ArrowLeft') ? 1 : 0),
    lookY: (has('ArrowUp') ? 1 : 0) - (has('ArrowDown') ? 1 : 0),
    precision: has('ShiftLeft') || has('ShiftRight'),
    sprint: false,
    resetPressed: false,
    hueDownPressed: false,
    hueUpPressed: false,
  }
}

/** Yaw keys Q/E are separate from the arrows (they rotate, the
 *  arrows look) — fold them into lookX for the keyboard path. */
export function keysToInputWithYaw(keys: ReadonlySet<string>): CameraInput {
  const input = keysToInput(keys)
  const has = (k: string) => keys.has(k)
  input.lookX += (has('KeyE') ? 1 : 0) - (has('KeyQ') ? 1 : 0)
  input.lookX = Math.min(1, Math.max(-1, input.lookX))
  return input
}

export const FPS_KEY_CODES = [
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'ShiftLeft', 'ShiftRight',
] as const
