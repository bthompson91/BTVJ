// Projection mapping — BTVJ v0.5.
//
// Corner pinning, multiple surfaces, masks, tape-deck mappings and
// the quirky warp modes. This file is pure logic (no DOM, no GL):
// types, homography maths, presets, persistence and the per-frame
// "effective corners" (worn-tape wobble + beat-warp) that both the
// control and output windows compute from the same time + beat, so
// they always agree.
//
// How the warp actually works (see visuals.ts, MAP_FRAG): the mix
// is rendered into an offscreen texture, then each enabled surface
// draws that texture through an inverse homography — the 3x3 matrix
// that maps the unit square onto the surface's four corners. GLSL
// ES 3.00 has inverse(mat3), so the shader inverts the matrix per
// fragment and samples the source at the un-warped UV. Masks, CRT
// curl, edge blend, brightness/gamma and the test pattern all run
// in that same pass, per surface.

export type MapCorner = { x: number; y: number }

export type MaskShapeKind = 'none' | 'rect' | 'ellipse' | 'polygon'

/** Where a surface's mask comes from. */
export type MaskSource = 'shape' | 'luma' | 'deckA' | 'deckB'

export type SurfaceMask = {
  /** 'shape' = geometric shape below; 'luma' = the picture's own
   *  luminance as a key; 'deckA'/'deckB' = that deck's picture as
   *  the mask source (threshold + softness on its luminance). */
  source: MaskSource
  shape: MaskShapeKind
  /** Feather / soft edge, in UV (0 = hard edge). */
  feather: number
  invert: boolean
  /** Rect: x,y = top-left, w,h = size (UV, 0..1). */
  rect: { x: number; y: number; w: number; h: number }
  /** Ellipse: centre + radii (UV, 0..1). */
  ellipse: { cx: number; cy: number; rx: number; ry: number }
  /** Polygon points (UV, 0..1), up to 8. */
  points: MapCorner[]
  /** Luma / deck-mask key: keep pixels brighter than this. */
  threshold: number
  /** Softness of the luma key edge. */
  softness: number
}

export type MapSurface = {
  id: string
  name: string
  enabled: boolean
  /** Which picture this surface shows: the mix, or one deck raw. */
  source: 'mix' | 'deckA' | 'deckB' | 'deckC' | 'deckD'
  /** Four corners in output UV (0..1): TL, TR, BR, BL. */
  corners: [MapCorner, MapCorner, MapCorner, MapCorner]
  mask: SurfaceMask
  /** Per-surface brightness (0..2) and gamma (0.25..3). */
  brightness: number
  gamma: number
  /** CRT corner curl, 0..1 (barrel distortion, curved-CRT style). */
  curl: number
  /** Edge-blend widths (UV, 0..0.5) for projector overlap: L/R/T/B. */
  blend: { left: number; right: number; top: number; bottom: number }
  /** v0.6 input rect: which part of the canvas this surface samples
   *  (UV, 0..1) — the input-selection half. The corners stay
   *  as the output placement (Output Transformation half). */
  inputRect: { x: number; y: number; w: number; h: number }
  /** Rotation of the sampled input, degrees (LED panels are often
   *  mounted rotated). 0 / 90 / 270. */
  rotation: 0 | 90 | 270
  /** v0.6 Phase 2 — how the surface's input rect fits its output
   *  quad (slice transform): 'stretch' warps the input
   *  to the quad (the old behaviour), 'fill' crops the input so it
   *  covers the quad with no distortion, 'fit' shows the whole
   *  input letterboxed inside the quad. */
  fit: 'stretch' | 'fill' | 'fit'
  /** Worn-tape wobble, 0..1 — the quad drifts like a bad VHS. */
  wobble: number
  /** Beat-warp, 0..1 — corners breathe on the beat. */
  beatWarp: number
}

export type TestPattern = 'off' | 'grid' | 'checker' | 'crosshair'

export type MappingState = {
  enabled: boolean
  surfaces: MapSurface[]
  selectedId: string | null
  /** Show the warp wireframe + corner handles over the preview. */
  showWireframe: boolean
  testPattern: TestPattern
}

/** A saved mapping, filed like a VHS tape in the library. */
export type MapTape = {
  id: string
  name: string
  colour: string
  mapping: MappingState
  created: number
}

const MAPPING_KEY = 'btvj.mapping'
const TAPES_KEY = 'btvj.mapTapes'

export const TAPE_COLOURS = [
  '#d6541a', '#1e9e4a', '#2a7fc0', '#e0459a',
  '#8b3fd9', '#f2c531', '#22a8c8', '#efe3c2',
]

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function newSurfaceId(): string {
  return `surface-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`
}

export function defaultMask(): SurfaceMask {
  return {
    source: 'shape',
    shape: 'none',
    feather: 0.02,
    invert: false,
    rect: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
    ellipse: { cx: 0.5, cy: 0.5, rx: 0.4, ry: 0.3 },
    points: [
      { x: 0.2, y: 0.2 },
      { x: 0.8, y: 0.2 },
      { x: 0.8, y: 0.8 },
      { x: 0.2, y: 0.8 },
    ],
    threshold: 0.3,
    softness: 0.1,
  }
}

export function defaultSurface(id = newSurfaceId(), name = 'Wall'): MapSurface {
  return {
    id,
    name,
    enabled: true,
    source: 'mix',
    corners: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ],
    mask: defaultMask(),
    inputRect: { x: 0, y: 0, w: 1, h: 1 },
    rotation: 0,
    fit: 'stretch',
    brightness: 1,
    gamma: 1,
    curl: 0,
    blend: { left: 0, right: 0, top: 0, bottom: 0 },
    wobble: 0,
    beatWarp: 0,
  }
}

export function defaultMapping(): MappingState {
  const s = defaultSurface(newSurfaceId(), 'Main wall')
  return {
    enabled: false,
    surfaces: [s],
    selectedId: s.id,
    showWireframe: true,
    testPattern: 'off',
  }
}

function validCorner(raw: unknown): MapCorner {
  const c = (raw ?? {}) as Partial<MapCorner>
  return {
    x: typeof c.x === 'number' && Number.isFinite(c.x) ? clamp01(c.x) : 0,
    y: typeof c.y === 'number' && Number.isFinite(c.y) ? clamp01(c.y) : 0,
  }
}

function validMask(raw: unknown): SurfaceMask {
  const m = (raw ?? {}) as Partial<SurfaceMask>
  const base = defaultMask()
  const shape: MaskShapeKind =
    m.shape === 'rect' || m.shape === 'ellipse' || m.shape === 'polygon' ? m.shape : 'none'
  const source: MaskSource =
    m.source === 'luma' || m.source === 'deckA' || m.source === 'deckB' ? m.source : 'shape'
  const pts = Array.isArray(m.points)
    ? m.points.slice(0, 8).map(validCorner)
    : base.points
  return {
    source,
    shape,
    feather: typeof m.feather === 'number' ? clamp(m.feather, 0, 0.25) : base.feather,
    invert: m.invert === true,
    rect: {
      x: clamp01((m.rect as { x?: number } | undefined)?.x ?? base.rect.x),
      y: clamp01((m.rect as { y?: number } | undefined)?.y ?? base.rect.y),
      w: clamp01((m.rect as { w?: number } | undefined)?.w ?? base.rect.w),
      h: clamp01((m.rect as { h?: number } | undefined)?.h ?? base.rect.h),
    },
    ellipse: {
      cx: clamp01((m.ellipse as { cx?: number } | undefined)?.cx ?? base.ellipse.cx),
      cy: clamp01((m.ellipse as { cy?: number } | undefined)?.cy ?? base.ellipse.cy),
      rx: clamp01((m.ellipse as { rx?: number } | undefined)?.rx ?? base.ellipse.rx),
      ry: clamp01((m.ellipse as { ry?: number } | undefined)?.ry ?? base.ellipse.ry),
    },
    points: pts.length >= 3 ? pts : base.points,
    threshold: typeof m.threshold === 'number' ? clamp01(m.threshold) : base.threshold,
    softness: typeof m.softness === 'number' ? clamp01(m.softness) : base.softness,
  }
}

export function validSurface(raw: unknown, fallbackName = 'Surface'): MapSurface {
  const s = (raw ?? {}) as Partial<MapSurface>
  const base = defaultSurface()
  const corners = Array.isArray(s.corners) && s.corners.length === 4
    ? (s.corners.map(validCorner) as [MapCorner, MapCorner, MapCorner, MapCorner])
    : base.corners
  return {
    id: typeof s.id === 'string' && s.id ? s.id : newSurfaceId(),
    name: typeof s.name === 'string' && s.name ? s.name : fallbackName,
    enabled: s.enabled !== false,
    source: s.source === 'deckA' || s.source === 'deckB' || s.source === 'deckC' || s.source === 'deckD' ? s.source : 'mix',
    inputRect: {
      x: clamp01((s.inputRect as { x?: number } | undefined)?.x ?? 0),
      y: clamp01((s.inputRect as { y?: number } | undefined)?.y ?? 0),
      w: clamp01((s.inputRect as { w?: number } | undefined)?.w ?? 1),
      h: clamp01((s.inputRect as { h?: number } | undefined)?.h ?? 1),
    },
    rotation: s.rotation === 90 || s.rotation === 270 ? s.rotation : 0,
    fit: s.fit === 'fill' || s.fit === 'fit' ? s.fit : 'stretch',
    corners,
    mask: validMask(s.mask),
    brightness: typeof s.brightness === 'number' ? clamp(s.brightness, 0, 2) : 1,
    gamma: typeof s.gamma === 'number' ? clamp(s.gamma, 0.25, 3) : 1,
    curl: typeof s.curl === 'number' ? clamp01(s.curl) : 0,
    blend: {
      left: clamp01((s.blend as { left?: number } | undefined)?.left ?? 0),
      right: clamp01((s.blend as { right?: number } | undefined)?.right ?? 0),
      top: clamp01((s.blend as { top?: number } | undefined)?.top ?? 0),
      bottom: clamp01((s.blend as { bottom?: number } | undefined)?.bottom ?? 0),
    },
    wobble: typeof s.wobble === 'number' ? clamp01(s.wobble) : 0,
    beatWarp: typeof s.beatWarp === 'number' ? clamp01(s.beatWarp) : 0,
  }
}

export function validateMapping(raw: unknown): MappingState | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Partial<MappingState>
  if (!Array.isArray(m.surfaces)) return null
  const surfaces = m.surfaces.map((s, i) => validSurface(s, `Surface ${i + 1}`))
  if (surfaces.length === 0) return null
  return {
    enabled: m.enabled === true,
    surfaces,
    selectedId:
      typeof m.selectedId === 'string' && surfaces.some((s) => s.id === m.selectedId)
        ? m.selectedId
        : surfaces[0].id,
    showWireframe: m.showWireframe !== false,
    testPattern:
      m.testPattern === 'grid' || m.testPattern === 'checker' || m.testPattern === 'crosshair'
        ? m.testPattern
        : 'off',
  }
}

export function loadMapping(): MappingState {
  try {
    const raw = JSON.parse(localStorage.getItem(MAPPING_KEY) ?? 'null') as unknown
    return validateMapping(raw) ?? defaultMapping()
  } catch {
    return defaultMapping()
  }
}

export function saveMapping(m: MappingState) {
  try {
    localStorage.setItem(MAPPING_KEY, JSON.stringify(m))
  } catch {
    /* storage unavailable */
  }
}

/* ---------------- homography ---------------- */

/**
 * 3x3 homography (row-major, 9 numbers) mapping the unit square
 * (0,0) (1,0) (1,1) (0,1) onto the four destination corners
 * (TL, TR, BR, BL). Solved by direct linear transform with h[8]=1
 * and an 8x8 Gaussian elimination. Returns the identity if the
 * corners are degenerate (e.g. three corners collinear).
 * NOTE: row-major. uniformMatrix3fv with transpose=false wants
 * column-major (and WebGL forbids transpose=true), so a caller
 * uploading this to a shader MUST transpose it first — uploading
 * it straight transposes the warp and the image no longer pins to
 * the corners (v0.8.1 bug: dragged trapezoids warped wrong).
 */
export function homographyFromCorners(
  corners: [MapCorner, MapCorner, MapCorner, MapCorner],
): number[] {
  const src: [number, number][] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ]
  // 8 equations, unknowns h0..h7 (h8 = 1).
  const a: number[][] = []
  const b: number[] = []
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i]
    const xp = corners[i].x
    const yp = corners[i].y
    a.push([-x, -y, -1, 0, 0, 0, x * xp, y * xp])
    b.push(-xp)
    a.push([0, 0, 0, -x, -y, -1, x * yp, y * yp])
    b.push(-yp)
  }
  // Gaussian elimination with partial pivoting.
  const n = 8
  const m = a.map((row, i) => [...row, b[i]])
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r
    }
    if (Math.abs(m[pivot][col]) < 1e-9) return [1, 0, 0, 0, 1, 0, 0, 0, 1]
    ;[m[col], m[pivot]] = [m[pivot], m[col]]
    const div = m[col][col]
    for (let j = col; j <= n; j++) m[col][j] /= div
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const f = m[r][col]
      if (f === 0) continue
      for (let j = col; j <= n; j++) m[r][j] -= f * m[col][j]
    }
  }
  const h = m.map((row) => row[n])
  return [...h, 1]
}

/* ---------------- presets ---------------- */

export type MapPreset =
  | 'identity'
  | 'keystone-left'
  | 'keystone-right'
  | 'keystone-top'
  | 'keystone-bottom'
  | 'trapezoid'
  | 'curvedcrt'

export const MAP_PRESETS: { id: MapPreset; label: string }[] = [
  { id: 'identity', label: 'Flat — full frame' },
  { id: 'keystone-left', label: 'Keystone — projector left of centre' },
  { id: 'keystone-right', label: 'Keystone — projector right of centre' },
  { id: 'keystone-top', label: 'Keystone — projector above' },
  { id: 'keystone-bottom', label: 'Keystone — projector below' },
  { id: 'trapezoid', label: 'Trapezoid — wide at the bottom' },
  { id: 'curvedcrt', label: 'Curved CRT — curved CRT screen' },
]

/** Corner pinning for a preset, plus its curl (curved CRT only). */
export function presetCorners(
  preset: MapPreset,
): { corners: [MapCorner, MapCorner, MapCorner, MapCorner]; curl: number } {
  // v0.6.1 rename: old saved preset id maps to the new generic name.
  if ((preset as string) === 'pvm') preset = 'curvedcrt'
  switch (preset) {
    case 'keystone-left':
      return {
        corners: [
          { x: 0.12, y: 0.08 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 0.12, y: 0.92 },
        ],
        curl: 0,
      }
    case 'keystone-right':
      return {
        corners: [
          { x: 0, y: 0 },
          { x: 0.88, y: 0.08 },
          { x: 0.88, y: 0.92 },
          { x: 0, y: 1 },
        ],
        curl: 0,
      }
    case 'keystone-top':
      return {
        corners: [
          { x: 0.08, y: 0.12 },
          { x: 0.92, y: 0.12 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
        curl: 0,
      }
    case 'keystone-bottom':
      return {
        corners: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 0.92, y: 0.88 },
          { x: 0.08, y: 0.88 },
        ],
        curl: 0,
      }
    case 'trapezoid':
      return {
        corners: [
          { x: 0.15, y: 0.05 },
          { x: 0.85, y: 0.05 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
        curl: 0,
      }
    case 'curvedcrt':
      return {
        corners: [
          { x: 0.06, y: 0.06 },
          { x: 0.94, y: 0.06 },
          { x: 0.94, y: 0.94 },
          { x: 0.06, y: 0.94 },
        ],
        curl: 0.55,
      }
    case 'identity':
    default:
      return {
        corners: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
        curl: 0,
      }
  }
}

/* ---------------- per-frame effective corners ---------------- */

/**
 * Corners after the quirky live modes, computed from the same time
 * + beat in both windows so control and output always agree.
 * Wobble drifts each corner on its own slow sine (worn tape);
 * beat-warp pushes every corner away from the quad's centroid on
 * the beat, scaled by beatWarp.
 */
export function effectiveCorners(
  surface: MapSurface,
  time: number,
  beat: number,
): [MapCorner, MapCorner, MapCorner, MapCorner] {
  const cx = (surface.corners[0].x + surface.corners[1].x + surface.corners[2].x + surface.corners[3].x) / 4
  const cy = (surface.corners[0].y + surface.corners[1].y + surface.corners[2].y + surface.corners[3].y) / 4
  return surface.corners.map((c, i) => {
    let { x, y } = c
    if (surface.wobble > 0) {
      const ph = i * 1.7
      x += Math.sin(time * 2.1 + ph) * 0.012 * surface.wobble
      y += Math.sin(time * 1.6 + ph * 2.3) * 0.008 * surface.wobble
      // Occasional tracking jump: a slow square-ish wobble.
      x += (Math.sin(time * 0.37 + ph) > 0.92 ? 0.02 : 0) * surface.wobble
    }
    if (surface.beatWarp > 0 && beat > 0) {
      const k = beat * surface.beatWarp * 0.05
      x += (x - cx) * k
      y += (y - cy) * k
    }
    // Live corners may breathe slightly outside the frame (a
    // full-frame quad's corners sit on the edge, so a 0..1 clamp
    // would eat the whole beat-warp). The shader discards outside
    // the quad, so overshoot just crops. Manual pinning (drag /
    // keys / MIDI) still clamps to 0..1 at the source.
    return { x: clamp(x, -0.1, 1.1), y: clamp(y, -0.1, 1.1) }
  }) as [MapCorner, MapCorner, MapCorner, MapCorner]
}

/** The mapping state with live corners applied, ready to render. */
export function effectiveMapping(
  mapping: MappingState,
  time: number,
  beat: number,
): { surfaces: (MapSurface & { corners: [MapCorner, MapCorner, MapCorner, MapCorner] })[]; testPattern: TestPattern } {
  return {
    surfaces: mapping.surfaces
      .filter((s) => s.enabled)
      .map((s) => ({ ...s, corners: effectiveCorners(s, time, beat) })),
    testPattern: mapping.testPattern,
  }
}

/** "Match Output Shape": set the surface's input rect
 *  to the aspect of its output quad, centred on the current rect's
 *  centre (clamped to the canvas). Pixel-perfect for LED pixelmaps. */
export function matchOutputShape(surface: MapSurface): MapSurface {
  const c = surface.corners
  const outW = Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y)
  const outH = Math.hypot(c[3].x - c[0].x, c[3].y - c[0].y)
  if (outW <= 0 || outH <= 0) return surface
  const outAspect = outW / outH
  const r = surface.inputRect
  const cx = r.x + r.w / 2
  const cy = r.y + r.h / 2
  // Keep the larger dimension, shrink the other to match the aspect.
  let w = r.w
  let h = r.h
  if (w / h > outAspect) w = h * outAspect
  else h = w / outAspect
  const x = Math.min(1 - w, Math.max(0, cx - w / 2))
  const y = Math.min(1 - h, Math.max(0, cy - h / 2))
  return { ...surface, inputRect: { x, y, w, h } }
}

/* ---------------- tape library ---------------- */

export function loadTapes(): MapTape[] {
  try {
    const raw = JSON.parse(localStorage.getItem(TAPES_KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw
      .filter(
        (t): t is MapTape =>
          !!t && typeof t === 'object' && typeof (t as MapTape).id === 'string' &&
          !!(t as MapTape).mapping,
      )
      .map((t) => ({
        id: t.id,
        name: typeof t.name === 'string' && t.name ? t.name : 'Untitled tape',
        colour: typeof t.colour === 'string' ? t.colour : TAPE_COLOURS[0],
        mapping: validateMapping(t.mapping) ?? defaultMapping(),
        created: typeof t.created === 'number' ? t.created : 0,
      }))
  } catch {
    return []
  }
}

export function saveTapes(tapes: MapTape[]) {
  try {
    localStorage.setItem(TAPES_KEY, JSON.stringify(tapes))
  } catch {
    /* storage unavailable */
  }
}

export function newTape(name: string, mapping: MappingState, colourIndex: number): MapTape {
  return {
    id: `tape-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`,
    name: name.trim() || `Mapping ${new Date().toLocaleDateString()}`,
    colour: TAPE_COLOURS[colourIndex % TAPE_COLOURS.length],
    mapping: JSON.parse(JSON.stringify(mapping)) as MappingState,
    created: Date.now(),
  }
}
