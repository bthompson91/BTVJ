// Custom canvas / LED walls — BTVJ v0.6 Phase 1.
//
// Three numbers are independent (Resolume/Arkaos model, report §5):
//   (a) the control UI layout — stays 1920x1080-first, never redesigned;
//   (b) the composition canvas W x H — the size the WebGL mix is
//       rendered at (this file);
//   (c) the physical output raster — whatever display / window the
//       quad is shown on. BTVJ, like Resolume, cannot create a display
//       mode: a true custom raster (e.g. 1366x336 as the *display*)
//       needs an OS/GPU custom resolution or the LED processor's crop.
//       BTVJ can only offer the window/frame at that size inside a
//       standard raster, or a 1:1 top-left crop the sending card cuts.
//
// Fit mode is explicit and visible, default 'fit' — never silent stretch.

export type FitMode = 'fit' | 'fill' | 'stretch' | 'crop'

export type CanvasPresetId =
  | '1080p'
  | '1366x336'
  | '832x256'
  | '2560x896'
  | '3840x1080'
  | '5760x1080'
  | 'portrait1080'
  | 'custom'

export type CanvasState = {
  width: number
  height: number
  /** Which preset produced this size ('custom' when hand-entered). */
  preset: CanvasPresetId
  fitMode: FitMode
  /** Per-layer render-res reduction, applied to every layer. */
  renderScale: 0.5 | 0.75 | 1
}

export const CANVAS_PRESETS: { id: CanvasPresetId; label: string; width: number; height: number }[] = [
  { id: '1080p', label: '1920 × 1080 — Full HD', width: 1920, height: 1080 },
  { id: '1366x336', label: '1366 × 336 — LED strip', width: 1366, height: 336 },
  { id: '832x256', label: '832 × 256 — LED wall', width: 832, height: 256 },
  { id: '2560x896', label: '2560 × 896 — LED wall', width: 2560, height: 896 },
  { id: '3840x1080', label: '3840 × 1080 — double-wide', width: 3840, height: 1080 },
  { id: '5760x1080', label: '5760 × 1080 — triple-wide', width: 5760, height: 1080 },
  { id: 'portrait1080', label: '1080 × 1920 — portrait', width: 1080, height: 1920 },
  { id: 'custom', label: 'Custom…', width: 1920, height: 1080 },
]

export const FIT_MODE_LABELS: Record<FitMode, string> = {
  fit: 'Fit — whole canvas visible, letterbox/pillarbox',
  fill: 'Fill — fill the screen, crop the sides/top',
  stretch: 'Stretch — warp to the screen (distorts!)',
  crop: '1:1 top-left crop — LED-processor mode',
}

export const DEFAULT_CANVAS: CanvasState = {
  width: 1920,
  height: 1080,
  preset: '1080p',
  fitMode: 'fit',
  renderScale: 1,
}

const CANVAS_KEY = 'btvj.canvas'

/** GPU warning: above 4096px in either dimension, or above ~8 MP. */
export function canvasWarning(c: CanvasState): string | null {
  const mp = (c.width * c.height) / 1_000_000
  if (c.width > 4096 || c.height > 4096) {
    return `Canvas ${c.width}×${c.height} is over 4096px in one dimension — Electron/WebGL may fail to allocate the framebuffer. Lower a layer's render resolution or shrink the canvas.`
  }
  if (mp > 8) {
    return `Canvas is ${mp.toFixed(1)} MP (over ~8 MP) — heavy on the GPU. Consider a per-layer render-res reduction below.`
  }
  return null
}

export function canvasMegapixels(c: CanvasState): number {
  return (c.width * c.height) / 1_000_000
}

export function canvasAspect(c: CanvasState): number {
  return c.width / Math.max(1, c.height)
}

const clampInt = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, Math.floor(v)))

export function validCanvas(raw: unknown): CanvasState {
  const c = (raw ?? {}) as Partial<CanvasState>
  const width = typeof c.width === 'number' && Number.isFinite(c.width) ? clampInt(c.width, 64, 8192) : 1920
  const height = typeof c.height === 'number' && Number.isFinite(c.height) ? clampInt(c.height, 64, 8192) : 1080
  const preset: CanvasPresetId =
    CANVAS_PRESETS.some((p) => p.id === c.preset) ? (c.preset as CanvasPresetId) : 'custom'
  const fitMode: FitMode =
    c.fitMode === 'fill' || c.fitMode === 'stretch' || c.fitMode === 'crop' ? c.fitMode : 'fit'
  const renderScale: 0.5 | 0.75 | 1 =
    c.renderScale === 0.5 || c.renderScale === 0.75 ? c.renderScale : 1
  return { width, height, preset, fitMode, renderScale }
}

export function loadCanvas(): CanvasState {
  try {
    return validCanvas(JSON.parse(localStorage.getItem(CANVAS_KEY) ?? 'null'))
  } catch {
    return { ...DEFAULT_CANVAS }
  }
}

export function saveCanvas(c: CanvasState) {
  try {
    localStorage.setItem(CANVAS_KEY, JSON.stringify(c))
  } catch {
    /* storage unavailable */
  }
}

/**
 * Fit-mode destination rect: where a canvas of (cw, ch) lands inside
 * an output of (ow, oh), in output pixels. 'fit' letterboxes,
 * 'fill' crops, 'stretch' warps the whole screen, 'crop' places the
 * canvas 1:1 at the top-left (the LED processor cuts the rest).
 * Returns {x, y, w, h} of the drawn quad (w/h may exceed the output
 * for 'fill'; the shader clamps by the viewport anyway).
 */
export function fitRect(
  cw: number,
  ch: number,
  ow: number,
  oh: number,
  mode: FitMode,
): { x: number; y: number; w: number; h: number } {
  if (mode === 'stretch') return { x: 0, y: 0, w: ow, h: oh }
  if (mode === 'crop') return { x: 0, y: 0, w: cw, h: ch }
  const scale = mode === 'fit'
    ? Math.min(ow / cw, oh / ch)
    : Math.max(ow / cw, oh / ch)
  const w = cw * scale
  const h = ch * scale
  return { x: (ow - w) / 2, y: (oh - h) / 2, w, h }
}

/* ---------------- panel-grid helper ---------------- */

export type PanelGridSpec = {
  /** One LED panel in pixels, e.g. 128x128. */
  panelW: number
  panelH: number
  panelsAcross: number
  panelsDown: number
  /** Gap between panels, in canvas pixels (0 = butt-jointed). */
  gap: number
  /** Dead tiles as "col,row" (0-based), e.g. ["2,1"]. */
  deadTiles: string[]
}

/**
 * Generate one mapping surface per live panel of a grid: each
 * surface's input rect is that panel's rectangle of the canvas
 * (UV), and its output quad is the panel's place in the output
 * raster (UV, gaps left black between panels). Dead tiles get no
 * surface. Returns surfaces in row-major order.
 */
export function panelGridRects(spec: PanelGridSpec): {
  name: string
  inputRect: { x: number; y: number; w: number; h: number }
  corners: [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
  ]
}[] {
  const totalW = spec.panelsAcross * spec.panelW + (spec.panelsAcross - 1) * spec.gap
  const totalH = spec.panelsDown * spec.panelH + (spec.panelsDown - 1) * spec.gap
  const out: ReturnType<typeof panelGridRects> = []
  for (let row = 0; row < spec.panelsDown; row++) {
    for (let col = 0; col < spec.panelsAcross; col++) {
      if (spec.deadTiles.includes(`${col},${row}`)) continue
      const px = col * (spec.panelW + spec.gap)
      const py = row * (spec.panelH + spec.gap)
      // Input rect is in canvas pixels normalised by the *panel
      // grid's own total* — the caller scales it into canvas UV by
      // dividing by the canvas size; here we return fractions of
      // the grid total so the grid maps 1:1 onto a canvas of the
      // same total size (the usual LED case: canvas = wall size).
      out.push({
        name: `Panel ${col + 1}×${row + 1}`,
        inputRect: {
          x: px / totalW,
          y: py / totalH,
          w: spec.panelW / totalW,
          h: spec.panelH / totalH,
        },
        corners: [
          { x: px / totalW, y: py / totalH },
          { x: (px + spec.panelW) / totalW, y: py / totalH },
          { x: (px + spec.panelW) / totalW, y: (py + spec.panelH) / totalH },
          { x: px / totalW, y: (py + spec.panelH) / totalH },
        ],
      })
    }
  }
  return out
}

/** Total wall size for a panel-grid spec, in pixels. */
export function panelGridTotal(spec: PanelGridSpec): { width: number; height: number } {
  return {
    width: spec.panelsAcross * spec.panelW + (spec.panelsAcross - 1) * spec.gap,
    height: spec.panelsDown * spec.panelH + (spec.panelsDown - 1) * spec.gap,
  }
}
