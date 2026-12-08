import { useCallback, useEffect, useRef, useState } from 'react'
import { useAudioAnalyser } from './audio'
import { useMidi } from './midi'
import { VisualRenderer, type DeckRenderInput } from './visuals'
import {
  BLEND_MODES,
  DEFAULT_OVERLAY,
  LAYER_LABELS,
  PLAY_MODES,
  loadDecks,
  loadOverlay,
  loadScenes,
  newCuePointId,
  newSceneId,
  saveDecks,
  saveOverlay,
  saveScenes,
  type BlendMode,
  type DeckConfig,
  type DeckState,
  type LayerIndex,
  type OverlayState,
  type Scene,
} from './decks'
import {
  CANVAS_PRESETS,
  FIT_MODE_LABELS,
  canvasAspect,
  canvasWarning,
  loadCanvas,
  panelGridRects,
  panelGridTotal,
  saveCanvas,
  type CanvasState,
  type FitMode,
} from './canvas'
import {
  DEFAULT_SATELLITE,
  SATELLITE_MAX_ENCODES_PER_TICK,
  loadSatellite,
  saveSatellite,
  satelliteJoinUrl,
  satelliteTileUrl,
  tileCount,
  tileRect,
  tileSendSize,
  type SatelliteSettings,
} from './satellite'
import {
  GENERATOR_DEFS,
  type GeneratorId,
} from './generators'
import {
  TRANSITION_DEFS,
  newTransitionRuntime,
  stepTransition,
  transitionMode,
  type TransitionRuntime,
} from './transitions'
import { defaultLayerComposite, type LayerComposite } from './visuals'
import {
  MAP_PRESETS,
  effectiveMapping,
  loadMapping,
  loadTapes,
  matchOutputShape,
  newTape,
  presetCorners,
  saveMapping,
  saveTapes,
  validSurface,
  type MapCorner,
  type MapPreset,
  type MapSurface,
  type MapTape,
  type MappingState,
  type MaskShapeKind,
  type MaskSource,
  type TestPattern,
} from './mapping'
import { useTapTempo } from './tempo'
import type { SatelliteStatus } from '../preload/preload'
import { CAMERA_DEVICE_KEY, filePathToUrl, useVideoSources } from './video'
import {
  computeFrameOverrides,
  listTargets,
  loadAnimation,
  newAnimId,
  resolveTarget,
  saveAnimation,
  type AnimationState,
  type FrameOverrides,
} from './animation'
import {
  defaultPalette,
  hexToHue,
  loadPalette,
  rgbToHex as paletteRgbToHex,
  savePalette,
  type PaletteState,
} from './palette'
import {
  cloneChainForFire,
  loadPedalPresets,
  newPresetId,
  savePedalPresets,
  type PedalPreset,
} from './pedalPresets'
import {
  defaultLyrics,
  loadLyrics,
  parseLyrics,
  saveLyrics,
  type LyricState,
} from './lyrics'
import { createUndoStack, type UndoStack } from './undo'
import {
  converterSupported,
  convertClipToWebm,
} from './convert'
import { useRecorder } from './recording'
import {
  isAudioDriven,
  isfDefaults,
  parseIsf,
  type IsfInput,
  type IsfShader,
  type IsfValue,
} from './isf'
import {
  GHOST_ARCADE_REPO,
  GHOST_ARCADE_SHADERS_PAGE,
  fetchCatalog,
  type CatalogEntry,
} from './shaderLibrary'
import {
  MAX_PEDALS,
  PEDAL_DEFS,
  applyCompressorToLevels,
  createCompressorState,
  newPedal,
  validPedalParams,
  type PedalInstance,
  type PedalType,
} from './pedals'
import {
  DEFAULT_AUDIO,
  DEFAULT_PARAMS,
  PARAM_DEFS,
  type AudioLevels,
  type ParamKey,
  type Params,
  type VisualState,
} from './types'
import {
  DEFAULT_CAMERA,
  FPS_KEY_CODES,
  keysToInputWithYaw,
  loadGamepadSettings,
  pollGamepads,
  readPadInput,
  readPadLive,
  saveGamepadSettings,
  stepCamera,
  type GamepadSettings,
  type PadInfo,
  type PadLive,
} from './gamepad'
import type { DisplayInfo, InstalledShaderMeta, OutputState } from '../preload/preload'

const isOutput = window.location.hash === '#output'
const hasBridge = typeof window !== 'undefined' && !!window.btvj

const SHADER_VALUES_KEY = 'btvj.shaderValues'

type ActiveShader = {
  meta: InstalledShaderMeta
  source: string
  parsed: IsfShader
}

function loadShaderValues(): Record<string, Record<string, IsfValue>> {
  try {
    return JSON.parse(localStorage.getItem(SHADER_VALUES_KEY) ?? '{}') as Record<
      string,
      Record<string, IsfValue>
    >
  } catch {
    return {}
  }
}

function rgbToHex(c: number[]): string {
  const h = (v: number) =>
    Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${h(c[0])}${h(c[1])}${h(c[2])}`
}

function hexToRgb(hex: string): number[] {
  const n = parseInt(hex.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

function effectiveAudio(audio: AudioLevels, micOn: boolean): AudioLevels {
  // No mic? Feed a gentle idle pulse so the visual still moves.
  if (micOn) return audio
  const t = performance.now() / 1000
  const idle = (Math.sin(t * 1.4) * 0.5 + 0.5) * 0.25
  return { bass: idle * 0.6, mid: idle * 0.4, treble: idle * 0.3, level: idle, beat: 0 }
}

/** Build the 4-layer composite spec from decks + live transition progress. */
function buildComposite(
  decks: DeckConfig[],
  runtimes: TransitionRuntime[],
  xfade: number,
  overrides?: FrameOverrides,
): { xfade: number; layers: LayerComposite[] } {
  return {
    xfade: overrides?.crossfade ?? xfade,
    layers: decks.map((deck, i) => {
      const rt = runtimes[i] ?? newTransitionRuntime()
      const blend = Math.max(0, BLEND_MODES.findIndex((b) => b.id === deck.blend))
      return {
        ...defaultLayerComposite(overrides?.layerOpacity ? overrides.layerOpacity[i] : deck.opacity),
        blend,
        solo: deck.solo,
        bypassed: deck.bypassed,
        transType: transitionMode(deck.transition),
        transProgress: rt.progress,
        transP0: deck.transitionParams.p0,
        transP1: deck.transitionParams.p1,
      }
    }),
  }
}

/**
 * v0.8.3: global MIDI Learn. One LEARN button lives in the header;
 * clicking it arms learn mode, clicking any learnable control arms
 * that control as the learn target, and the next CC / note binds to
 * it — then learn mode exits. The old per-control Learn buttons are
 * gone; these handlers + classes are the single mechanism now.
 *
 * The handlers go on a control's wrapper. In learn mode a pointer
 * down on the control arms it instead of adjusting it (the slider
 * never jumps, the button never fires); the click is swallowed too,
 * since pointerdown preventDefault alone doesn't stop a button's
 * click. Buttons that are NOT the control (unbind ✕, delete, move)
 * are exempt so they keep working in learn mode.
 */
function learnArmProps(
  midi: ReturnType<typeof useMidi>,
  learnMode: boolean,
  target: string,
): Record<string, unknown> {
  if (!learnMode) return {}
  const arm = (e: { target: EventTarget | null; preventDefault: () => void; stopPropagation: () => void }) => {
    const t = e.target as HTMLElement | null
    if (t?.closest('button:not([data-learn-control])')) return
    e.preventDefault()
    e.stopPropagation()
    midi.setLearnTarget(midi.learnTarget === target ? null : target)
  }
  return {
    onPointerDownCapture: arm,
    onClickCapture: (e: React.MouseEvent) => {
      const t = e.target as HTMLElement | null
      if (t?.closest('button:not([data-learn-control])')) return
      // Backstop for buttons: pointerdown doesn't stop their click.
      // Arming already happened on pointerdown — this only blocks
      // the control's normal action.
      e.preventDefault()
      e.stopPropagation()
    },
  }
}

/** Outline classes for a learnable control: dashed while learn mode
 *  is on, solid + glow once this control is armed. */
function learnCls(learnMode: boolean, learnTarget: string | null, target: string) {
  return `${learnMode ? ' learnable' : ''}${learnTarget === target ? ' learn-armed' : ''}`
}

/** The CC / note bound to a target, if any — for the ✕ unbind chip. */
function boundCc(midi: ReturnType<typeof useMidi>, target: string): string | undefined {
  return Object.entries(midi.mappings).find(([, key]) => key === target)?.[0]
}
function boundNote(midi: ReturnType<typeof useMidi>, target: string): string | undefined {
  return Object.entries(midi.noteMappings).find(([, key]) => key === target)?.[0]
}

export default function App() {
  if (isOutput) return <OutputView />
  return <ControlView />
}

/* ---------------- Output window: fullscreen visual, no chrome ---------------- */

/** VHS OSD-style text overlay, shared by the preview and the output. */
function OverlayView({ overlay, scale = 1 }: { overlay: OverlayState; scale?: number }) {
  if (!overlay.visible || !overlay.text.trim()) return null
  return (
    <div
      className={`overlay overlay-${overlay.position}`}
      style={{ fontSize: Math.round(overlay.size * scale) }}
    >
      {overlay.text}
    </div>
  )
}

function OutputView() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stateRef = useRef<VisualState>({
    params: DEFAULT_PARAMS,
    audio: DEFAULT_AUDIO,
    time: 0,
    shaderId: 'builtin',
  })
  const overlayRef = useRef<OverlayState>({ ...DEFAULT_OVERLAY })
  const isfCacheRef = useRef(new Map<string, IsfShader>())
  const failedRef = useRef(new Set<string>())
  const appliedVideoRef = useRef(['', '', '', ''])
  const lastCanvasRef = useRef('')
  const video = useVideoSources()

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let renderer: VisualRenderer
    try {
      renderer = new VisualRenderer(canvas)
    } catch (err) {
      console.error(err)
      return
    }
    const off = window.btvj?.onVisualState((s) => {
      stateRef.current = s
      if (s.overlay) overlayRef.current = s.overlay
    })
    let raf = 0
    let frame = 0
    const start = performance.now()
    const tick = () => {
      raf = requestAnimationFrame(tick)
      frame += 1
      const s = stateRef.current
      const time = s.time || (performance.now() - start) / 1000
      const audio = effectiveAudio(s.audio, s.audio.level > 0)

      // v0.6: canvas size + fit mode come with the state.
      if (s.canvas) {
        const key = JSON.stringify(s.canvas)
        if (key !== lastCanvasRef.current) {
          lastCanvasRef.current = key
          renderer.setCanvasState(s.canvas)
        }
      }
      // v0.6 decks: 4 layers, composite with blend modes.
      if (s.decks) {
        const decks = s.decks
        decks.forEach((deck, i) => {
          const slot = i
          // Keep this window's video elements in line with the deck.
          const key = `${deck.kind}:${deck.clipPath ?? ''}:${deck.playing ? 'play' : 'pause'}`
          if (appliedVideoRef.current[i] !== key) {
            appliedVideoRef.current[i] = key
            void video.applyDeck(slot, deck)
          }
          // Clip sync: nudge this window's clip towards the control
          // clock if it has drifted (throttled, every ~30 frames).
          if (deck.kind === 'clip' && frame % 30 === 0 && s.videoTimes) {
            const el = video.getVideo(slot)
            const target = s.videoTimes[i] ?? 0
            if (el && s.videoPlaying?.[i] && Math.abs(el.currentTime - target) > 0.5) {
              try {
                el.currentTime = target
              } catch {
                /* seek failed — leave it */
              }
            }
          }
          // v0.8.1 — master Speed sets clip playback rate here too
          // (this window has its own video elements).
          if (deck.kind === 'clip') {
            const el = video.getVideo(slot)
            const rate = Math.min(3, Math.max(0.25, s.masterParams?.speed ?? s.params.speed))
            if (el && Math.abs(el.playbackRate - rate) > 0.01) el.playbackRate = rate
          }
        })
        const inputs: DeckRenderInput[] = decks.map((deck, i) => {
          let shader: IsfShader | null = null
          if (deck.kind === 'shader' && deck.shaderId !== 'builtin') {
            if (deck.shaderSource && !isfCacheRef.current.has(deck.shaderId)) {
              const parsed = parseIsf(deck.shaderSource, `${deck.shaderId}.fs`)
              if (parsed.ok) isfCacheRef.current.set(deck.shaderId, parsed.shader)
              else {
                console.error('Output: installed shader failed to parse:', parsed.error)
                failedRef.current.add(deck.shaderId)
              }
            }
            shader = isfCacheRef.current.get(deck.shaderId) ?? null
            if (failedRef.current.has(deck.shaderId)) shader = null
          }
          return {
            kind: deck.kind,
            shaderId: deck.shaderId,
            shader,
            generatorId: deck.generatorId,
            genParams: deck.genParams,
            renderScale: deck.renderScale ?? 1,
            values: deck.isfValues ?? {},
            params: s.params,
            audio,
            time,
            video: deck.kind === 'shader' || deck.kind === 'generator' ? null : video.getVideo(i),
            pedals: deck.pedals ?? [],
            camera: deck.camera,
          }
        })
        for (let i = 0; i < 4; i++) {
          try {
            renderer.renderDeck(i, inputs[i])
          } catch (err) {
            console.error(`Output: layer ${LAYER_LABELS[i]} render failed, falling back to built-in:`, err)
            if (inputs[i].shader) failedRef.current.add(inputs[i].shaderId)
            try {
              renderer.renderDeck(i, { ...inputs[i], shader: null })
            } catch {
              /* builtin failed too */
            }
          }
        }
        const spec = buildComposite(decks, s.transitions ?? [], s.crossfade ?? 0)
        // v0.5 mapping: composite into the mapping texture, then draw
        // each surface warped; otherwise the plain composite to screen.
        // v0.6 Phase 2: the master chain runs between composite and
        // present, in both paths.
        const eff = s.mapping?.enabled
          ? effectiveMapping(s.mapping, time, audio.beat)
          : null
        renderer.renderCompositeToTexture(spec.xfade, spec.layers)
        renderer.applyMasterPedals(s.masterPedals ?? [], audio, time)
        // v0.8.1 — global mixer: same master pass as the preview
        // (raw knob values, so both windows match).
        renderer.applyMasterControls(s.masterParams ?? s.params, time)
        if (eff && eff.surfaces.length > 0) {
          renderer.presentMapped(eff.surfaces, eff.testPattern)
        } else {
          renderer.presentFit()
        }
        return
      }

      // Legacy single-shader state (v0.2 control window, or fallback).
      renderer.setPedals(s.pedals ?? [])
      try {
        if (s.shaderId === 'builtin' || failedRef.current.has(s.shaderId)) {
          renderer.render(s.params, audio, time)
        } else if (s.shaderSource) {
          const cached = isfCacheRef.current.get(s.shaderId)
          if (cached) {
            renderer.renderIsf(cached, s.isfValues ?? {}, audio, time)
          } else {
            const parsed = parseIsf(s.shaderSource, `${s.shaderId}.fs`)
            if (!parsed.ok) {
              failedRef.current.add(s.shaderId)
              console.error('Output: installed shader failed to parse:', parsed.error)
              renderer.render(s.params, audio, time)
            } else {
              isfCacheRef.current.set(s.shaderId, parsed.shader)
              renderer.renderIsf(parsed.shader, s.isfValues ?? {}, audio, time)
            }
          }
        } else {
          renderer.render(s.params, audio, time)
        }
      } catch (err) {
        console.error('Output: shader render failed, falling back to built-in:', err)
        failedRef.current.add(s.shaderId)
        try {
          renderer.render(s.params, audio, time)
        } catch {
          /* builtin failed too — nothing more we can do */
        }
      }
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      off?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [overlay, setOverlay] = useState<OverlayState>({ ...DEFAULT_OVERLAY })
  useEffect(() => {
    const id = window.setInterval(() => setOverlay({ ...overlayRef.current }), 250)
    return () => window.clearInterval(id)
  }, [])

  const canvasH = stateRef.current.canvas?.height ?? 1080
  return (
    <div className="output-wrap">
      <canvas ref={canvasRef} className="output-canvas" />
      <OverlayView overlay={overlay} scale={2 * (canvasH / 1080)} />
    </div>
  )
}

/** Load one deck's shader (null for built-in) + any load error. */
function useActiveShader(shaderId: string, installed: InstalledShaderMeta[]) {
  const [active, setActive] = useState<ActiveShader | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (shaderId === 'builtin') {
      setActive(null)
      setError('')
      return
    }
    const meta = installed.find((m) => m.id === shaderId)
    if (!meta) return // installed list still loading
    if (meta.error) {
      setError(`Shader "${meta.name}" is broken: ${meta.error}`)
      setActive(null)
      return
    }
    if (!hasBridge || !window.btvj) {
      setError('Installed shaders need the Electron app to load from disk.')
      setActive(null)
      return
    }
    let cancelled = false
    void window.btvj
      .shadersLoad(meta.file)
      .then(({ source }) => {
        if (cancelled) return
        const parsed = parseIsf(source, meta.file)
        if (!parsed.ok) {
          setError(`Shader "${meta.name}" failed to parse: ${parsed.error}`)
          setActive(null)
          return
        }
        setError('')
        setActive({ meta, source, parsed: parsed.shader })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(
          `Could not load shader "${meta.name}": ${err instanceof Error ? err.message : err}`,
        )
        setActive(null)
      })
    return () => {
      cancelled = true
    }
  }, [shaderId, installed])
  return { active, error }
}

/* ---------------- Control window ---------------- */

function ControlView() {
  // v0.4: performance view vs Settings screen. Both stay mounted —
  // the Settings screen is a view switch, not an unmount, so the
  // render loop keeps running and the show never stops behind it.
  const [view, setView] = useState<'performance' | 'settings' | 'lab'>('performance')
  const [params, setParams] = useState<Params>(DEFAULT_PARAMS)
  const paramsRef = useRef(params)
  paramsRef.current = params

  const audio = useAudioAnalyser()

  // --- Layers (v0.6): 4 decks A/B/C/D, each with its own pedal chain ---
  const [decks, setDecks] = useState<[DeckConfig, DeckConfig, DeckConfig, DeckConfig]>(loadDecks)
  // --- Custom canvas (v0.6) ---
  const [canvasState, setCanvasState] = useState<CanvasState>(loadCanvas)
  const canvasRef = useRef(canvasState)
  canvasRef.current = canvasState
  const setCanvas = (next: CanvasState) => {
    setCanvasState(next)
    saveCanvas(next)
  }
  // --- Satellite Screens (v0.8): fixed grid over the canvas, each
  // tile streamed as MJPEG to a phone/tablet/laptop on the LAN ---
  const [satellite, setSatelliteState] = useState<SatelliteSettings>(loadSatellite)
  const satelliteRef = useRef(satellite)
  satelliteRef.current = satellite
  const setSatellite = useCallback((next: SatelliteSettings) => {
    setSatelliteState(next)
    saveSatellite(next)
  }, [])
  const [satelliteStatus, setSatelliteStatus] = useState<SatelliteStatus | null>(null)
  const satelliteStatusRef = useRef<SatelliteStatus | null>(null)
  satelliteStatusRef.current = satelliteStatus
  // Encoder scratch: one offscreen 2D canvas reused for every
  // tile, so encoding never allocates per frame.
  const satTileCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const satEncodePendingRef = useRef(false)
  const satNextEncodeRef = useRef(0)
  const satRoundRobinRef = useRef(0)
  const [satCopied, setSatCopied] = useState('')
  const [satError, setSatError] = useState('')
  // --- Transitions (v0.6): per-layer runtime progress, driven in the tick ---
  const transitionsRef = useRef<TransitionRuntime[]>([
    newTransitionRuntime(), newTransitionRuntime(), newTransitionRuntime(), newTransitionRuntime(),
  ])
  const triggerTransition = (i: number) => {
    transitionsRef.current[i] = { progress: 0, elapsed: 0 }
  }
  const triggerAllTransitions = () => {
    for (let i = 0; i < 4; i++) triggerTransition(i)
  }
  // Source signature per layer — a change fires that layer's transition.
  const sourceSigRef = useRef<string[]>(['', '', '', ''])
  const decksRef = useRef(decks)
  decksRef.current = decks
  const compStateRef = useRef(createCompressorState())
  const lastTickRef = useRef(performance.now())
  /** v0.8.1 — master clock (see the tick): integrates dt * speed
   *  so the Speed knob drives the whole mix's animation rate. */
  const masterTimeRef = useRef(0)

  // --- v0.6 Phase 2: animation / FFT / macros (animation.ts) ---
  const [animation, setAnimationState] = useState<AnimationState>(loadAnimation)
  const animationRef = useRef(animation)
  animationRef.current = animation
  const setAnimation = useCallback((next: AnimationState) => {
    setAnimationState(next)
    saveAnimation(next)
  }, [])
  const updateAnimation = useCallback(
    (fn: (a: AnimationState) => AnimationState) => {
      setAnimation(fn(JSON.parse(JSON.stringify(animationRef.current)) as AnimationState))
    },
    [setAnimation],
  )
  // --- v0.6 Phase 2: colour palette (palette.ts) ---
  const [palette, setPaletteState] = useState<PaletteState>(loadPalette)
  const paletteRef = useRef(palette)
  paletteRef.current = palette
  const setPalette = useCallback((next: PaletteState) => {
    setPaletteState(next)
    savePalette(next)
  }, [])
  const paletteBeatRef = useRef(0)
  // --- v0.6 Phase 2: pedal presets + master chain ---
  const [pedalPresets, setPedalPresetsState] = useState<PedalPreset[]>(loadPedalPresets)
  const setPedalPresets = useCallback((next: PedalPreset[]) => {
    setPedalPresetsState(next)
    savePedalPresets(next)
  }, [])
  const [masterPedals, setMasterPedalsState] = useState<PedalInstance[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('btvj.masterPedals') ?? '[]') as unknown
      if (!Array.isArray(raw)) return []
      return raw
        .filter((p): p is PedalInstance => !!p && typeof p === 'object' && typeof (p as PedalInstance).type === 'string')
        .slice(0, 8)
        .map((p) => ({ id: typeof p.id === 'string' ? p.id : newPedal(p.type).id, type: p.type, enabled: p.enabled !== false, wet: typeof p.wet === 'number' ? Math.min(1, Math.max(0, p.wet)) : 1, showMix: (p as PedalInstance).showMix === true, params: validPedalParams(p.type as PedalType, p.params) }))
    } catch {
      return []
    }
  })
  const masterPedalsRef = useRef(masterPedals)
  masterPedalsRef.current = masterPedals
  const setMasterPedals = useCallback((next: PedalInstance[]) => {
    setMasterPedalsState(next)
    try {
      localStorage.setItem('btvj.masterPedals', JSON.stringify(next))
    } catch {
      /* ignore */
    }
  }, [])
  // --- v0.6 Phase 2: lyrics teleprompter (lyrics.ts) ---
  const [lyrics, setLyricsState] = useState<LyricState>(loadLyrics)
  const lyricsRef = useRef(lyrics)
  lyricsRef.current = lyrics
  const setLyrics = useCallback((next: LyricState) => {
    setLyricsState(next)
    saveLyrics(next)
  }, [])
  // --- v0.6 Phase 2: undo (undo.ts) — session-only stack ---
  const undoRef = useRef<UndoStack>(createUndoStack(50))
  const [undoSize, setUndoSize] = useState(0)
  // --- v0.6 Phase 2: cue monitor (preview-before-live) ---
  const [cueLayer, setCueLayer] = useState<number | null>(null)
  const cueLayerRef = useRef(cueLayer)
  cueLayerRef.current = cueLayer
  const cueCanvasRef = useRef<HTMLCanvasElement>(null)
  // --- v0.6 Phase 2: clip durations (for the tape counters) ---
  const [clipDurations, setClipDurations] = useState<[number, number, number, number]>([0, 0, 0, 0])
  const [clipTimes, setClipTimes] = useState<[number, number, number, number]>([0, 0, 0, 0])
  // --- v0.6 Phase 2: eyedropper pick request (preview click) ---
  const eyedropRef = useRef<{ x: number; y: number } | null>(null)
  const [eyedropArmed, setEyedropArmed] = useState(false)
  // --- v0.6 Phase 2: media manager + converter ---
  const [clipStatus, setClipStatus] = useState<Record<number, 'ok' | 'missing' | 'unknown'>>({})
  const [convertState, setConvertState] = useState<{ layer: number; progress: number; status: string } | null>(null)
  const convertAbortRef = useRef<AbortController | null>(null)
  // --- v0.7: gamepad FPS camera (gamepad.ts) ---
  const [gamepadSettings, setGamepadSettingsState] = useState<GamepadSettings>(loadGamepadSettings)
  const gamepadSettingsRef = useRef(gamepadSettings)
  gamepadSettingsRef.current = gamepadSettings
  const setGamepadSettings = useCallback((next: GamepadSettings) => {
    setGamepadSettingsState(next)
    saveGamepadSettings(next)
  }, [])
  /** Connected pads, refreshed ~4 Hz for the Settings panel. */
  const [pads, setPads] = useState<PadInfo[]>([])
  /** Live stick readout for the pad under test (Settings). */
  const [padLive, setPadLive] = useState<PadLive | null>(null)
  /** Bumps the Settings camera readouts (they read decksRef). */
  const [padUiTick, setPadUiTick] = useState(0)
  /** FPS keys held down (keyboard camera path). */
  const fpsKeysRef = useRef<Set<string>>(new Set())
  /** Mouse-look drag on the preview (yaw/pitch for the focus deck). */
  const mouseLookRef = useRef<{ x: number; y: number } | null>(null)
  /** Throttled camera persist (cameras move every frame; the save
   *  only needs to land about once a second, plus on reset). */
  const camDirtyRef = useRef(false)
  const lastCamSaveRef = useRef(0)
  // --- v0.6 Phase 2: second output display picker ---
  const [output2DisplayId, setOutput2DisplayId] = useState<number | ''>('')
  // --- v0.6 Phase 2: library browser preview (render on selection) ---
  const [libPreviewId, setLibPreviewId] = useState<string | null>(null)

  const persistDecks = useCallback((next: [DeckConfig, DeckConfig, DeckConfig, DeckConfig]) => {
    setDecks(next)
    saveDecks(next)
  }, [])

  const updateDeck = useCallback(
    (i: number, patch: Partial<DeckConfig>) => {
      const next = [...decksRef.current] as [DeckConfig, DeckConfig, DeckConfig, DeckConfig]
      next[i] = { ...next[i], ...patch }
      persistDecks(next)
    },
    [persistDecks],
  )
  const updateDeckRef = useRef(updateDeck)
  updateDeckRef.current = updateDeck

  const updateDeckPedal = useCallback(
    (
      deckIndex: number,
      id: string,
      patch: Partial<PedalInstance> | ((p: PedalInstance) => PedalInstance),
    ) => {
      const next = [...decksRef.current] as [DeckConfig, DeckConfig, DeckConfig, DeckConfig]
      next[deckIndex] = {
        ...next[deckIndex],
        pedals: next[deckIndex].pedals.map((p) =>
          p.id === id ? (typeof patch === 'function' ? patch(p) : { ...p, ...patch }) : p,
        ),
      }
      persistDecks(next)
    },
    [persistDecks],
  )

  const setDeckPedalParam = useCallback(
    (deckIndex: number, id: string, key: string, value: number) => {
      updateDeckPedal(deckIndex, id, (p) => {
        // v0.8.1: never write a param the pedal no longer has — a
        // stale MIDI binding for a removed knob (compressor attack,
        // mask invert) must stay dead, not resurrect the param.
        const def = PEDAL_DEFS.find((d) => d.type === p.type)
        if (!def?.knobs.some((k) => k.key === key)) return p
        return {
          ...p,
          params: { ...p.params, [key]: value },
        }
      })
    },
    [updateDeckPedal],
  )

  const failedShaderRef = useRef(new Set<string>())

  const setDeckShader = useCallback(
    (i: number, id: string) => {
      failedShaderRef.current.delete(id)
      updateDeck(i, { shaderId: id, kind: 'shader' })
    },
    [updateDeck],
  )

  // --- Crossfader, overlay, scenes, tempo, video, recording ---
  const [crossfade, setCrossfadeState] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('btvj.crossfade') ?? '0')
      return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0
    } catch {
      return 0
    }
  })
  const crossfadeRef = useRef(crossfade)
  crossfadeRef.current = crossfade
  const setCrossfade = useCallback((v: number) => {
    const next = Math.min(1, Math.max(0, v))
    setCrossfadeState(next)
    try {
      localStorage.setItem('btvj.crossfade', String(next))
    } catch {
      /* ignore */
    }
  }, [])

  const [overlay, setOverlayState] = useState<OverlayState>(loadOverlay)
  const overlayRef = useRef(overlay)
  overlayRef.current = overlay
  const setOverlay = useCallback((next: OverlayState) => {
    setOverlayState(next)
    saveOverlay(next)
  }, [])

  // --- Projection mapping (v0.5) ---
  const [mapping, setMappingState] = useState<MappingState>(loadMapping)
  const mappingRef = useRef(mapping)
  mappingRef.current = mapping
  const setMapping = useCallback((next: MappingState) => {
    setMappingState(next)
    saveMapping(next)
  }, [])
  const updateMapping = useCallback(
    (fn: (m: MappingState) => MappingState) => {
      setMapping(fn(JSON.parse(JSON.stringify(mappingRef.current)) as MappingState))
    },
    [setMapping],
  )
  const selectedSurface: MapSurface | null =
    mapping.surfaces.find((s) => s.id === mapping.selectedId) ?? mapping.surfaces[0] ?? null
  const updateSelectedSurface = useCallback(
    (patch: Partial<MapSurface> | ((s: MapSurface) => MapSurface)) => {
      updateMapping((m) => ({
        ...m,
        surfaces: m.surfaces.map((s) =>
          s.id === m.selectedId
            ? typeof patch === 'function'
              ? patch(s)
              : { ...s, ...patch }
            : s,
        ),
      }))
    },
    [updateMapping],
  )
  const [tapes, setTapes] = useState<MapTape[]>(loadTapes)
  const [tapeName, setTapeName] = useState('')

  // --- v0.6 Phase 2: undo (gap 15) ---
  const pushUndo = useCallback(() => {
    undoRef.current.push({
      decks: JSON.parse(JSON.stringify(decksRef.current)),
      params: { ...paramsRef.current },
      crossfade: crossfadeRef.current,
      overlay: { ...overlayRef.current },
      mapping: JSON.parse(JSON.stringify(mappingRef.current)),
      masterPedals: JSON.parse(JSON.stringify(masterPedalsRef.current)),
    })
    setUndoSize(undoRef.current.size)
  }, [])
  const doUndo = useCallback(() => {
    const snap = undoRef.current.pop()
    setUndoSize(undoRef.current.size)
    if (!snap) return
    if (Array.isArray(snap.decks) && (snap.decks as unknown[]).length === 4) {
      persistDecks(JSON.parse(JSON.stringify(snap.decks)) as [DeckConfig, DeckConfig, DeckConfig, DeckConfig])
    }
    if (snap.params && typeof snap.params === 'object') setParams({ ...(snap.params as Params) })
    if (typeof snap.crossfade === 'number') setCrossfade(snap.crossfade)
    if (snap.overlay && typeof snap.overlay === 'object') setOverlay({ ...(snap.overlay as OverlayState) })
    if (snap.mapping && typeof snap.mapping === 'object') {
      setMapping(JSON.parse(JSON.stringify(snap.mapping)) as MappingState)
    }
    if (Array.isArray(snap.masterPedals)) {
      setMasterPedals(JSON.parse(JSON.stringify(snap.masterPedals)) as PedalInstance[])
    }
    triggerAllTransitions()
  }, [persistDecks, setCrossfade, setOverlay, setMapping, setMasterPedals])
  /** Map mode: the wireframe + corner handles over the preview. */
  const [mapMode, setMapMode] = useState(false)
  /** Selected corner of the selected surface: 0 TL, 1 TR, 2 BR, 3 BL. */
  const [selectedCorner, setSelectedCorner] = useState(0)
  /** Panel-grid helper spec (v0.6): LED panel size + layout. */
  const [panelSpec, setPanelSpec] = useState({
    panelW: 128, panelH: 128, across: 7, down: 6, gap: 0, dead: '',
  })
  /** Polygon mode: clicking the preview adds a point to the mask. */
  const [polyAddMode, setPolyAddMode] = useState(false)

  const [scenes, setScenes] = useState<Scene[]>(loadScenes)
  const scenesRef = useRef(scenes)
  scenesRef.current = scenes
  const [activeSceneId, setActiveSceneId] = useState<string | null>(null)
  const [sceneName, setSceneName] = useState('')
  const [autopilot, setAutopilot] = useState(false)
  const [autopilotBars, setAutopilotBars] = useState(4)
  const tempo = useTapTempo()
  const video = useVideoSources()
  const mixCanvasRef = useRef<HTMLCanvasElement>(null)
  const previewDeckRef = useRef<HTMLDivElement>(null)
  const recorder = useRecorder(() => mixCanvasRef.current)

  // --- Installed shaders / ISF values (shared by both decks) ---
  const [installed, setInstalled] = useState<InstalledShaderMeta[]>([])
  const [isfValues, setIsfValues] = useState<Record<string, Record<string, IsfValue>>>(
    loadShaderValues,
  )
  const [shadersDir, setShadersDir] = useState('')
  const isfValuesRef = useRef(isfValues)
  isfValuesRef.current = isfValues

  const setIsfValue = useCallback(
    (sid: string, name: string, value: IsfValue) => {
      setIsfValues((prev) => {
        const next = { ...prev, [sid]: { ...(prev[sid] ?? {}), [name]: value } }
        try {
          localStorage.setItem(SHADER_VALUES_KEY, JSON.stringify(next))
        } catch {
          /* storage unavailable */
        }
        return next
      })
    },
    [],
  )

  const fireScene = useCallback(
    (scene: Scene) => {
      pushUndo()
      // Deep-copy so the live decks never share pedal objects with
      // the stored snapshot.
      const copy = JSON.parse(JSON.stringify(scene.decks)) as [DeckConfig, DeckConfig, DeckConfig, DeckConfig]
      persistDecks(copy)
      triggerAllTransitions()
      setParams({ ...scene.params })
      setCrossfade(scene.crossfade)
      setIsfValues((prev) => {
        const next = { ...prev, ...scene.isfValues }
        try {
          localStorage.setItem(SHADER_VALUES_KEY, JSON.stringify(next))
        } catch {
          /* ignore */
        }
        return next
      })
      setOverlay({ ...scene.overlay })
      // v0.5: the scene's mapping + mask set comes back with the look.
      if (scene.mapping) {
        setMapping(JSON.parse(JSON.stringify(scene.mapping)) as MappingState)
      }
      setActiveSceneId(scene.id)
    },
    [persistDecks, setCrossfade, setOverlay, setMapping, pushUndo],
  )

  const fireNextScene = useCallback(() => {
    const list = scenesRef.current
    if (list.length === 0) return
    const idx = list.findIndex((s) => s.id === activeSceneId)
    fireScene(list[(idx + 1) % list.length])
  }, [activeSceneId, fireScene])

  const firePrevScene = useCallback(() => {
    const list = scenesRef.current
    if (list.length === 0) return
    const idx = list.findIndex((s) => s.id === activeSceneId)
    fireScene(list[(idx - 1 + list.length) % list.length])
  }, [activeSceneId, fireScene])

  const saveScene = useCallback(() => {
    const name = sceneName.trim() || `Scene ${scenesRef.current.length + 1}`
    const scene: Scene = {
      id: newSceneId(),
      name,
      decks: JSON.parse(JSON.stringify(decksRef.current)) as [DeckConfig, DeckConfig, DeckConfig, DeckConfig],
      params: { ...paramsRef.current },
      crossfade: crossfadeRef.current,
      isfValues: JSON.parse(JSON.stringify(isfValuesRef.current)) as Record<
        string,
        Record<string, IsfValue>
      >,
      overlay: { ...overlayRef.current },
      mapping: JSON.parse(JSON.stringify(mappingRef.current)) as MappingState,
    }
    const next = [...scenesRef.current, scene]
    setScenes(next)
    saveScenes(next)
    setActiveSceneId(scene.id)
    setSceneName('')
  }, [sceneName])

  const installedRef = useRef(installed)
  installedRef.current = installed

  // MIDI targets:
  //   built-in params by key ("speed"...)
  //   "crossfade" — the A/B fader
  //   "scene:next" / "scene:prev" / "scene:<id>" — fire a scene
  //   "overlay:toggle" — show/hide the text overlay
  //   "pedal:<pedalId>:<param>" — any deck's pedals
  //   "isf:<shaderId>:<input>" — ISF inputs
  // Scene/overlay targets fire on a hit (CC > 0.5, or any note-on).
  const fireMidiTarget = useCallback(
    (target: string, normalised: number) => {
      if (target === 'crossfade') {
        setCrossfade(normalised)
        return true
      }
      if (target === 'overlay:toggle') {
        if (normalised > 0.5) {
          setOverlay({ ...overlayRef.current, visible: !overlayRef.current.visible })
        }
        return true
      }
      if (target === 'scene:next') {
        if (normalised > 0.5) fireNextScene()
        return true
      }
      if (target === 'scene:prev') {
        if (normalised > 0.5) firePrevScene()
        return true
      }
      if (target.startsWith('scene:')) {
        if (normalised > 0.5) {
          const scene = scenesRef.current.find((s) => s.id === target.slice('scene:'.length))
          if (scene) fireScene(scene)
        }
        return true
      }
      // v0.5 mapping: note/CC hits select a corner of the selected
      // surface (map:select:0..3 = TL/TR/BR/BL).
      if (target.startsWith('map:select:')) {
        if (normalised > 0.5) {
          const n = Number(target.slice('map:select:'.length))
          if (Number.isFinite(n) && n >= 0 && n <= 3) setSelectedCorner(n)
        }
        return true
      }
      // v0.6 Phase 2: per-layer transition fire — "transition:0"
      // … "transition:3" or "transition:A" … "transition:D".
      if (target.startsWith('transition:')) {
        if (normalised > 0.5) {
          const raw = target.slice('transition:'.length).toUpperCase()
          const idx = 'ABCD'.includes(raw)
            ? 'ABCD'.indexOf(raw)
            : Number(raw)
          if (Number.isFinite(idx) && idx >= 0 && idx <= 3) triggerTransition(idx)
        }
        return true
      }
      return false
    },
    [setCrossfade, setOverlay, fireNextScene, firePrevScene, fireScene],
  )

  const onMidiCc = useCallback(
    (target: string, normalised: number) => {
      if (fireMidiTarget(target, normalised)) return
      // v0.6 Phase 2: macro dials — "macro:0" … "macro:3".
      if (target.startsWith('macro:')) {
        const i = Number(target.slice('macro:'.length))
        if (Number.isFinite(i) && i >= 0 && i <= 3) {
          updateAnimation((a) => ({
            ...a,
            macros: a.macros.map((m, j) => (j === i ? { ...m, value: normalised } : m)),
          }))
        }
        return
      }
      // v0.8.3: layer level — "layer:0:opacity" … "layer:3:opacity".
      if (target.startsWith('layer:')) {
        const i = Number(target.split(':')[1])
        if (Number.isFinite(i) && i >= 0 && i <= 3) updateDeck(i, { opacity: normalised })
        return
      }
      // v0.5 mapping knobs: pull the selected corner live (warp),
      // or set the selected surface's beat-warp / wobble amounts.
      if (target === 'map:warp') {
        const m = mappingRef.current
        const sel = m.surfaces.find((s) => s.id === m.selectedId) ?? m.surfaces[0]
        if (!sel) return
        // Pull the selected corner along its diagonal from the
        // centroid: 0.5 = the pinned position, 0/1 = pulled in/out.
        const cx = sel.corners.reduce((a, c) => a + c.x, 0) / 4
        const cy = sel.corners.reduce((a, c) => a + c.y, 0) / 4
        const c = sel.corners[selectedCorner]
        const k = (normalised - 0.5) * 0.2
        const next = { ...c, x: Math.min(1, Math.max(0, cx + (c.x - cx) * (1 + k))), y: Math.min(1, Math.max(0, cy + (c.y - cy) * (1 + k))) }
        updateMapping((mm) => ({
          ...mm,
          surfaces: mm.surfaces.map((s) =>
            s.id === sel.id
              ? { ...s, corners: s.corners.map((cc, i) => (i === selectedCorner ? next : cc)) as MapSurface['corners'] }
              : s,
          ),
        }))
        return
      }
      if (target === 'map:beatwarp' || target === 'map:wobble') {
        updateMapping((mm) => ({
          ...mm,
          surfaces: mm.surfaces.map((s) =>
            s.id === mm.selectedId
              ? { ...s, [target === 'map:beatwarp' ? 'beatWarp' : 'wobble']: normalised }
              : s,
          ),
        }))
        return
      }
      const def = PARAM_DEFS.find((d) => d.key === target)
      if (def) {
        const value = def.min + normalised * (def.max - def.min)
        setParams((prev) => ({ ...prev, [def.key]: value }))
        return
      }
      if (target.startsWith('pedal:')) {
        const [, id, key] = target.split(':')
        if (!id || !key) return
        // v0.8.3: the Mix knob — "pedal:<id>:mix" drives wet/dry.
        const applyPedalTarget = (
          pedal: PedalInstance,
          apply: (patch: Partial<PedalInstance>) => void,
        ) => {
          if (key === 'mix') {
            apply({ wet: normalised })
            return
          }
          const def = PEDAL_DEFS.find((d) => d.type === pedal.type)
          const knob = def?.knobs.find((k) => k.key === key)
          if (!knob) return
          apply({ params: { ...pedal.params, [key]: knob.min + normalised * (knob.max - knob.min) } })
        }
        // Pedal ids are unique across decks — find which deck owns it.
        const deckIndex = decksRef.current.findIndex((d) =>
          d.pedals.some((p) => p.id === id),
        )
        if (deckIndex >= 0) {
          const pedal = decksRef.current[deckIndex].pedals.find((p) => p.id === id)
          if (!pedal) return
          applyPedalTarget(pedal, (patch) => updateDeckPedal(deckIndex, id, patch))
          return
        }
        // v0.8.3: the FX Lab master chain isn't in decks — its pedals
        // live in masterPedalsRef; the same targets apply there.
        const master = masterPedalsRef.current.find((p) => p.id === id)
        if (!master) return
        applyPedalTarget(master, (patch) =>
          setMasterPedals(masterPedalsRef.current.map((p) => (p.id === id ? { ...p, ...patch } : p))),
        )
        return
      }
      if (target.startsWith('isf:')) {
        const [, sid, name] = target.split(':')
        if (!sid || !name) return
        const meta = installedRef.current.find((m) => m.id === sid)
        const input = meta?.inputs.find((i) => i.name === name)
        if (!input || (input.type !== 'float' && input.type !== 'long')) return
        const min = input.min ?? 0
        const max = input.max ?? 1
        setIsfValue(sid, name, min + normalised * (max - min))
      }
    },
    [fireMidiTarget, setIsfValue, updateDeck, updateDeckPedal, setDeckPedalParam, setMasterPedals, updateMapping, selectedCorner, updateAnimation],
  )

  // Note-on fires the same scene/overlay targets at full value.
  const onMidiNote = useCallback(
    (target: string, _velocity: number) => {
      fireMidiTarget(target, 1)
    },
    [fireMidiTarget],
  )
  const midi = useMidi(onMidiCc, onMidiNote)

  // v0.8.3: global MIDI Learn — one LEARN button in the header.
  // learnMode = waiting for the user to click a control; a set
  // learnTarget = a control is armed, waiting for a MIDI knob/pad.
  const [learnMode, setLearnMode] = useState(false)
  const prevLearnTargetRef = useRef<string | null>(null)
  useEffect(() => {
    const prev = prevLearnTargetRef.current
    prevLearnTargetRef.current = midi.learnTarget
    // A bind completes when the target clears (midi.ts clears it on
    // the CC / note that binds) — one bind per Learn press, then out.
    if (learnMode && prev !== null && midi.learnTarget === null) setLearnMode(false)
  }, [midi.learnTarget, learnMode])
  const toggleLearnMode = () => {
    if (learnMode) {
      setLearnMode(false)
      midi.setLearnTarget(null)
    } else {
      setLearnMode(true)
    }
  }
  /** Human label for the armed target, for the header hint line. */
  const learnTargetLabel = (target: string): string => {
    const r = resolveTarget(target, decks, installed)
    if (r) return r.label
    if (target.startsWith('pedal:')) {
      const [, id, key] = target.split(':')
      if (key === 'mix') {
        for (const d of decks) {
          const p = d.pedals.find((x) => x.id === id)
          if (p) {
            const def = PEDAL_DEFS.find((x) => x.type === p.type)
            return `${def?.label ?? p.type} Mix`
          }
        }
        return 'Pedal Mix'
      }
    }
    if (target.startsWith('macro:')) {
      const i = Number(target.slice('macro:'.length))
      const name = animation.macros[i]?.name
      return name ? `Macro ${i + 1} (${name})` : `Macro ${i + 1}`
    }
    if (target === 'overlay:toggle') return 'Text overlay toggle'
    if (target === 'scene:next') return 'Next scene'
    if (target === 'scene:prev') return 'Previous scene'
    if (target.startsWith('scene:')) {
      const s = scenes.find((x) => x.id === target.slice('scene:'.length))
      return s ? `Scene "${s.name}"` : 'Scene'
    }
    if (target === 'map:warp') return 'Map warp (selected corner)'
    if (target.startsWith('map:select:')) {
      return `Map corner ${['top-left', 'top-right', 'bottom-right', 'bottom-left'][Number(target.slice('map:select:'.length))] ?? ''}`
    }
    if (target.startsWith('transition:')) return `Layer ${target.slice('transition:'.length).toUpperCase()} transition`
    return target
  }

  const [displays, setDisplays] = useState<DisplayInfo[]>([])
  const [outputDisplayId, setOutputDisplayId] = useState<number | ''>('')
  const [outputState, setOutputState] = useState<OutputState | null>(null)
  const [output2State, setOutput2State] = useState<OutputState | null>(null)
  const [syphonOn, setSyphonOn] = useState(false)
  const [ndiStatus, setNdiStatus] = useState('')
  const [ndiOn, setNdiOn] = useState(false)

  // --- Ghost Arcade library ---
  const [catalog, setCatalog] = useState<CatalogEntry[]>([])
  const [catalogStatus, setCatalogStatus] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle')
  const [catalogError, setCatalogError] = useState('')
  const [libSearch, setLibSearch] = useState('')
  const [libCategory, setLibCategory] = useState('All')
  const [libVisible, setLibVisible] = useState(60)
  const [installingFile, setInstallingFile] = useState<string | null>(null)
  const [libStatus, setLibStatus] = useState('')

  const refreshInstalled = useCallback(async () => {
    if (!hasBridge || !window.btvj) return
    try {
      setInstalled(await window.btvj.shadersList())
    } catch (err) {
      console.error('Failed to list installed shaders:', err)
    }
  }, [])

  const loadCatalog = useCallback(async () => {
    setCatalogStatus('loading')
    setCatalogError('')
    const res = await fetchCatalog()
    if (res.ok) {
      setCatalog(res.entries)
      setCatalogStatus('ok')
    } else {
      setCatalogStatus('error')
      setCatalogError(res.error)
    }
  }, [])

  // Load displays, output state, installed shaders, catalog (Electron
  // only for the first three; the catalog works in a plain browser too).
  useEffect(() => {
    const btvj = window.btvj
    if (hasBridge && btvj) {
      void btvj.getDisplays().then((d) => {
        setDisplays(d)
        const ext = d.find((x) => !x.primary)
        setOutputDisplayId(ext?.id ?? d[0]?.id ?? '')
      })
      void btvj.getOutputState().then(setOutputState)
      void btvj.shadersDir().then(setShadersDir).catch(() => undefined)
      void refreshInstalled()
    }
    void loadCatalog()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // v0.8 Satellite Screens: poll the server status (~1 Hz) so the
  // panel and the header indicator stay live. Cheap IPC, and the
  // render loop reads the ref — never the state — so polling can
  // never stall a frame.
  useEffect(() => {
    if (!hasBridge || !window.btvj) return
    const btvj = window.btvj
    void btvj.satelliteStatus().then(setSatelliteStatus).catch(() => undefined)
    const id = window.setInterval(() => {
      void btvj.satelliteStatus().then(setSatelliteStatus).catch(() => undefined)
    }, 1000)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // v0.8 Satellite Screens: start / stop the built-in LAN server.
  // A grid change while running just reconfigures the tile count
  // (same port); a port change restarts it. Failures (e.g. port
  // busy) surface in the status line, never as a crash.
  const startSatellite = async (settings: SatelliteSettings) => {
    const btvj = window.btvj
    if (!hasBridge || !btvj) return
    try {
      setSatelliteStatus(await btvj.satelliteStart({ port: settings.port, tileCount: tileCount(settings) }))
      setSatError('')
    } catch (err) {
      setSatelliteStatus((prev) => ({
        ...(prev ?? { running: false, port: settings.port, lanIp: '', tileCount: tileCount(settings), clients: {}, totalClients: 0 }),
        running: false,
        port: settings.port,
      }))
      setSatError(`Could not start the server on port ${settings.port} — is something else already using it?`)
      console.error('Satellite server failed to start:', err)
    }
  }
  const stopSatellite = async () => {
    const btvj = window.btvj
    if (!hasBridge || !btvj) return
    try {
      setSatelliteStatus(await btvj.satelliteStop())
    } catch (err) {
      console.error('Satellite server failed to stop:', err)
    }
  }

  // Resolve each layer's shader id to a loaded shader (or an error).
  const activeA = useActiveShader(decks[0].shaderId, installed)
  const activeB = useActiveShader(decks[1].shaderId, installed)
  const activeC = useActiveShader(decks[2].shaderId, installed)
  const activeD = useActiveShader(decks[3].shaderId, installed)
  const activeShaders = [activeA, activeB, activeC, activeD] as const
  const activeShadersRef = useRef(activeShaders)
  activeShadersRef.current = activeShaders
  const tempoRef = useRef(tempo)
  tempoRef.current = tempo

  // Seed ISF input defaults when a layer's shader first loads.
  useEffect(() => {
    for (const { active } of [activeA, activeB, activeC, activeD]) {
      if (!active) continue
      setIsfValues((prev) => {
        if (prev[active.parsed.id]) return prev
        const next = { ...prev, [active.parsed.id]: isfDefaults(active.parsed) }
        try {
          localStorage.setItem(SHADER_VALUES_KEY, JSON.stringify(next))
        } catch {
          /* ignore */
        }
        return next
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeA.active, activeB.active, activeC.active, activeD.active])

  const deckCanvasRefs = [
    useRef<HTMLCanvasElement>(null),
    useRef<HTMLCanvasElement>(null),
    useRef<HTMLCanvasElement>(null),
    useRef<HTMLCanvasElement>(null),
  ]
  const startRef = useRef(performance.now())
  const lastSentShaderRef = useRef<[string, string]>(['builtin', 'builtin'])
  const lastAutoRef = useRef(Date.now())

  // Keep each deck's video element in line with its config
  // (clip file, camera start/stop, play/pause).
  useEffect(() => {
    decks.forEach((deck, i) => {
      void video.applyDeck(i, deck)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decks])

  // Autopilot: advance through the cue list every N bars at the tap
  // BPM (or N × 4 s when no BPM is set). Off by default.
  useEffect(() => {
    if (!autopilot) return
    lastAutoRef.current = Date.now()
    const id = window.setInterval(() => {
      const list = scenesRef.current
      if (list.length === 0) return
      const intervalSec = tempo.secondsPerBar
        ? tempo.secondsPerBar * autopilotBars
        : autopilotBars * 4
      if (Date.now() - lastAutoRef.current >= intervalSec * 1000) {
        lastAutoRef.current = Date.now()
        fireNextScene()
      }
    }, 500)
    return () => window.clearInterval(id)
  }, [autopilot, autopilotBars, tempo.secondsPerBar, fireNextScene])

  // v0.5 mapping: arrow keys nudge the selected corner while Map
  // mode is on (Shift = coarse). Ignored while typing in a field.
  useEffect(() => {
    if (!mapMode) return
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
      ) {
        return
      }
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
      e.preventDefault()
      const step = e.shiftKey ? 0.01 : 0.002
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
      updateMapping((m) => ({
        ...m,
        surfaces: m.surfaces.map((s) =>
          s.id === m.selectedId
            ? {
                ...s,
                corners: s.corners.map((c, i) =>
                  i === selectedCorner
                    ? { x: Math.min(1, Math.max(0, c.x + dx)), y: Math.min(1, Math.max(0, c.y + dy)) }
                    : c,
                ) as MapSurface['corners'],
              }
            : s,
        ),
      }))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mapMode, selectedCorner, updateMapping])

  // Preview render loop: deck thumbnails + mix preview, relay state
  // to the output window every frame.
  useEffect(() => {
    const mixCanvas = mixCanvasRef.current
    const deckCanvases = [
      deckCanvasRefs[0].current,
      deckCanvasRefs[1].current,
      deckCanvasRefs[2].current,
      deckCanvasRefs[3].current,
    ]
    if (!mixCanvas || !deckCanvases[0] || !deckCanvases[1] || !deckCanvases[2] || !deckCanvases[3]) return
    let mixRenderer: VisualRenderer
    let deckRenderers: VisualRenderer[]
    let cueRenderer: VisualRenderer | null = null
    try {
      mixRenderer = new VisualRenderer(mixCanvas)
      deckRenderers = deckCanvases.map((c) => new VisualRenderer(c!))
      // v0.6 Phase 2: cue monitor canvas (in the FX Lab view — it
      // stays mounted but hidden, so the renderer can be created
      // once here like the thumbnails).
      if (cueCanvasRef.current) {
        try {
          cueRenderer = new VisualRenderer(cueCanvasRef.current)
        } catch {
          cueRenderer = null
        }
      }
    } catch (err) {
      console.error(err)
      return
    }
    let raf = 0
    let frame = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      frame += 1
      const now = performance.now()
      const dt = Math.min(0.1, (now - lastTickRef.current) / 1000)
      lastTickRef.current = now
      // Wall time: animation LFOs and the tap clock still run on
      // this. The time the layers render with is the master clock
      // (defined below, once the Speed knob is known) — v0.8.1.
      const wallTime = (now - startRef.current) / 1000
      const raw = audio.levelsRef.current
      // JS-side compressor: envelope follower on the audio levels,
      // before they reach any shader (see pedals.ts). The GLSL
      // compressor stage handles the picture's luminance. Any deck's
      // enabled compressor counts.
      const compPedal = decksRef.current
        .flatMap((d) => d.pedals)
        .find((p) => p.type === 'compressor' && p.enabled)
      const compressed = compPedal
        ? applyCompressorToLevels(raw, compPedal, compStateRef.current, dt)
        : raw
      // Tap BPM overrides the audio beat when the tap clock is on.
      const t = tempoRef.current
      const aud: AudioLevels =
        t.source === 'tap' ? { ...compressed, beat: t.tapBeat(now) } : compressed
      const secondsPerBeat = t.bpm ? 60 / t.bpm : null
      // v0.6 Phase 2 — clip transport: in/out, play modes, Beat Loop.
      decksRef.current.forEach((deck, i) => {
        if (deck.kind !== 'clip') return
        const done = video.tickTransport(i, deck, secondsPerBeat, dt)
        if (done === 'once-done') updateDeckRef.current(i, { playing: false })
      })
      // v0.7 — gamepad FPS camera: poll each patched pad every
      // frame and fly that deck's camera. Cameras live on the
      // decks (decksRef), so the preview, thumbnails, cue monitor
      // and the output window all see the same flown visual —
      // the camera state is relayed in VisualState with the deck.
      // The save is throttled (~1 Hz) because cameras move
      // every frame; a reset saves immediately.
      {
        const gs = gamepadSettingsRef.current
        let hueDelta = 0
        let hueChanged = false
        gs.decks.forEach((dg, i) => {
          if (dg.padIndex === null) return
          const input = readPadInput(dg.padIndex, dg)
          if (input.resetPressed) {
            decksRef.current[i] = { ...decksRef.current[i], camera: { ...DEFAULT_CAMERA } }
            camDirtyRef.current = true
          } else {
            const cur = decksRef.current[i].camera
            const next = stepCamera(cur, input, dt, dg.sensitivity)
            if (next.x !== cur.x || next.y !== cur.y || next.zoom !== cur.zoom || next.rot !== cur.rot) {
              decksRef.current[i] = { ...decksRef.current[i], camera: next }
              camDirtyRef.current = true
            }
          }
          if (input.hueDownPressed) { hueDelta -= 0.05; hueChanged = true }
          if (input.hueUpPressed) { hueDelta += 0.05; hueChanged = true }
        })
        if (hueChanged) {
          setParams((prev) => ({ ...prev, hue: (((prev.hue + hueDelta) % 1) + 1) % 1 }))
        }
        // Keyboard + mouse-look drive the focus deck (WASD move,
        // Q/E + arrows look, Shift = precision, R resets).
        if (fpsKeysRef.current.size > 0) {
          const fi = gs.focusDeck
          const input = keysToInputWithYaw(fpsKeysRef.current)
          const cur = decksRef.current[fi].camera
          const next = stepCamera(cur, input, dt, 1)
          if (next.x !== cur.x || next.y !== cur.y || next.zoom !== cur.zoom || next.rot !== cur.rot) {
            decksRef.current[fi] = { ...decksRef.current[fi], camera: next }
            camDirtyRef.current = true
          }
        }
        if (camDirtyRef.current && now - lastCamSaveRef.current > 1000) {
          lastCamSaveRef.current = now
          camDirtyRef.current = false
          saveDecks(decksRef.current)
        }
      }
      // v0.6 Phase 2 — palette cycles on the beat (rising edge).
      const pal = paletteRef.current
      if (pal.cycleOnBeat && pal.colours.length > 1) {
        const beat = aud.beat
        if (beat > 0.7 && paletteBeatRef.current <= 0.7) {
          setPalette({ ...pal, current: (pal.current + 1) % pal.colours.length })
        }
        paletteBeatRef.current = beat
      }
      // v0.6 Phase 2 — per-frame animation / FFT / macro / clip
      // position overrides (animation.ts). These override the base
      // values for this frame only; the knobs never move.
      const clipProgress: [number, number, number, number] = [0, 0, 0, 0]
      decksRef.current.forEach((deck, i) => {
        if (deck.kind !== 'clip') return
        const d = video.videoDuration(i)
        if (d > 0) clipProgress[i] = Math.min(1, video.videoTime(i) / d)
      })
      const baseNorm = (target: string): number => {
        const range = resolveTarget(target, decksRef.current, installedRef.current)
        if (!range) return 0
        let value = 0
        if (target.startsWith('param:')) {
          value = paramsRef.current[target.slice('param:'.length) as ParamKey] ?? 0
        } else if (target === 'crossfade') {
          value = crossfadeRef.current
        } else if (target.startsWith('layer:')) {
          const i = Number(target.split(':')[1])
          value = decksRef.current[i]?.opacity ?? 0
        } else if (target.startsWith('pedal:')) {
          const [, id, key] = target.split(':')
          const pedal = decksRef.current.flatMap((d) => d.pedals).find((p) => p.id === id)
          value = key === 'mix' ? (pedal?.wet ?? 1) : (pedal?.params[key] ?? 0)
        } else if (target.startsWith('isf:')) {
          const [, sid, name] = target.split(':')
          const v = isfValuesRef.current[sid]?.[name]
          value = typeof v === 'number' ? v : 0
        }
        return range.max === range.min ? 0 : Math.min(1, Math.max(0, (value - range.min) / (range.max - range.min)))
      }
      const overrides = computeFrameOverrides(
        animationRef.current,
        decksRef.current,
        installedRef.current,
        { time: wallTime, secondsPerBeat, audio: aud, clipProgress, baseNorm },
      )
      // Palette drives hue (after animation — the palette wins).
      if (pal.drivesHue && pal.colours.length > 0) {
        overrides.params.hue = hexToHue(pal.colours[pal.current] ?? pal.colours[0])
      }
      const p: Params = { ...paramsRef.current, ...overrides.params }
      // v0.8.1 — global mixer, part 1: Speed is a master clock.
      // It integrates dt * speed into master time, which is the
      // time every layer renders with from here down (shaders,
      // generators, ISF, pedals, wobble) — so Speed now drives the
      // whole mix, not just the kaleidoscope. The clock only ever
      // moves forward, so turning the knob never jumps the
      // picture; Speed 0 freezes the animation.
      masterTimeRef.current += dt * p.speed
      const time = masterTimeRef.current
      // v0.8.1 — global mixer, part 2: Speed also sets clip
      // playback rate (clips are muted, so there is no pitch to
      // worry about). Cameras are live and shader/generator
      // sources take the clock, so clips are the only source that
      // needs this. Clamped to 0.25x so Speed 0 slows the clip
      // instead of pausing it.
      decksRef.current.forEach((deck, i) => {
        if (deck.kind !== 'clip') return
        const el = video.getVideo(i)
        if (!el) return
        const rate = Math.min(3, Math.max(0.25, p.speed))
        if (Math.abs(el.playbackRate - rate) > 0.01) el.playbackRate = rate
      })
      const eff: Params = {
        speed: p.speed,
        hue: (p.hue + aud.treble * 0.25) % 1,
        scale: p.scale * (1 + aud.bass * 0.45),
        brightness: Math.min(1.5, p.brightness * (0.55 + aud.level * 0.9)),
        strobe: p.strobe,
      }
      const effCrossfade = overrides.crossfade ?? crossfadeRef.current
      // Lyrics: the current line IS the overlay while enabled.
      const lyr = lyricsRef.current
      const effOverlay: OverlayState =
        lyr.enabled && lyr.lines.length > 0
          ? { ...overlayRef.current, text: lyr.lines[lyr.index] ?? '', visible: true }
          : overlayRef.current
      // v0.6: the mix renderer renders at canvas size, not UI size.
      mixRenderer.setCanvasState(canvasRef.current)
      // Step transitions + fire them when a layer's source changes.
      decksRef.current.forEach((deck, i) => {
        const sig = `${deck.kind}:${deck.shaderId}:${deck.generatorId}:${deck.clipPath ?? ''}`
        if (sourceSigRef.current[i] && sourceSigRef.current[i] !== sig) triggerTransition(i)
        sourceSigRef.current[i] = sig
        transitionsRef.current[i] = stepTransition(
          transitionsRef.current[i],
          dt,
          deck.transitionParams.duration,
        )
      })
      const deckInputs: DeckRenderInput[] = decksRef.current.map((deck, i) => {
        const slot = i
        const active = activeShadersRef.current[i]?.active ?? null
        const failed = active ? failedShaderRef.current.has(active.parsed.id) : false
        // v0.6 Phase 2: per-frame animation overrides on pedals +
        // ISF inputs (frame-only copies — the stored values never move).
        const effPedals = deck.pedals.map((pd) => {
          const ov = overrides.pedalParams[pd.id]
          if (!ov) return pd
          return { ...pd, params: { ...pd.params, ...ov } }
        })
        const effValues = active
          ? { ...(isfValuesRef.current[active.parsed.id] ?? {}), ...(overrides.isfValues[active.parsed.id] ?? {}) }
          : {}
        return {
          kind: deck.kind,
          shaderId: deck.shaderId,
          shader: deck.kind === 'shader' && active && !failed ? active.parsed : null,
          generatorId: deck.generatorId,
          genParams: deck.genParams,
          renderScale: deck.renderScale,
          values: effValues,
          params: eff,
          audio: aud,
          time,
          video: deck.kind === 'shader' || deck.kind === 'generator' ? null : video.getVideo(slot),
          pedals: effPedals,
          camera: deck.camera,
        }
      })
      // Deck thumbnails (small canvases) + the mix preview.
      deckInputs.forEach((input, i) => {
        try {
          deckRenderers[i].renderDeck(0, input)
          deckRenderers[i].presentMix(0, 1, 0)
        } catch (err) {
          console.error(`Deck ${i} thumbnail render failed:`, err)
          if (input.shader) failedShaderRef.current.add(input.shaderId)
        }
      })
      ;([0, 1, 2, 3] as const).forEach((i) => {
        try {
          mixRenderer.renderDeck(i, deckInputs[i])
        } catch (err) {
          // ISF compile failure: fall back to built-in, never black-screen.
          console.error(`Layer ${i} render failed, falling back to built-in:`, err)
          if (deckInputs[i].shader) failedShaderRef.current.add(deckInputs[i].shaderId)
          try {
            mixRenderer.renderDeck(i, { ...deckInputs[i], shader: null })
          } catch {
            /* builtin failed too */
          }
        }
      })
      // v0.6 composite: 4 layers with blend modes + transitions.
      const spec = buildComposite(decksRef.current, transitionsRef.current, effCrossfade, overrides)
      // v0.5 mapping: composite into the mapping texture, then draw
      // each surface warped (same path as the output window, below).
      const mapEff = mappingRef.current.enabled
        ? effectiveMapping(mappingRef.current, time, aud.beat)
        : null
      mixRenderer.renderCompositeToTexture(spec.xfade, spec.layers)
      // v0.6 Phase 2: master chain over the whole composite.
      mixRenderer.applyMasterPedals(masterPedalsRef.current, aud, time)
      // v0.8.1 — global mixer, part 3: hue / brightness / strobe
      // from the raw Mixer knobs, over the whole composite
      // (speed already drove the clock above).
      mixRenderer.applyMasterControls(p, time)
      if (mapEff && mapEff.surfaces.length > 0) {
        mixRenderer.presentMapped(mapEff.surfaces, mapEff.testPattern)
      } else {
        mixRenderer.presentFit()
      }
      // v0.8 Satellite Screens: read tiles from the canvas-size
      // mix texture (mixRenderer.readMixTile) and push JPEGs to
      // main for the MJPEG streams. The mix texture — not the
      // screen-sized preview element — is the source, because the
      // element collapses to 2x2 whenever the performance view is
      // hidden (Settings, FX Lab) and satellites would go black.
      // Throttled to the chosen fps; skipped entirely while a
      // previous encode round is still pending, and capped at
      // SATELLITE_MAX_ENCODES_PER_TICK tiles per round
      // (round-robin over the grid) — streaming never stalls the
      // main output, and the mix keeps running locally at full
      // rate. Tiles are encoded one at a time (read, then toBlob,
      // then send) because reusing the scratch canvas between
      // tiles would clobber a not-yet-encoded draw.
      {
        const sat = satelliteRef.current
        const st = satelliteStatusRef.current
        const btvj = window.btvj
        if (hasBridge && btvj && st?.running && !satEncodePendingRef.current && now >= satNextEncodeRef.current) {
          satNextEncodeRef.current = now + 1000 / sat.fps
          const total = tileCount(sat)
          const budget = Math.min(total, SATELLITE_MAX_ENCODES_PER_TICK)
          const tiles: number[] = []
          for (let k = 0; k < budget; k++) {
            tiles.push(((satRoundRobinRef.current + k) % total) + 1)
          }
          satRoundRobinRef.current = (satRoundRobinRef.current + budget) % total
          let tileCanvas = satTileCanvasRef.current
          if (!tileCanvas) {
            tileCanvas = document.createElement('canvas')
            satTileCanvasRef.current = tileCanvas
          }
          const ctx = tileCanvas.getContext('2d')
          if (ctx) {
            satEncodePendingRef.current = true
            const encodeOne = (tile: number) =>
              new Promise<void>((resolve) => {
                const rect = tileRect(tile, sat, canvasRef.current.width, canvasRef.current.height)
                const size = tileSendSize(rect)
                tileCanvas!.width = size.w
                tileCanvas!.height = size.h
                if (!mixRenderer.readMixTile(rect, ctx, size.w, size.h)) {
                  resolve()
                  return
                }
                tileCanvas!.toBlob((blob) => {
                  if (blob) {
                    void blob.arrayBuffer().then((buf) => btvj.sendSatelliteFrame(tile, buf)).catch(() => undefined)
                  }
                  resolve()
                }, 'image/jpeg', sat.quality)
              })
            void (async () => {
              for (const tile of tiles) {
                try {
                  await encodeOne(tile)
                } catch {
                  /* one bad tile must not stop the rest */
                }
              }
              satEncodePendingRef.current = false
            })()
          }
        }
      }
      // v0.6 Phase 2 — cue monitor: the cued layer solo, NOT on
      // output (DJ headphone-cueing for video). The mix preview
      // above keeps showing the mix.
      if (cueRenderer && cueLayerRef.current !== null) {
        const ci = cueLayerRef.current
        try {
          cueRenderer.renderDeck(0, deckInputs[ci])
          cueRenderer.presentMix(0, 1, 0)
        } catch {
          /* cue render failed — the mix is unaffected */
        }
      }
      // v0.6 Phase 2 — eyedropper: read the pixel under the click
      // (same JS task as the present, so the buffer is still live).
      if (eyedropRef.current) {
        const req = eyedropRef.current
        eyedropRef.current = null
        const rgb = mixRenderer.readScreenPixel(req.x, req.y)
        if (rgb) {
          const pal2 = paletteRef.current
          const colours = [...pal2.colours]
          colours[pal2.current] = paletteRgbToHex(rgb[0], rgb[1], rgb[2])
          setPalette({ ...pal2, colours })
        }
      }
      // Clip durations + playhead for the tape counters (~2 Hz).
      if (frame % 30 === 0) {
        const d = [0, 1, 2, 3].map((i) => video.videoDuration(i)) as [number, number, number, number]
        setClipDurations((prev) =>
          prev[0] === d[0] && prev[1] === d[1] && prev[2] === d[2] && prev[3] === d[3] ? prev : d,
        )
        const tt = [0, 1, 2, 3].map((i) => video.videoTime(i)) as [number, number, number, number]
        setClipTimes((prev) =>
          prev.every((v, i) => Math.abs(v - tt[i]) < 0.05) ? prev : tt,
        )
      }

      // Relay to the output window (shader source only when it changes
      // — the output window caches it by shaderId). Animated values
      // are relayed too, so the output shows the same animation as
      // the preview (overrides are frame-only — the stored decks
      // keep their base values).
      const deckStates: [DeckState, DeckState, DeckState, DeckState] = decksRef.current.map((deck, i) => {
        const active = activeShadersRef.current[i]?.active ?? null
        const failed = active ? failedShaderRef.current.has(active.parsed.id) : false
        const state: DeckState = {
          ...deck,
          opacity: overrides.layerOpacity ? overrides.layerOpacity[i] : deck.opacity,
          pedals: deckInputs[i].pedals,
          isfValues: active ? deckInputs[i].values : {},
        }
        if (deck.kind === 'shader' && active && !failed) {
          if (lastSentShaderRef.current[i] !== active.parsed.id) {
            state.shaderSource = active.source
            state.shaderInputs = active.parsed.inputs
            lastSentShaderRef.current[i] = active.parsed.id
          }
        } else {
          lastSentShaderRef.current[i] = 'builtin'
        }
        return state
      }) as [DeckState, DeckState, DeckState, DeckState]
      const state: VisualState = {
        params: eff,
        masterParams: p,
        audio: aud,
        time,
        shaderId: deckStates[0].shaderId,
        isfValues: deckStates[0].isfValues,
        pedals: decksRef.current[0].pedals,
        decks: deckStates,
        crossfade: effCrossfade,
        overlay: effOverlay,
        mapping: mappingRef.current,
        canvas: canvasRef.current,
        masterPedals: masterPedalsRef.current,
        transitions: transitionsRef.current.map((t) => ({ ...t })),
        videoTimes: [video.videoTime(0), video.videoTime(1), video.videoTime(2), video.videoTime(3)],
        videoPlaying: [decksRef.current[0].playing, decksRef.current[1].playing, decksRef.current[2].playing, decksRef.current[3].playing],
      }
      window.btvj?.sendVisualState(state)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const showOutput = async () => {
    const btvj = window.btvj
    if (!hasBridge || !btvj) return
    setOutputState(await btvj.showOutput(outputDisplayId || undefined))
  }
  const hideOutput = async () => {
    const btvj = window.btvj
    if (!hasBridge || !btvj) return
    setOutputState(await btvj.hideOutput())
  }
  const toggleFullscreen = async () => {
    const btvj = window.btvj
    if (!hasBridge || !btvj) return
    setOutputState(await btvj.toggleOutputFullscreen())
  }

  // v0.6 second output: a real second window at canvas size, fed the
  // same VisualState as the main output (see main.ts). Phase 2 adds
  // the display picker — the window opens on the chosen display.
  const showOutput2 = async () => {
    const btvj = window.btvj
    if (!hasBridge || !btvj) return
    setOutput2State(
      await btvj.showOutput2({
        width: canvasRef.current.width,
        height: canvasRef.current.height,
        displayId: output2DisplayId === '' ? undefined : output2DisplayId,
      }),
    )
  }
  const hideOutput2 = async () => {
    const btvj = window.btvj
    if (!hasBridge || !btvj) return
    setOutput2State(await btvj.hideOutput2())
  }

  const toggleSyphon = async (on: boolean) => {
    setSyphonOn(on)
    const btvj = window.btvj
    if (!hasBridge || !btvj) return
    await btvj.syphonSet(on) // stub in v0.1 — see README
  }

  const toggleNdi = async () => {
    const btvj = window.btvj
    if (!hasBridge || !btvj) {
      setNdiStatus('NDI needs the Electron app (not a plain browser tab).')
      return
    }
    if (ndiOn) {
      const s = await btvj.ndiStop()
      setNdiOn(false)
      setNdiStatus(`NDI helper: ${s.reason}`)
    } else {
      const s = await btvj.ndiStart({
        syphonSource: 'BTVJ',
        ndiName: 'BTVJ',
      })
      setNdiOn(s.running)
      setNdiStatus(
        s.running
          ? `NDI helper running (pid ${s.pid})`
          : `NDI helper not started: ${s.reason}${
              s.searched ? ` — looked in ${s.searched.join(', ')}` : ''
            }. Build it with: cargo build --release -p ndi-bridge`,
      )
    }
  }

  const installShader = async (entry: CatalogEntry) => {
    setInstallingFile(entry.file)
    setLibStatus('')
    try {
      if (!hasBridge || !window.btvj) {
        // Plain browser: offer the raw file as a download instead.
        window.open(entry.downloadUrl, '_blank', 'noopener')
        setLibStatus(
          `Browser preview: ${entry.file} opened as a download. In the Electron app, Install saves it straight into your shaders folder.`,
        )
        return
      }
      const meta = await window.btvj.shadersInstall(entry.downloadUrl, entry.file)
      // Manifest defaults win over header defaults on first install.
      setIsfValues((prev) => {
        const base: Record<string, IsfValue> = {}
        for (const i of meta.inputs) base[i.name] = i.default
        for (const [k, v] of Object.entries(entry.defaults)) {
          if (k in base && typeof v === 'number') base[k] = v
        }
        const next = { ...prev, [meta.id]: { ...base, ...(prev[meta.id] ?? {}) } }
        try {
          localStorage.setItem(SHADER_VALUES_KEY, JSON.stringify(next))
        } catch {
          /* ignore */
        }
        return next
      })
      await refreshInstalled()
      setLibStatus(`Installed ${meta.name} — pick it in the Shader panel above.`)
    } catch (err) {
      setLibStatus(
        `Install failed for ${entry.file}: ${err instanceof Error ? err.message : err}`,
      )
    } finally {
      setInstallingFile(null)
    }
  }

  const uninstallShader = async (file: string) => {
    if (!hasBridge || !window.btvj) return
    try {
      await window.btvj.shadersUninstall(file)
      const id = file.replace(/\.fs$/i, '')
      // Any deck using this shader falls back to built-in.
      decksRef.current.forEach((deck, i) => {
        if (deck.shaderId === id) updateDeck(i, { shaderId: 'builtin' })
      })
      await refreshInstalled()
    } catch (err) {
      setLibStatus(
        `Could not uninstall ${file}: ${err instanceof Error ? err.message : err}`,
      )
    }
  }

  // Pick a video clip for a deck: Electron file dialog, or a file
  // input in a plain browser tab (object URL — control window only).
  const pickClip = useCallback(
    async (deckIndex: number) => {
      if (hasBridge && window.btvj) {
        const picked = await window.btvj.pickVideoFile()
        if (!picked) return
        pushUndo()
        updateDeck(deckIndex, {
          kind: 'clip',
          clipPath: picked.path,
          clipName: picked.name,
          playing: true,
        })
        return
      }
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'video/*'
      input.onchange = () => {
        const file = input.files?.[0]
        if (!file) return
        const url = URL.createObjectURL(file)
        updateDeck(deckIndex, {
          kind: 'clip',
          clipPath: url,
          clipName: file.name,
          playing: true,
        })
      }
      input.click()
    },
    [updateDeck, pushUndo],
  )

  const installedIds = new Set(installed.map((m) => m.id))
  const categories = ['All', ...Array.from(new Set(catalog.map((c) => c.category))).sort()]
  const filteredCatalog = catalog.filter((e) => {
    if (libCategory !== 'All' && e.category !== libCategory) return false
    if (!libSearch.trim()) return true
    const q = libSearch.trim().toLowerCase()
    return (
      e.name.toLowerCase().includes(q) ||
      e.file.toLowerCase().includes(q) ||
      e.category.toLowerCase().includes(q) ||
      e.tags.some((t) => t.toLowerCase().includes(q))
    )
  })
  const visibleCatalog = filteredCatalog.slice(0, libVisible)

  const meter = audio.meter
  const micOn = audio.micStatus === 'on'
  const [libraryDeck, setLibraryDeck] = useState<number>(0)
  // v0.6 Phase 2: the lyric line IS the overlay while enabled.
  const displayOverlay: OverlayState =
    lyrics.enabled && lyrics.lines.length > 0
      ? { ...overlay, text: lyrics.lines[lyrics.index] ?? '', visible: true }
      : overlay
  // Tap beat shown on the meter when the tap clock is on.
  const beatShown = tempo.source === 'tap' ? tempo.tapBeat(performance.now()) : meter.beat

  // v0.6 Phase 2: Ctrl+Z undo (and the Undo button in the header).
  // Ignored while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
      ) {
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        doUndo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [doUndo])

  // v0.7: poll connected gamepads ~4 Hz for the Settings panel
  // (the per-frame camera poll lives in the preview tick).
  // Also refreshes the camera readouts, which read decksRef.
  useEffect(() => {
    const id = window.setInterval(() => {
      const found = pollGamepads()
      setPads(found)
      const focusPad = gamepadSettingsRef.current.decks[gamepadSettingsRef.current.focusDeck]?.padIndex
      const testPad = focusPad ?? found[0]?.index ?? null
      setPadLive(testPad === null ? null : readPadLive(testPad))
      setPadUiTick((t) => t + 1)
    }, 250)
    return () => window.clearInterval(id)
  }, [])

  // v0.7: FPS keyboard camera (WASD move, Q/E yaw, arrows look,
  // Shift precision, R reset). Ignored while typing in a field,
  // and the arrows stay with the mapping nudge while Map mode is
  // on — the map handler owns them then.
  useEffect(() => {
    const isTyping = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      return !!target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
    }
    const onDown = (e: KeyboardEvent) => {
      if (isTyping(e)) return
      if ((FPS_KEY_CODES as readonly string[]).includes(e.key) || (FPS_KEY_CODES as readonly string[]).includes(e.code)) {
        if (e.code.startsWith('Arrow') && mapMode) return
        if (e.code.startsWith('Arrow')) e.preventDefault()
        fpsKeysRef.current.add(e.code)
        return
      }
      if (e.code === 'KeyR' && !e.ctrlKey && !e.metaKey) {
        const fi = gamepadSettingsRef.current.focusDeck
        decksRef.current[fi] = { ...decksRef.current[fi], camera: { ...DEFAULT_CAMERA } }
        saveDecks(decksRef.current)
        setPadUiTick((t) => t + 1)
      }
    }
    const onUp = (e: KeyboardEvent) => {
      fpsKeysRef.current.delete(e.code)
    }
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    return () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
    }
  }, [mapMode])

  // v0.6 Phase 2: lyrics auto-advance (one line per N seconds).
  useEffect(() => {
    if (!lyrics.enabled || lyrics.autoAdvanceSec <= 0 || lyrics.lines.length === 0) return
    const id = window.setInterval(() => {
      const l = lyricsRef.current
      if (!l.enabled || l.autoAdvanceSec <= 0 || l.lines.length === 0) return
      setLyrics({ ...l, index: (l.index + 1) % l.lines.length })
    }, lyrics.autoAdvanceSec * 1000)
    return () => window.clearInterval(id)
  }, [lyrics.enabled, lyrics.autoAdvanceSec, lyrics.lines.length, setLyrics])

  // v0.6 Phase 2: lyrics live reload — re-read the file every 2s
  // while on (Electron path only; no fs watcher is wired, the
  // renderer polls). Keeps the current line when it still exists.
  useEffect(() => {
    if (!lyrics.liveReload || !lyrics.filePath || !hasBridge || !window.btvj) return
    const id = window.setInterval(() => {
      const l = lyricsRef.current
      if (!l.filePath || !window.btvj) return
      void window.btvj.readTextFile(l.filePath).then((content) => {
        const lines = parseLyrics(content, l.fileName ?? 'lyrics.txt')
        const cur = l.lines[l.index]
        const nextIdx = cur ? Math.max(0, lines.indexOf(cur)) : 0
        if (lines.join('\n') !== l.lines.join('\n')) {
          setLyrics({ ...l, lines, index: nextIdx })
        }
      }).catch(() => undefined)
    }, 2000)
    return () => window.clearInterval(id)
  }, [lyrics.liveReload, lyrics.filePath, setLyrics])

  // v0.4 Settings: media device lists (audio in via audio.ts,
  // camera here — labels appear once permission is granted).
  const [mediaDevices, setMediaDevices] = useState<MediaDeviceInfo[]>([])
  const [cameraDeviceId, setCameraDeviceId] = useState<string>(() => {
    try {
      return localStorage.getItem(CAMERA_DEVICE_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const refreshMediaDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    try {
      setMediaDevices(await navigator.mediaDevices.enumerateDevices())
    } catch {
      /* ignore */
    }
  }, [])
  useEffect(() => {
    void refreshMediaDevices()
  }, [refreshMediaDevices])
  const setCameraDevice = useCallback((id: string) => {
    setCameraDeviceId(id)
    try {
      localStorage.setItem(CAMERA_DEVICE_KEY, id)
    } catch {
      /* ignore */
    }
    // Takes effect the next time a camera deck starts (see Settings).
  }, [])

  // --- v0.6 Phase 2: FX Lab state + handlers ---
  const libPreviewCanvasRef = useRef<HTMLCanvasElement>(null)
  const [libPreviewStatus, setLibPreviewStatus] = useState('')
  const [presetName, setPresetName] = useState('')
  const [presetSaveLayer, setPresetSaveLayer] = useState<number>(0)
  const [presetFireLayer, setPresetFireLayer] = useState<number>(0)
  const [masterAddType, setMasterAddType] = useState<PedalType>('vhs')
  const [animTarget, setAnimTarget] = useState('param:hue')
  const [fftBand, setFftBand] = useState<'bass' | 'mid' | 'treble' | 'level'>('bass')
  const [fftTarget, setFftTarget] = useState('param:hue')
  const [clipLinkLayer, setClipLinkLayer] = useState(0)
  const [clipLinkTarget, setClipLinkTarget] = useState('param:hue')
  const [macroLinkMacro, setMacroLinkMacro] = useState(0)
  const [macroLinkTarget, setMacroLinkTarget] = useState('param:speed')

  const loadLyricsFile = useCallback(async () => {
    if (hasBridge && window.btvj) {
      const picked = await window.btvj.pickTextFile()
      if (!picked) return
      const lines = parseLyrics(picked.content, picked.name)
      setLyrics({
        lines, index: 0, fileName: picked.name, filePath: picked.path,
        autoAdvanceSec: lyricsRef.current.autoAdvanceSec,
        enabled: lines.length > 0, liveReload: false,
      })
      return
    }
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.txt,.srt,text/plain'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      const lines = parseLyrics(await file.text(), file.name)
      setLyrics({
        lines, index: 0, fileName: file.name, filePath: null,
        autoAdvanceSec: lyricsRef.current.autoAdvanceSec,
        enabled: lines.length > 0, liveReload: false,
      })
    }
    input.click()
  }, [setLyrics])

  const reloadLyrics = useCallback(async () => {
    const l = lyricsRef.current
    if (!l.filePath || !hasBridge || !window.btvj) return
    try {
      const content = await window.btvj.readTextFile(l.filePath)
      const lines = parseLyrics(content, l.fileName ?? 'lyrics.txt')
      const cur = l.lines[l.index]
      setLyrics({ ...l, lines, index: cur ? Math.max(0, lines.indexOf(cur)) : 0 })
    } catch {
      /* keep the old lines */
    }
  }, [setLyrics])

  const checkClips = useCallback(async () => {
    const status: Record<number, 'ok' | 'missing' | 'unknown'> = {}
    for (let i = 0; i < 4; i++) {
      const d = decksRef.current[i]
      if (d.kind !== 'clip' || !d.clipPath) continue
      if (d.clipPath.startsWith('blob:')) {
        status[i] = 'ok'
        continue
      }
      if (hasBridge && window.btvj) {
        try {
          status[i] = (await window.btvj.checkFile(d.clipPath)) ? 'ok' : 'missing'
        } catch {
          status[i] = 'unknown'
        }
      } else {
        status[i] = 'unknown'
      }
    }
    setClipStatus(status)
  }, [])

  const relinkClip = useCallback(
    async (deckIndex: number) => {
      if (hasBridge && window.btvj) {
        const picked = await window.btvj.pickVideoFile()
        if (!picked) return
        updateDeck(deckIndex, {
          kind: 'clip',
          clipPath: picked.path,
          clipName: picked.name,
          playing: true,
        })
        setClipStatus((prev) => ({ ...prev, [deckIndex]: 'ok' }))
        return
      }
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'video/*'
      input.onchange = () => {
        const file = input.files?.[0]
        if (!file) return
        updateDeck(deckIndex, {
          kind: 'clip',
          clipPath: URL.createObjectURL(file),
          clipName: file.name,
          playing: true,
        })
        setClipStatus((prev) => ({ ...prev, [deckIndex]: 'ok' }))
      }
      input.click()
    },
    [updateDeck],
  )

  const runConvert = useCallback(async (deckIndex: number) => {
    const d = decksRef.current[deckIndex]
    if (d.kind !== 'clip' || !d.clipPath) return
    if (!converterSupported()) {
      setConvertState({ layer: deckIndex, progress: 0, status: 'Converter not available in this window.' })
      return
    }
    const ctrl = new AbortController()
    convertAbortRef.current = ctrl
    setConvertState({ layer: deckIndex, progress: 0, status: 'Converting — real time, video only…' })
    const res = await convertClipToWebm(filePathToUrl(d.clipPath), (p) => {
      setConvertState({
        layer: deckIndex,
        progress: p.progress,
        status: `Converting… ${Math.round(p.progress * 100)}% (${Math.round(p.elapsedSec)}s)`,
      })
    }, ctrl.signal)
    convertAbortRef.current = null
    if (!res.ok) {
      setConvertState({ layer: deckIndex, progress: 0, status: `Convert failed: ${res.reason}` })
      return
    }
    const base = (d.clipName ?? 'clip').replace(/\.[^.]+$/, '')
    const filename = `${base}-btvj.webm`
    if (hasBridge && window.btvj) {
      const saved = await window.btvj.saveRecording(filename, await res.blob.arrayBuffer())
      setConvertState({
        layer: deckIndex,
        progress: 1,
        status: saved.saved ? `Saved: ${saved.path ?? filename}` : 'Save cancelled.',
      })
    } else {
      const url = URL.createObjectURL(res.blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 5000)
      setConvertState({ layer: deckIndex, progress: 1, status: `Downloaded ${filename}` })
    }
  }, [])

  const firePreset = useCallback(
    (preset: PedalPreset, layer: number) => {
      pushUndo()
      updateDeck(layer, { pedals: cloneChainForFire(preset.pedals) })
    },
    [pushUndo, updateDeck],
  )

  const savePreset = useCallback(() => {
    const d = decksRef.current[presetSaveLayer]
    if (!d || d.pedals.length === 0) return
    const preset: PedalPreset = {
      id: newPresetId(),
      name: presetName.trim() || `Preset ${pedalPresets.length + 1}`,
      pedals: JSON.parse(JSON.stringify(d.pedals)) as PedalInstance[],
      created: Date.now(),
    }
    setPedalPresets([...pedalPresets, preset])
    setPresetName('')
  }, [presetSaveLayer, presetName, pedalPresets, setPedalPresets])

  // Library browser preview: render the selected INSTALLED shader
  // into a small canvas, on selection only (316 thumbnails would
  // melt the GPU; the catalog has no thumbnail URLs anyway).
  useEffect(() => {
    if (!libPreviewId) return
    const canvas = libPreviewCanvasRef.current
    if (!canvas) return
    let cancelled = false
    let raf = 0
    const run = async () => {
      if (!hasBridge || !window.btvj) {
        setLibPreviewStatus('Preview needs the Electron app.')
        return
      }
      try {
        const meta = installedRef.current.find((m) => m.id === libPreviewId)
        if (!meta) {
          setLibPreviewStatus('Shader not installed — install it first to preview.')
          return
        }
        const { source } = await window.btvj.shadersLoad(meta.file)
        const parsed = parseIsf(source, meta.file)
        if (!parsed.ok) {
          setLibPreviewStatus(`Preview failed: ${parsed.error}`)
          return
        }
        const renderer = new VisualRenderer(canvas)
        const start = performance.now()
        const loop = () => {
          if (cancelled) return
          raf = requestAnimationFrame(loop)
          const time = (performance.now() - start) / 1000
          try {
            renderer.renderIsf(
              parsed.shader,
              isfValuesRef.current[parsed.shader.id] ?? {},
              audio.levelsRef.current,
              time,
            )
          } catch {
            /* keep the last frame */
          }
        }
        raf = requestAnimationFrame(loop)
        setLibPreviewStatus('')
      } catch (err) {
        setLibPreviewStatus(`Preview failed: ${err instanceof Error ? err.message : err}`)
      }
    }
    void run()
    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
    }
  }, [libPreviewId, installed])

  return (
    <div className="app">
      <header className="deck-header">
        <div className="tape-slot" aria-hidden><span className="tape-label">BTVJ • VHS</span></div>
        <h1>BTVJ <span className="version">v0.8.4</span></h1>
        <span className="hint">
          {hasBridge ? 'Electron' : 'Browser preview — output window, MIDI + mic still work, NDI needs the app'}
        </span>
        <span className="deck-status">
          {/* v0.8.1: LEDs show real state only. REC lights (and
              blinks) while a recording is actually running; SP and
              HI-FI have no such state in BTVJ, so their lamps stay
              dark instead of glowing all the time. */}
          <span><span className={recorder.recording ? 'led led-red rec-blink' : 'led'} />REC</span>
          <span><span className="led" />SP</span>
          <span><span className="led" />HI-FI</span>
        </span>
        <button
          className="settings-button tap-header"
          onClick={tempo.tap}
          title="Tap tempo — tap on the beat. Same clock as the Tempo — Tap BPM panel below."
        >
          ♩ TAP {tempo.bpm ? `${tempo.bpm} BPM` : '–––'}
        </button>
        <button
          className={`settings-button learn-header ${learnMode ? 'active' : ''}`}
          onClick={toggleLearnMode}
          title="MIDI Learn: click LEARN, then click a control, then wiggle a MIDI knob or hit a pad. One bind, then Learn exits."
        >
          🎹 {learnMode ? (midi.learnTarget ? 'Learning…' : 'Learn…') : 'Learn'}
        </button>
        {learnMode && (
          <span className="learn-hint" title="One bind per Learn press — wiggle a knob or hit a pad to bind it, then Learn exits. Click LEARN again to cancel.">
            {midi.learnTarget
              ? `Learning ${learnTargetLabel(midi.learnTarget)} — wiggle a knob`
              : 'Click a control, then wiggle a MIDI knob'}
          </span>
        )}
        {satelliteStatus?.running && (
          <span
            className="deck-status"
            title={`Satellite Screens on ${satelliteStatus.lanIp}:${satelliteStatus.port} — ${satelliteStatus.totalClients} device${satelliteStatus.totalClients === 1 ? '' : 's'} connected`}
          >
            <span><span className="led led-green" />SAT {satelliteStatus.totalClients}</span>
          </span>
        )}
        {view === 'performance' && (
          <button
            className={`settings-button ${mapMode ? 'map-active' : ''}`}
            onClick={() => {
              const next = !mapMode
              setMapMode(next)
              // Turning Map on also turns the warp on, so you see the
              // corners move as you drag them. Turning it off leaves
              // the mapping enabled as it was.
              if (next && !mappingRef.current.enabled) {
                setMapping({ ...mappingRef.current, enabled: true })
              }
            }}
            title="Map mode: drag the corners on the preview to pin the output to a surface. Arrow keys nudge the selected corner."
          >
            {mapMode ? '◈ Mapping…' : '◈ Map'}
          </button>
        )}
        {view === 'performance' ? (
          <>
            <button
              className="settings-button"
              onClick={doUndo}
              disabled={undoSize === 0}
              title="Undo the last scene fire / pedal / deck / mapping change (Ctrl+Z)"
            >
              ↩ Undo{undoSize > 0 ? ` (${undoSize})` : ''}
            </button>
            <button className="settings-button" onClick={() => setView('lab')}>
              🎛 FX Lab
            </button>
            <button
              className="settings-button"
              onClick={() => {
                setView('settings')
                // Settings mounts on the view switch — scroll to the
                // library once it is there.
                window.setTimeout(() => {
                  document.getElementById('shader-library')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }, 80)
              }}
              title="Shader Library — browse Ghost Arcade shaders and install them into BTVJ"
            >
              📼 Shaders
            </button>
            <button className="settings-button" onClick={() => setView('settings')}>
              ⚙ Settings
            </button>
          </>
        ) : (
          <button className="settings-button" onClick={() => setView('performance')}>
            ← Back to performance
          </button>
        )}
      </header>

      <main className={view === 'performance' ? 'performance-main' : 'performance-main view-hidden'}>
        <section className="panel preview-panel">
          <h2>Preview — Mix</h2>
          <p className="canvas-readout">
            Canvas {canvasState.width} × {canvasState.height}
            {' · '}{FIT_MODE_LABELS[canvasState.fitMode].split(' — ')[0]}
            {' · '}render {canvasState.renderScale === 1 ? 'full' : `${canvasState.renderScale}×`} res
            {canvasWarning(canvasState) ? ' · ⚠ GPU warning — see Settings → Canvas' : ''}
          </p>
          <div
            className="preview-deck"
            style={{ aspectRatio: `${canvasState.width} / ${canvasState.height}` }}
            onPointerDown={(e) => {
              // v0.7 mouse-look: drag the preview to look around
              // with the focus deck's camera (yaw + pitch). Map
              // mode and the eyedropper keep their own gestures.
              if (mapMode || eyedropArmed || e.button !== 0) return
              mouseLookRef.current = { x: e.clientX, y: e.clientY }
              ;(e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId)
            }}
            onPointerMove={(e) => {
              const last = mouseLookRef.current
              if (!last) return
              const dx = e.clientX - last.x
              const dy = e.clientY - last.y
              mouseLookRef.current = { x: e.clientX, y: e.clientY }
              const fi = gamepadSettingsRef.current.focusDeck
              const cur = decksRef.current[fi].camera
              const rot = cur.rot + dx * 0.005
              decksRef.current[fi] = {
                ...decksRef.current[fi],
                camera: {
                  x: cur.x,
                  y: Math.min(1, Math.max(-1, cur.y - dy * 0.002)),
                  zoom: cur.zoom,
                  rot: ((rot + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI,
                },
              }
              camDirtyRef.current = true
            }}
            onPointerUp={() => {
              mouseLookRef.current = null
            }}
            onPointerCancel={() => {
              mouseLookRef.current = null
            }}
            onClick={(e) => {
              // v0.6 Phase 2 eyedropper: click the preview (while the
              // dropper is armed) to pick a colour off the picture.
              if (!eyedropArmed) return
              const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
              eyedropRef.current = {
                x: (e.clientX - rect.left) / rect.width,
                y: (e.clientY - rect.top) / rect.height,
              }
              setEyedropArmed(false)
            }}
            title={eyedropArmed ? 'Eyedropper armed — click the picture to pick a colour' : undefined}
          >
            <canvas ref={mixCanvasRef} className="preview-canvas" />
            <div className="osd">
              <span className="osd-play">▶ PLAY</span>
              <span className="osd-mode">SP</span>
              <TapeCounter />
            </div>
            <OverlayView overlay={displayOverlay} />
            <div className="scanlines" aria-hidden />
            {mapMode && (
              <MapWireframe
                mapping={mapping}
                selectedCorner={selectedCorner}
                onSelectCorner={setSelectedCorner}
                onMoveCorner={(i, c) => {
                  updateMapping((m) => ({
                    ...m,
                    surfaces: m.surfaces.map((s) =>
                      s.id === m.selectedId
                        ? {
                            ...s,
                            corners: s.corners.map((cc, j) => (j === i ? c : cc)) as MapSurface['corners'],
                          }
                        : s,
                    ),
                  }))
                }}
                polyAddMode={polyAddMode}
                onAddPolyPoint={(c) => {
                  updateMapping((m) => ({
                    ...m,
                    surfaces: m.surfaces.map((s) =>
                      s.id === m.selectedId && s.mask.points.length < 8
                        ? { ...s, mask: { ...s.mask, shape: 'polygon' as MaskShapeKind, points: [...s.mask.points, c] } }
                        : s,
                    ),
                  }))
                }}
                learnMode={learnMode}
                learnTarget={midi.learnTarget}
                onArmWarp={() => midi.setLearnTarget(midi.learnTarget === 'map:warp' ? null : 'map:warp')}
              />
            )}
          </div>
          <div className="deck-thumbs">
            {([0, 1, 2, 3] as const).map((i) => (
              <div className="deck-thumb" key={i}>
                <span className="deck-thumb-label">
                  LAYER {LAYER_LABELS[i]}
                  {decks[i].solo ? ' · SOLO' : ''}
                  {decks[i].bypassed ? ' · BYPASS' : ''}
                </span>
                <canvas ref={deckCanvasRefs[i]} className="deck-thumb-canvas" />
              </div>
            ))}
            <div
              className={`crossfader${learnCls(learnMode, midi.learnTarget, 'crossfade')}`}
              {...learnArmProps(midi, learnMode, 'crossfade')}
              title={learnMode ? 'Click to arm the crossfader for MIDI Learn' : undefined}
            >
              <label>Crossfader</label>
              <input
                type="range" min={0} max={1} step={0.01} value={crossfade}
                onChange={(e) => setCrossfade(Number(e.target.value))}
                aria-label="Crossfader: 0 is deck A only, 1 is deck B only"
              />
              <span className="value">{crossfade.toFixed(2)}</span>
              {boundCc(midi, 'crossfade') !== undefined && (
                <button
                  className="unbind"
                  title={`CC ${boundCc(midi, 'crossfade')} bound — click to clear`}
                  onClick={() => midi.clearMapping(Number(boundCc(midi, 'crossfade')))}
                >
                  CC {boundCc(midi, 'crossfade')} ✕
                </button>
              )}
              <span className="status">
                {crossfade < 0.05 ? 'A only' : crossfade > 0.95 ? 'B only' : 'Mixed'}
              </span>
            </div>
          </div>
          <div className="preview-foot">
          <div className="meters">
            <Meter label="Bass" value={meter.bass} />
            <Meter label="Mid" value={meter.mid} />
            <Meter label="Treble" value={meter.treble} />
            <Meter label="Level" value={meter.level} />
            <span className={`beat ${beatShown > 0.5 ? 'hit' : ''}`}>● BEAT</span>
          </div>
          <div className="row transport-row preview-rec">
            {recorder.recording ? (
              <button className="transport-stop" onClick={recorder.stop}>
                ■ Stop recording
              </button>
            ) : (
              <button
                className="transport-play"
                disabled={!recorder.supported}
                onClick={recorder.start}
              >
                ● Record mix
              </button>
            )}
            <span className="status">
              {recorder.recording && (
                <>
                  <span className="led led-red rec-blink" /> REC{' '}
                  {Math.floor(recorder.elapsed / 60)}:
                  {String(recorder.elapsed % 60).padStart(2, '0')}
                </>
              )}
              {!recorder.recording && (recorder.status || 'Records the mix preview as WebM — format in Settings.')}
            </span>
          </div>
          </div>
          {mapMode && selectedSurface && (
            <div className="map-bar">
              <div className="row">
                <strong>Mapping</strong>
                <select
                  value={mapping.selectedId ?? ''}
                  onChange={(e) =>
                    updateMapping((m) => ({ ...m, selectedId: e.target.value }))
                  }
                  aria-label="Mapping surface"
                >
                  {mapping.surfaces.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                <span className="status">Corner:</span>
                {(['TL', 'TR', 'BR', 'BL'] as const).map((label, i) => {
                  const target = `map:select:${i}`
                  return (
                    <button
                      key={i}
                      data-learn-control
                      className={`${selectedCorner === i ? 'map-corner-sel' : ''}${learnCls(learnMode, midi.learnTarget, target)}`}
                      {...learnArmProps(midi, learnMode, target)}
                      onClick={() => setSelectedCorner(i)}
                      title={`${label} corner — drag its handle on the preview, or nudge with arrow keys. In Learn mode, click to arm it, then hit a pad.`}
                    >
                      {label}
                    </button>
                  )
                })}
                {boundNote(midi, `map:select:${selectedCorner}`) !== undefined && (
                  <button
                    className="unbind"
                    title={`Note ${boundNote(midi, `map:select:${selectedCorner}`)} bound — click to clear`}
                    onClick={() => midi.clearNoteMapping(Number(boundNote(midi, `map:select:${selectedCorner}`)))}
                  >
                    Note {boundNote(midi, `map:select:${selectedCorner}`)} ✕
                  </button>
                )}
                {boundCc(midi, `map:select:${selectedCorner}`) !== undefined && (
                  <button
                    className="unbind"
                    title={`CC ${boundCc(midi, `map:select:${selectedCorner}`)} bound — click to clear`}
                    onClick={() => midi.clearMapping(Number(boundCc(midi, `map:select:${selectedCorner}`)))}
                  >
                    CC {boundCc(midi, `map:select:${selectedCorner}`)} ✕
                  </button>
                )}
                <select
                  value=""
                  onChange={(e) => {
                    if (!e.target.value) return
                    const { corners, curl } = presetCorners(e.target.value as MapPreset)
                    updateSelectedSurface({ corners, curl })
                  }}
                  aria-label="Keystone / perspective preset"
                >
                  <option value="">Preset…</option>
                  {MAP_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
                <select
                  value={mapping.testPattern}
                  onChange={(e) =>
                    updateMapping((m) => ({ ...m, testPattern: e.target.value as TestPattern }))
                  }
                  aria-label="Test pattern"
                >
                  <option value="off">Test: off</option>
                  <option value="grid">Test: grid</option>
                  <option value="checker">Test: checkerboard</option>
                  <option value="crosshair">Test: crosshair</option>
                </select>
              </div>
              <div className="row">
                <label>Wobble</label>
                <input
                  type="range" min={0} max={1} step={0.01} value={selectedSurface.wobble}
                  onChange={(e) => updateSelectedSurface({ wobble: Number(e.target.value) })}
                  aria-label="Worn-tape wobble"
                />
                <span className="value">{selectedSurface.wobble.toFixed(2)}</span>
                <label>Beat-warp</label>
                <input
                  type="range" min={0} max={1} step={0.01} value={selectedSurface.beatWarp}
                  onChange={(e) => updateSelectedSurface({ beatWarp: Number(e.target.value) })}
                  aria-label="Beat-warp amount"
                />
                <span className="value">{selectedSurface.beatWarp.toFixed(2)}</span>
                {boundCc(midi, 'map:warp') !== undefined && (
                  <button
                    className="unbind"
                    title={`CC ${boundCc(midi, 'map:warp')} bound to warp — click to clear`}
                    onClick={() => midi.clearMapping(Number(boundCc(midi, 'map:warp')))}
                  >
                    Warp CC {boundCc(midi, 'map:warp')} ✕
                  </button>
                )}
                {learnMode && (
                  <span className="status" title="Click a corner handle on the preview to arm warp, then wiggle a knob to pull that corner live.">
                    Warp: click a corner handle
                  </span>
                )}
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={mapping.enabled}
                    onChange={(e) => updateMapping((m) => ({ ...m, enabled: e.target.checked }))}
                  />{' '}
                  Mapping on
                </label>
                <span className="status">Drag corners on the preview · arrow keys nudge · full setup in Settings → Mapping</span>
              </div>
              <div className="row">
                <input
                  type="text"
                  placeholder="Tape name…"
                  value={tapeName}
                  onChange={(e) => setTapeName(e.target.value)}
                />
                <button
                  onClick={() => {
                    const tape = newTape(tapeName, mappingRef.current, tapes.length)
                    const next = [...tapes, tape]
                    setTapes(next)
                    saveTapes(next)
                    setTapeName('')
                  }}
                >
                  📼 Save as tape
                </button>
                {tapes.length > 0 && (
                  <>
                    <select
                      id="map-tape-select"
                      defaultValue=""
                      aria-label="Slot in a saved mapping tape"
                    >
                      <option value="">Slot in a tape…</option>
                      {tapes.map((t) => (
                        <option key={t.id} value={t.id}>{t.name}</option>
                      ))}
                    </select>
                    <button
                      onClick={() => {
                        const sel = document.getElementById('map-tape-select') as HTMLSelectElement | null
                        const tape = tapes.find((t) => t.id === sel?.value)
                        if (!tape) return
                        setMapping(JSON.parse(JSON.stringify(tape.mapping)) as MappingState)
                      }}
                    >
                      Slot in
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </section>

        <section className="panel decks-panel">
          <h2>Layers — A / B / C / D</h2>
          <p className="note">
            Four layers, one composite. Each layer is a shader, a
            generator, a video clip, or a live camera, with its own
            pedal chain, blend mode, solo / bypass and transition. A
            and B keep the crossfader in the Preview panel (0 = A only,
            1 = B only); C and D overlay on top. Clips, camera and
            generators run through the layer&apos;s pedals exactly
            like a shader does.
          </p>
          <div className="decks-grid">
            {([0, 1, 2, 3] as const).map((i) => (
              <DeckCard
                key={i}
                index={i}
                deck={decks[i]}
                installed={installed}
                activeShader={activeShaders[i].active}
                shaderError={activeShaders[i].error}
                isfValues={isfValues}
                midi={midi}
                learnMode={learnMode}
                camStatus={video.camStatus[i]}
                camError={video.camError[i]}
                clipError={video.clipError[i]}
                onShader={(id) => { pushUndo(); setDeckShader(i, id) }}
                onKind={(kind) => { pushUndo(); updateDeck(i, { kind }) }}
                onGenerator={(id) => { pushUndo(); updateDeck(i, { generatorId: id, kind: 'generator' }) }}
                onGenParam={(key, v) => updateDeck(i, { genParams: { ...decks[i].genParams, [key]: v } })}
                onBlend={(blend) => updateDeck(i, { blend })}
                onSolo={(solo) => updateDeck(i, { solo })}
                onBypass={(bypassed) => updateDeck(i, { bypassed })}
                onRenderScale={(rs) => updateDeck(i, { renderScale: rs })}
                gamepadLabel={
                  gamepadSettings.decks[i]?.padIndex === null || gamepadSettings.decks[i]?.padIndex === undefined
                    ? null
                    : (pads.find((p) => p.index === gamepadSettings.decks[i].padIndex)?.label ?? `Pad ${(gamepadSettings.decks[i].padIndex ?? 0) + 1}`)
                }
                onResetCamera={() => {
                  const next = [...decksRef.current] as [DeckConfig, DeckConfig, DeckConfig, DeckConfig]
                  next[i] = { ...next[i], camera: { ...DEFAULT_CAMERA } }
                  persistDecks(next)
                }}
                onFocusCamera={() => setGamepadSettings({ ...gamepadSettings, focusDeck: i as 0 | 1 | 2 | 3 })}
                onTransition={(t) => updateDeck(i, { transition: t })}
                onTransitionParam={(key, v) => updateDeck(i, { transitionParams: { ...decks[i].transitionParams, [key]: v } })}
                onFireTransition={() => triggerTransition(i)}
                onOpacity={(v) => updateDeck(i, { opacity: v })}
                onPlaying={(playing) => updateDeck(i, { playing })}
                onPickClip={() => void pickClip(i)}
                cueActive={cueLayer === i}
                onToggleCue={() => setCueLayer(cueLayer === i ? null : i)}
                onCueJump={(t) => video.jumpToTime(i, t)}
                onAddCue={() => {
                  const d = decksRef.current[i]
                  updateDeck(i, {
                    cuePoints: [
                      ...d.cuePoints,
                      { id: newCuePointId(), name: `Cue ${d.cuePoints.length + 1}`, time: video.videoTime(i) },
                    ],
                  })
                }}
                onRemoveCue={(id) => updateDeck(i, { cuePoints: decks[i].cuePoints.filter((c) => c.id !== id) })}
                onSetIn={() => updateDeck(i, { inPoint: video.videoTime(i) })}
                onSetOut={() => updateDeck(i, { outPoint: video.videoTime(i) })}
                onClearTrim={() => updateDeck(i, { inPoint: null, outPoint: null })}
                onPlayMode={(mode) => updateDeck(i, { playMode: mode })}
                onBeatLoop={(beats) => updateDeck(i, { beatLoop: beats })}
                onRandomJump={() => video.jumpRandom(i, decksRef.current[i])}
                duration={clipDurations[i]}
                currentTime={clipTimes[i]}
                onIsfValue={(name, v) => {
                  const active = activeShaders[i].active
                  if (active) setIsfValue(active.parsed.id, name, v)
                }}
                onUninstall={(file) => void uninstallShader(file)}
                onAddPedal={(type) => {
                  pushUndo()
                  const next = [...decksRef.current] as [DeckConfig, DeckConfig, DeckConfig, DeckConfig]
                  next[i] = {
                    ...next[i],
                    pedals: [...next[i].pedals, newPedal(type)],
                  }
                  persistDecks(next)
                }}
                onTogglePedal={(id, enabled) => updateDeckPedal(i, id, { enabled })}
                onWetPedal={(id, wet) => updateDeckPedal(i, id, { wet })}
                onToggleMixPedal={(id) => updateDeckPedal(i, id, (pd) => ({ ...pd, showMix: !pd.showMix }))}
                onPedalParam={(id, key, value) => setDeckPedalParam(i, id, key, value)}
                onMovePedal={(id, dir) => {
                  pushUndo()
                  const next = [...decksRef.current] as [DeckConfig, DeckConfig, DeckConfig, DeckConfig]
                  const arr = [...next[i].pedals]
                  const idx = arr.findIndex((p) => p.id === id)
                  const j = idx + dir
                  if (idx < 0 || j < 0 || j >= arr.length) return
                  ;[arr[idx], arr[j]] = [arr[j], arr[idx]]
                  next[i] = { ...next[i], pedals: arr }
                  persistDecks(next)
                }}
                onRemovePedal={(id) => {
                  pushUndo()
                  const next = [...decksRef.current] as [DeckConfig, DeckConfig, DeckConfig, DeckConfig]
                  next[i] = {
                    ...next[i],
                    pedals: next[i].pedals.filter((p) => p.id !== id),
                  }
                  persistDecks(next)
                }}
              />
            ))}
          </div>
        </section>

        <section className="panel scenes-panel">
          <h2>Cue List — Scenes</h2>
          <p className="note">
            A scene saves the full look: both decks, the global
            parameters, the crossfader position and the text overlay.
            Fire scenes in order through a set, or jump to one.
          </p>
          <div className="row">
            <input
              type="text"
              placeholder="Scene name…"
              value={sceneName}
              onChange={(e) => setSceneName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveScene()
              }}
            />
            <button onClick={saveScene}>＋ Save current look</button>
            <button
              data-learn-control
              className={learnCls(learnMode, midi.learnTarget, 'scene:prev').trim() || undefined}
              {...learnArmProps(midi, learnMode, 'scene:prev')}
              onClick={firePrevScene} disabled={scenes.length === 0}
              title={learnMode ? 'Click to arm Prev for MIDI Learn, then hit a pad' : undefined}
            >◀ Prev</button>
            <button
              data-learn-control
              className={learnCls(learnMode, midi.learnTarget, 'scene:next').trim() || undefined}
              {...learnArmProps(midi, learnMode, 'scene:next')}
              onClick={fireNextScene} disabled={scenes.length === 0}
              title={learnMode ? 'Click to arm Next for MIDI Learn, then hit a pad' : undefined}
            >Next ▶</button>
            {boundNote(midi, 'scene:prev') !== undefined && (
              <button className="unbind" title={`Note ${boundNote(midi, 'scene:prev')} bound to Prev — click to clear`} onClick={() => midi.clearNoteMapping(Number(boundNote(midi, 'scene:prev')))}>
                Prev Note {boundNote(midi, 'scene:prev')} ✕
              </button>
            )}
            {boundCc(midi, 'scene:prev') !== undefined && (
              <button className="unbind" title={`CC ${boundCc(midi, 'scene:prev')} bound to Prev — click to clear`} onClick={() => midi.clearMapping(Number(boundCc(midi, 'scene:prev')))}>
                Prev CC {boundCc(midi, 'scene:prev')} ✕
              </button>
            )}
            {boundNote(midi, 'scene:next') !== undefined && (
              <button className="unbind" title={`Note ${boundNote(midi, 'scene:next')} bound to Next — click to clear`} onClick={() => midi.clearNoteMapping(Number(boundNote(midi, 'scene:next')))}>
                Next Note {boundNote(midi, 'scene:next')} ✕
              </button>
            )}
            {boundCc(midi, 'scene:next') !== undefined && (
              <button className="unbind" title={`CC ${boundCc(midi, 'scene:next')} bound to Next — click to clear`} onClick={() => midi.clearMapping(Number(boundCc(midi, 'scene:next')))}>
                Next CC {boundCc(midi, 'scene:next')} ✕
              </button>
            )}
            <span className="status">
              {scenes.length === 0
                ? 'No scenes yet — set a look, then save it.'
                : `${scenes.length} scene${scenes.length === 1 ? '' : 's'}`}
            </span>
          </div>
          <div className="row">
            <label className="toggle">
              <input
                type="checkbox"
                checked={autopilot}
                onChange={(e) => setAutopilot(e.target.checked)}
              />{' '}
              Autopilot — advance automatically
            </label>
            <select
              value={autopilotBars}
              onChange={(e) => setAutopilotBars(Number(e.target.value))}
              disabled={!autopilot}
              title="Bars between scene changes"
            >
              {[1, 2, 4, 8, 16].map((b) => (
                <option key={b} value={b}>{b} bar{b === 1 ? '' : 's'}</option>
              ))}
            </select>
            <span className="status">
              {autopilot
                ? tempo.bpm
                  ? `Advancing every ${autopilotBars} bars (~${Math.round((tempo.secondsPerBar ?? 16) * autopilotBars)}s at ${tempo.bpm} BPM)`
                  : `Advancing every ${autopilotBars * 4}s (no BPM set — tap one)`
                : 'Off — scenes only change when you fire them.'}
            </span>
          </div>
          {scenes.length > 0 && (
            <div className="scene-list">
              {scenes.map((scene, idx) => {
                const target = `scene:${scene.id}`
                const noteBound = Object.entries(midi.noteMappings).find(
                  ([, key]) => key === target,
                )?.[0]
                const ccBound = Object.entries(midi.mappings).find(
                  ([, key]) => key === target,
                )?.[0]
                return (
                  <div
                    key={scene.id}
                    className={`scene-row ${scene.id === activeSceneId ? 'scene-active' : ''}${learnCls(learnMode, midi.learnTarget, target)}`}
                    {...learnArmProps(midi, learnMode, target)}
                    title={learnMode ? 'Click to arm this scene for MIDI Learn, then hit a pad or wiggle a knob' : undefined}
                  >
                    <span className="scene-index">{idx + 1}</span>
                    <strong className="scene-name">{scene.name}</strong>
                    <span className="scene-meta">
                      {scene.decks.map((d, di) => (
                        <span key={di}>
                          {di > 0 ? ' / ' : ''}
                          {d.kind === 'shader' ? d.shaderId : d.kind === 'generator' ? d.generatorId : d.kind}
                        </span>
                      ))}
                      {' '}· fader {scene.crossfade.toFixed(2)}
                    </span>
                    <button data-learn-control onClick={() => fireScene(scene)}>Fire</button>
                    {noteBound !== undefined && (
                      <button
                        className="unbind"
                        title={`Note ${noteBound} bound — click to clear`}
                        onClick={() => midi.clearNoteMapping(Number(noteBound))}
                      >
                        Note {noteBound} ✕
                      </button>
                    )}
                    {ccBound !== undefined && (
                      <button
                        className="unbind"
                        title={`CC ${ccBound} bound — click to clear`}
                        onClick={() => midi.clearMapping(Number(ccBound))}
                      >
                        CC {ccBound} ✕
                      </button>
                    )}
                    <button
                      onClick={() => {
                        const next = scenesRef.current.filter((s) => s.id !== scene.id)
                        setScenes(next)
                        saveScenes(next)
                        if (activeSceneId === scene.id) setActiveSceneId(null)
                      }}
                    >
                      ✕
                    </button>
                  </div>
                )
              })}
            </div>
          )}
          <div className="row">
            <span className="status">Prev / Next are MIDI-learnable: click LEARN up top, then Prev or Next, then hit a pad or wiggle a knob.</span>
          </div>
        </section>

        <section className="panel tempo-panel">
          <h2>Tempo — Tap BPM</h2>
          <p className="note">
            Tap on the beat and the shader&apos;s beat pulse follows your
            taps instead of the mic. Back to audio returns to mic beat
            detection.
          </p>
          <div className="row">
            <button className="tap-button" onClick={tempo.tap}>TAP</button>
            <span className="bpm-readout">{tempo.bpm ? `${tempo.bpm}` : '–––'}</span>
            <span className="status">BPM</span>
            <span className="status">
              Beat source: <strong>{tempo.source === 'tap' ? 'Tap' : 'Audio (mic)'}</strong>
            </span>
            {tempo.source === 'tap' && (
              <button onClick={tempo.backToAudio}>Back to audio</button>
            )}
          </div>
        </section>

        <section className="panel overlay-panel">
          <h2>Text Overlay</h2>
          <p className="note">
            VHS OSD text over the output (and the preview). MIDI-triggerable
            show/hide.
          </p>
          <div className="row">
            <input
              type="text"
              placeholder="Overlay text…"
              value={overlay.text}
              onChange={(e) => setOverlay({ ...overlay, text: e.target.value })}
            />
            <select
              value={overlay.position}
              onChange={(e) =>
                setOverlay({ ...overlay, position: e.target.value as OverlayState['position'] })
              }
            >
              <option value="top-left">Top left</option>
              <option value="top-right">Top right</option>
              <option value="bottom-left">Bottom left</option>
              <option value="bottom-right">Bottom right</option>
              <option value="centre">Centre</option>
            </select>
            <label
              className={`toggle${learnCls(learnMode, midi.learnTarget, 'overlay:toggle')}`}
              {...learnArmProps(midi, learnMode, 'overlay:toggle')}
              title={learnMode ? 'Click to arm the overlay toggle for MIDI Learn, then hit a pad' : undefined}
            >
              <input
                type="checkbox"
                checked={overlay.visible}
                onChange={(e) => setOverlay({ ...overlay, visible: e.target.checked })}
              />{' '}
              Show
            </label>
            {boundNote(midi, 'overlay:toggle') !== undefined && (
              <button className="unbind" title={`Note ${boundNote(midi, 'overlay:toggle')} bound — click to clear`} onClick={() => midi.clearNoteMapping(Number(boundNote(midi, 'overlay:toggle')))}>
                Note {boundNote(midi, 'overlay:toggle')} ✕
              </button>
            )}
            {boundCc(midi, 'overlay:toggle') !== undefined && (
              <button className="unbind" title={`CC ${boundCc(midi, 'overlay:toggle')} bound — click to clear`} onClick={() => midi.clearMapping(Number(boundCc(midi, 'overlay:toggle')))}>
                CC {boundCc(midi, 'overlay:toggle')} ✕
              </button>
            )}
          </div>
          <div className="param-row">
            <label>Size</label>
            <input
              type="range" min={12} max={120} step={1} value={overlay.size}
              onChange={(e) => setOverlay({ ...overlay, size: Number(e.target.value) })}
            />
            <span className="value">{overlay.size}px</span>
          </div>
        </section>

        <section className="panel mixer-panel">
          <h2>Parameters — Mixer</h2>
          <p className="note">Master controls — Speed, Hue, Brightness and Strobe shape the whole mix, whatever is on the layers (kaleidoscope, generators, clips, camera, installed shaders). Scale only affects the built-in kaleidoscope.</p>
          <div className="mixer-strips">
          {PARAM_DEFS.map((def) => {
            const boundCc = Object.entries(midi.mappings).find(
              ([, key]) => key === def.key,
            )?.[0]
            return (
              <div
                className={`param-row${learnCls(learnMode, midi.learnTarget, def.key)}`}
                key={def.key}
                {...learnArmProps(midi, learnMode, def.key)}
                title={learnMode ? `Click to arm ${def.label} for MIDI Learn` : undefined}
              >
                <label>{def.label}</label>
                <input
                  type="range"
                  min={def.min}
                  max={def.max}
                  step={def.step}
                  value={params[def.key]}
                  onChange={(e) =>
                    setParams((p) => ({ ...p, [def.key]: Number(e.target.value) }))
                  }
                />
                <span className="value">{params[def.key].toFixed(2)}</span>
                {boundCc !== undefined && (
                  <button
                    className="unbind"
                    title={`CC ${boundCc} bound — click to clear`}
                    onClick={() => midi.clearMapping(Number(boundCc))}
                  >
                    CC {boundCc} ✕
                  </button>
                )}
              </div>
            )
          })}
          </div>
        </section>

      </main>

      <div className={view === 'settings' ? 'settings-view' : 'settings-view view-hidden'}>
        <section className="panel settings-intro">
          <h2>Settings</h2>
          <p className="note">
            Configure-once things live here. The show keeps running behind
            this screen — the preview, output and audio never stop while
            you change a setting, and changes take effect immediately.
          </p>
          <div className="row">
            <button className="settings-button" onClick={() => setView('performance')}>
              ← Back to performance
            </button>
            <span className="status">
              Output: {outputState ? (outputState.visible ? 'visible' : 'hidden') : '—'}
              {' · '}Mic: {audio.micStatus}
              {' · '}MIDI: {midi.inputs.length} input{midi.inputs.length === 1 ? '' : 's'}
            </span>
          </div>
        </section>
        <section className="panel canvas-panel">
          <h2>Canvas — LED walls &amp; odd sizes</h2>
          <p className="note">
            The canvas is the size the mix is rendered at — separate from
            the control UI (stays 1920×1080-first) and from the physical
            output raster. Pick a preset or type a custom size. The
            preview letterboxes to the canvas aspect and shows the size,
            so what you see is what the wall sees.
          </p>
          <div className="row">
            <select
              value={canvasState.preset}
              onChange={(e) => {
                const preset = CANVAS_PRESETS.find((x) => x.id === e.target.value)
                if (!preset) return
                if (preset.id === 'custom') {
                  setCanvas({ ...canvasState, preset: 'custom' })
                  return
                }
                setCanvas({ ...canvasState, preset: preset.id, width: preset.width, height: preset.height })
              }}
              aria-label="Canvas preset"
            >
              {CANVAS_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>{preset.label}</option>
              ))}
            </select>
            <label>
              W{' '}
              <input
                type="number" min={64} max={8192} step={1} value={canvasState.width}
                onChange={(e) => setCanvas({ ...canvasState, preset: 'custom', width: Math.max(64, Number(e.target.value) || 64) })}
                aria-label="Canvas width in pixels"
              />
            </label>
            <label>
              H{' '}
              <input
                type="number" min={64} max={8192} step={1} value={canvasState.height}
                onChange={(e) => setCanvas({ ...canvasState, preset: 'custom', height: Math.max(64, Number(e.target.value) || 64) })}
                aria-label="Canvas height in pixels"
              />
            </label>
            <span className="status">
              {canvasState.width} × {canvasState.height}
              {' · '}aspect {(canvasState.width / canvasState.height).toFixed(2)}:1
              {' · '}~{((canvasState.width * canvasState.height) / 1_000_000).toFixed(1)} MP
            </span>
          </div>
          {canvasWarning(canvasState) && (
            <p className="error">⚠ {canvasWarning(canvasState)}</p>
          )}
          <div className="param-row">
            <label>Fit mode</label>
            <select
              value={canvasState.fitMode}
              onChange={(e) => setCanvas({ ...canvasState, fitMode: e.target.value as FitMode })}
              aria-label="Fit mode"
            >
              {(Object.keys(FIT_MODE_LABELS) as FitMode[]).map((m) => (
                <option key={m} value={m}>{FIT_MODE_LABELS[m]}</option>
              ))}
            </select>
            <span className="status">
              {canvasState.fitMode === 'stretch'
                ? '⚠ Stretch distorts — circles become pancakes. Use Fit or 1:1 crop for LED walls.'
                : canvasState.fitMode === 'crop'
                  ? 'The canvas is placed 1:1 at the top-left of the output raster; the LED sending card crops the rest.'
                  : 'Default is Fit — the whole canvas stays visible, letterboxed.'}
            </span>
          </div>
          <div className="param-row">
            <label>Layer render res</label>
            <select
              value={canvasState.renderScale}
              onChange={(e) => {
                const rs = Number(e.target.value) as 0.5 | 0.75 | 1
                setCanvas({ ...canvasState, renderScale: rs })
                // Applies to every layer right now (per-layer override
                // lives on each Layer card).
                const next = [...decksRef.current] as [DeckConfig, DeckConfig, DeckConfig, DeckConfig]
                for (let i = 0; i < 4; i++) next[i] = { ...next[i], renderScale: rs }
                persistDecks(next)
              }}
              aria-label="Global layer render resolution"
            >
              <option value={1}>Full — every layer at canvas size</option>
              <option value={0.75}>¾ — layers render at ¾ size</option>
              <option value={0.5}>½ — layers render at ½ size (saves GPU)</option>
            </select>
            <span className="status">Sets every layer&apos;s render res now; per-layer override lives on each Layer card.</span>
          </div>
          <p className="note">
            BTVJ cannot create a display mode — the physical
            raster is whatever the OS/GPU reports. A true 1366×336 display
            needs a custom resolution in the GPU control panel, or the LED
            processor&apos;s crop (use the 1:1 top-left crop fit mode). The
            second output below opens a window at exactly the canvas size.
          </p>
          <div className="row">
            <label className="status">
              Second output display{' '}
              <select
                value={output2DisplayId}
                onChange={(e) => setOutput2DisplayId(e.target.value === '' ? '' : Number(e.target.value))}
                aria-label="Second output display"
              >
                <option value="">Default display</option>
                {displays.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label} — {d.bounds.width}×{d.bounds.height}
                    {d.primary ? ' (primary)' : ' (external)'}
                  </option>
                ))}
              </select>
            </label>
            <button onClick={() => void showOutput2()}>▶ Show second output (windowed, {canvasState.width}×{canvasState.height})</button>
            <button onClick={() => void hideOutput2()}>■ Hide second output</button>
            <span className="status">
              Second output: {output2State ? (output2State.visible ? 'visible' : 'hidden') : '—'}
              {' · '}Actual output raster: {outputState ? `${outputState.displayCount} display(s)` : '—'}
              {displays.map((d) => ` ${d.label} ${d.bounds.width}×${d.bounds.height}`).join('')}
            </span>
          </div>
        </section>

        <section className="panel gamepad-panel">
          <h2>Gamepad — fly the visual like a camera</h2>
          <p className="note">
            Patch a connected controller into a layer and fly its visual
            with proper FPS sticks. Left stick moves (X = strafe, Y =
            forward/back — dolly in/out), right stick looks (X = yaw,
            Y = pitch). LT = precision (slow), RT = sprint (fast), A =
            reset the camera, LB/RB = hue down/up. The camera moves the
            picture before the pedals, so it works on shaders, generators,
            clips and live camera alike, in the preview and on output.
          </p>
          {pads.length === 0 ? (
            <p className="status">
              <span className="led" /> No game controller connected — plug
              one in (USB or Bluetooth) and press any button so the
              browser sees it. The camera still works from the keyboard
              below.
            </p>
          ) : (
            <div className="pad-list">
              {pads.map((pad) => (
                <p className="status" key={pad.index}>
                  <span className="led led-green" /> Pad {pad.index + 1}: {pad.label}
                </p>
              ))}
            </div>
          )}
          <div className="param-row">
            <label>Keyboard / mouse-look drives</label>
            <select
              value={gamepadSettings.focusDeck}
              onChange={(e) => setGamepadSettings({ ...gamepadSettings, focusDeck: Number(e.target.value) as 0 | 1 | 2 | 3 })}
              aria-label="Focus layer for keyboard and mouse-look"
            >
              {([0, 1, 2, 3] as const).map((i) => (
                <option key={i} value={i}>Layer {LAYER_LABELS[i]}</option>
              ))}
            </select>
            <span className="status">
              WASD = move, Q/E = yaw, arrows = look, Shift = precision, R = reset.
              Drag the preview to look around. Arrow keys stay with the
              mapping nudge while Map mode is on.
            </span>
          </div>
          {([0, 1, 2, 3] as const).map((i) => {
            const dg = gamepadSettings.decks[i]
            const cam = decks[i]?.camera ?? { ...DEFAULT_CAMERA }
            const patchedTwice = dg.padIndex !== null &&
              gamepadSettings.decks.some((other, j) => j !== i && other.padIndex === dg.padIndex)
            return (
              <div className="param-row gamepad-row" key={i}>
                <label>Layer {LAYER_LABELS[i]} pad</label>
                <select
                  value={dg.padIndex === null ? '' : String(dg.padIndex)}
                  onChange={(e) => {
                    const next = { ...gamepadSettings, decks: [...gamepadSettings.decks] as GamepadSettings['decks'] }
                    next.decks[i] = { ...dg, padIndex: e.target.value === '' ? null : Number(e.target.value) }
                    setGamepadSettings(next)
                  }}
                  aria-label={`Gamepad for layer ${LAYER_LABELS[i]}`}
                >
                  <option value="">None</option>
                  {pads.map((pad) => (
                    <option key={pad.index} value={pad.index}>
                      Pad {pad.index + 1} — {pad.label}
                    </option>
                  ))}
                </select>
                <label>
                  Deadzone{' '}
                  <input
                    type="range" min={0} max={0.5} step={0.01} value={dg.deadzone}
                    onChange={(e) => {
                      const next = { ...gamepadSettings, decks: [...gamepadSettings.decks] as GamepadSettings['decks'] }
                      next.decks[i] = { ...dg, deadzone: Number(e.target.value) }
                      setGamepadSettings(next)
                    }}
                    aria-label={`Deadzone for layer ${LAYER_LABELS[i]}`}
                  />
                  {' '}{dg.deadzone.toFixed(2)}
                </label>
                <label>
                  Sensitivity{' '}
                  <input
                    type="range" min={0.25} max={3} step={0.05} value={dg.sensitivity}
                    onChange={(e) => {
                      const next = { ...gamepadSettings, decks: [...gamepadSettings.decks] as GamepadSettings['decks'] }
                      next.decks[i] = { ...dg, sensitivity: Number(e.target.value) }
                      setGamepadSettings(next)
                    }}
                    aria-label={`Sensitivity for layer ${LAYER_LABELS[i]}`}
                  />
                  {' '}{dg.sensitivity.toFixed(2)}×
                </label>
                <span className="status" key={padUiTick}>
                  cam x {cam.x.toFixed(2)} · y {cam.y.toFixed(2)} · zoom {cam.zoom.toFixed(2)}× · yaw {(cam.rot * 180 / Math.PI).toFixed(0)}°
                </span>
                <button
                  onClick={() => {
                    const next = [...decksRef.current] as [DeckConfig, DeckConfig, DeckConfig, DeckConfig]
                    next[i] = { ...next[i], camera: { ...DEFAULT_CAMERA } }
                    persistDecks(next)
                  }}
                >
                  Reset camera
                </button>
                {patchedTwice && (
                  <span className="error">⚠ This pad is also patched into another layer — both layers will fly together.</span>
                )}
              </div>
            )
          })}
          {padLive && (
            <p className="status">
              Live test — Pad {padLive.index + 1}: sticks [
              {padLive.axes.slice(0, 4).map((a) => a.toFixed(2)).join(', ')}]
              {' · '}LT {padLive.buttons[6]?.value.toFixed(2) ?? '0.00'}
              {' · '}RT {padLive.buttons[7]?.value.toFixed(2) ?? '0.00'}
              {' · '}A {padLive.buttons[0]?.pressed ? 'pressed' : '—'}
              {' · '}LB/RB {padLive.buttons[4]?.pressed ? 'LB' : ''}{padLive.buttons[5]?.pressed ? 'RB' : ''}
            </p>
          )}
          <p className="note">
            One pad per layer is the default — pick the same pad on two
            layers only on purpose (both layers fly together, and the
            panel warns you). Camera position is saved with the layer,
            so a look comes back with the show.
          </p>
        </section>

        <section className="panel library-panel" id="shader-library">
          <h2>Shader Library — Ghost Arcade</h2>
          <p className="note">
            Browse the Ghost Arcade shader library and install straight into
            BTVJ. Shaders are downloaded from Ghost Arcade on demand and
            saved to your app data folder — BTVJ does not bundle them.
            {' '}
            <a href={GHOST_ARCADE_SHADERS_PAGE} target="_blank" rel="noreferrer">ghostarcade.live/shaders</a>
            {' · '}
            <a href={GHOST_ARCADE_REPO} target="_blank" rel="noreferrer">github.com/riskcapital/ghost-arcade</a>
          </p>
          <p className="note">
            Licence: shaders are AGPL-3.0 unless otherwise noted; community
            submissions are MIT/CC0. Credit is shown per shader after
            install. BTVJ itself ships no Ghost Arcade shaders.
          </p>
          <div className="row">
            <input
              type="search"
              placeholder="Search shaders…"
              value={libSearch}
              onChange={(e) => { setLibSearch(e.target.value); setLibVisible(60) }}
            />
            <select
              value={libCategory}
              onChange={(e) => { setLibCategory(e.target.value); setLibVisible(60) }}
            >
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <button onClick={() => void loadCatalog()}>Refresh</button>
            <label className="status">
              Load into{' '}
              <select
                value={libraryDeck}
                onChange={(e) => setLibraryDeck(Number(e.target.value) as 0 | 1)}
              >
                <option value={0}>Deck A</option>
                <option value={1}>Deck B</option>
              </select>
            </label>
            <span className="status">
              {catalogStatus === 'loading' && 'Loading catalog…'}
              {catalogStatus === 'ok' && `${filteredCatalog.length} of ${catalog.length} shaders`}
              {catalogStatus === 'error' && 'Catalog failed to load'}
            </span>
          </div>
          {catalogStatus === 'error' && (
            <p className="error">
              {catalogError}{' '}
              <button onClick={() => void loadCatalog()}>Retry</button>
            </p>
          )}
          {libStatus && <p className="status">{libStatus}</p>}
          <h3>Browser preview</h3>
          <p className="note">
            Click 👁 Preview on an installed shader to audition it here
            before it hits a layer — rendered on selection only (316
            live thumbnails would melt the GPU, and the catalog has no
            thumbnail URLs).
          </p>
          <div className="cue-deck">
            <canvas ref={libPreviewCanvasRef} className="cue-canvas" />
            {libPreviewStatus && <p className="status">{libPreviewStatus}</p>}
            {libPreviewId && !libPreviewStatus && (
              <p className="status">
                Previewing {installed.find((m) => m.id === libPreviewId)?.name ?? libPreviewId}
                {' — '}this is a preview only; load it into a deck to use it live.
              </p>
            )}
            {!libPreviewId && <p className="note">Nothing previewing yet.</p>}
          </div>
          <div className="library-list">
            {catalogStatus === 'ok' && visibleCatalog.length === 0 && (
              <p className="note">No shaders match that search.</p>
            )}
            {visibleCatalog.map((entry) => {
              const isInstalled = installedIds.has(entry.id)
              const installing = installingFile === entry.file
              return (
                <div className="library-row tape-row" key={entry.file}>
                  <div className="library-info">
                    <strong>{entry.name}</strong>
                    <span className="library-meta">
                      {entry.category}
                      {entry.tags.length > 0 ? ` · ${entry.tags.join(', ')}` : ''}
                      {entry.featured ? ' · ★ featured' : ''}
                    </span>
                    <span className="library-file">{entry.file}</span>
                  </div>
                  {isInstalled ? (
                    <>
                      <button
                        onClick={() => setLibPreviewId(entry.id)}
                        title="Audition this shader in the Browser preview above"
                      >
                        👁 Preview
                      </button>
                      <button
                        onClick={() => setDeckShader(libraryDeck, entry.id)}
                      >
                        {decks[libraryDeck].shaderId === entry.id &&
                        decks[libraryDeck].kind === 'shader'
                          ? 'Selected ✓'
                          : `Load into Deck ${libraryDeck === 0 ? 'A' : 'B'}`}
                      </button>
                    </>
                  ) : (
                    <button
                      disabled={installing}
                      onClick={() => void installShader(entry)}
                    >
                      {installing ? 'Installing…' : 'Install'}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          {filteredCatalog.length > libVisible && (
            <button onClick={() => setLibVisible((v) => v + 120)}>
              Show more ({filteredCatalog.length - libVisible} remaining)
            </button>
          )}
          <p className="note">
            The catalog lists file name, category and tags. Description and
            credit come from each shader's own header and show after install.
            No thumbnails: the catalog does not provide thumbnail URLs.
          </p>
          <h3>Installed shaders</h3>
          {shadersDir && (
            <p className="note">Installed shaders live in: <code>{shadersDir}</code></p>
          )}
          {installed.length === 0 ? (
            <p className="note">Nothing installed yet — Install from the catalog above.</p>
          ) : (
            <div className="library-list installed-list">
              {installed.map((m) => (
                <div className="library-row tape-row" key={m.file}>
                  <div className="library-info">
                    <strong>{m.name}</strong>
                    <span className="library-meta">
                      {m.description || 'No description.'}
                      {m.credit ? ` — ${m.credit}` : ''}
                    </span>
                    <span className="library-file">{m.file}</span>
                  </div>
                  {m.error && <span className="error">{m.error}</span>}
                  <button onClick={() => setLibPreviewId(m.id)} title="Audition this shader in the Browser preview above">👁 Preview</button>
                  <button onClick={() => void uninstallShader(m.file)}>Uninstall</button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel vu-panel">
          <h2>Sound reactive</h2>
          <p className="note">Mic on/off lives here too — the meters stay on the performance screen.</p>
          <div className="row">
            {micOn ? (
              <button onClick={audio.stopMic}>Stop mic</button>
            ) : (
              <button onClick={() => void audio.startMic()}>Enable mic</button>
            )}
            <span className="status">
              Mic: {audio.micStatus}
              {audio.micError ? ` — ${audio.micError}` : ''}
            </span>
          </div>
          <p className="note">
            Bass → scale pulse &amp; beat · Treble → hue shift · Level → brightness.
            {!micOn && ' No mic: the preview runs a gentle idle pulse instead.'}
          </p>
          <div className="param-row">
            <label>Audio input</label>
            <select
              value={audio.deviceId}
              onChange={(e) => audio.setAudioDevice(e.target.value)}
            >
              <option value="">Default input</option>
              {audio.devices.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  {d.label || `Microphone ${i + 1}`}
                </option>
              ))}
            </select>
            <button onClick={() => void audio.refreshDevices()}>Refresh</button>
          </div>
          <p className="note">
            Changing the input takes effect immediately — if the mic is
            running it restarts on the new device. Device names appear
            once mic permission is granted.
          </p>
          <div className="param-row">
            <label>Sensitivity</label>
            <input
              type="range" min={0} max={2} step={0.05}
              value={audio.sensitivity}
              onChange={(e) => audio.setSensitivity(Number(e.target.value))}
            />
            <span className="value">{audio.sensitivity.toFixed(2)}</span>
          </div>
          <div className="param-row">
            <label>Smoothing</label>
            <input
              type="range" min={0} max={0.95} step={0.05}
              value={audio.smoothing}
              onChange={(e) => audio.setSmoothing(Number(e.target.value))}
            />
            <span className="value">{audio.smoothing.toFixed(2)}</span>
          </div>
        </section>

        <section className="panel">
          <h2>MIDI</h2>
          {!midi.supported && (
            <p className="note">Web MIDI is not available in this browser/window.</p>
          )}
          <div className="row">
            <select
              value={midi.selectedId}
              onChange={(e) => midi.setSelectedId(e.target.value)}
            >
              {midi.inputs.length === 0 && <option value="">No MIDI inputs found</option>}
              {midi.inputs.map((i) => (
                <option key={i.id} value={i.id}>{i.name}</option>
              ))}
            </select>
            <span className="status">
              {midi.learnTarget
                ? `Learning ${learnTargetLabel(midi.learnTarget)} — wiggle a MIDI knob or hit a pad…`
                : learnMode
                  ? 'Learn mode is on — click a control, then wiggle a MIDI knob or hit a pad.'
                  : 'Click LEARN up top, then click a control, then wiggle a MIDI knob or hit a pad. One bind per Learn press.'}
            </span>
          </div>
          <p className="note">
            Last MIDI:{' '}
            {midi.lastMessage
              ? `${midi.lastMessage.input} — ch ${midi.lastMessage.channel}, CC ${midi.lastMessage.cc}, value ${midi.lastMessage.value} (${midi.lastMessage.time})`
              : '—'}
          </p>
          <p className="note">Mappings are saved to localStorage and restored on launch.</p>
          <div className="row">
            <span className="status">
              {Object.keys(midi.mappings).length} CC mapping
              {Object.keys(midi.mappings).length === 1 ? '' : 's'} ·{' '}
              {Object.keys(midi.noteMappings).length} note mapping
              {Object.keys(midi.noteMappings).length === 1 ? '' : 's'}
            </span>
            <button
              onClick={() => midi.clearAllMappings()}
              disabled={
                Object.keys(midi.mappings).length === 0 &&
                Object.keys(midi.noteMappings).length === 0
              }
            >
              Clear all MIDI mappings
            </button>
          </div>
          <p className="note">
            Individual bindings are cleared from the CC ✕ / Note ✕ chips
            next to each parameter on the performance screen.
          </p>
        </section>

        <section className="panel">
          <h2>Video &amp; camera</h2>
          <p className="note">
            Which camera a camera deck opens. A deck already running keeps
            its camera until it restarts — switch the deck to a shader and
            back, or restart the app, to pick up a new camera.
          </p>
          <div className="param-row">
            <label>Camera</label>
            <select
              value={cameraDeviceId}
              onChange={(e) => setCameraDevice(e.target.value)}
            >
              <option value="">Default camera</option>
              {mediaDevices
                .filter((d) => d.kind === 'videoinput')
                .map((d, i) => (
                  <option key={d.deviceId || i} value={d.deviceId}>
                    {d.label || `Camera ${i + 1}`}
                  </option>
                ))}
            </select>
            <button onClick={() => void refreshMediaDevices()}>Refresh</button>
          </div>
          <p className="note">
            Camera names appear once camera permission is granted. The
            output window opens the same camera itself — if your camera
            can only be opened once, the output deck may stay black.
          </p>
        </section>

        <section className="panel mapping-panel">
          <h2>Mapping — Projection</h2>
          <p className="note">
            Corner-pin the output to real surfaces. The warp is a real
            homography in the output pass — the mix is drawn through
            each surface&apos;s four corners, so it works on the
            projector, not just in the preview. Mapping is saved with
            each scene, so a venue&apos;s mapping comes back with the
            look. Full corner dragging happens on the performance
            screen with the ◈ Map toggle.
          </p>
          <div className="row">
            <label className="toggle">
              <input
                type="checkbox"
                checked={mapping.enabled}
                onChange={(e) => updateMapping((m) => ({ ...m, enabled: e.target.checked }))}
              />{' '}
              Mapping on
            </label>
            <label className="toggle">
              <input
                type="checkbox"
                checked={mapping.showWireframe}
                onChange={(e) => updateMapping((m) => ({ ...m, showWireframe: e.target.checked }))}
              />{' '}
              Show wireframe
            </label>
            <span className="status">
              {mapping.surfaces.filter((s) => s.enabled).length} of {mapping.surfaces.length} surface(s) live
            </span>
            <button
              onClick={() => {
                const s = validSurface(null, `Surface ${mapping.surfaces.length + 1}`)
                updateMapping((m) => ({ ...m, surfaces: [...m.surfaces, s], selectedId: s.id }))
              }}
            >
              ＋ Add surface
            </button>
          </div>
          <div className="surface-list">
            {mapping.surfaces.map((s) => (
              <div
                key={s.id}
                className={`surface-row ${s.id === mapping.selectedId ? 'surface-active' : ''}`}
              >
                <input
                  type="text"
                  value={s.name}
                  onChange={(e) =>
                    updateMapping((m) => ({
                      ...m,
                      surfaces: m.surfaces.map((x) => (x.id === s.id ? { ...x, name: e.target.value } : x)),
                    }))
                  }
                  aria-label="Surface name"
                />
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={s.enabled}
                    onChange={(e) =>
                      updateMapping((m) => ({
                        ...m,
                        surfaces: m.surfaces.map((x) => (x.id === s.id ? { ...x, enabled: e.target.checked } : x)),
                      }))
                    }
                  />{' '}
                  On
                </label>
                <select
                  value={s.source}
                  onChange={(e) =>
                    updateMapping((m) => ({
                      ...m,
                      surfaces: m.surfaces.map((x) =>
                        x.id === s.id ? { ...x, source: e.target.value as MapSurface['source'] } : x,
                      ),
                    }))
                  }
                  aria-label="Surface source"
                >
                  <option value="mix">Mix (all layers)</option>
                  <option value="deckA">Layer A only</option>
                  <option value="deckB">Layer B only</option>
                  <option value="deckC">Layer C only</option>
                  <option value="deckD">Layer D only</option>
                </select>
                <button onClick={() => updateMapping((m) => ({ ...m, selectedId: s.id }))}>
                  {s.id === mapping.selectedId ? 'Selected ✓' : 'Edit'}
                </button>
                <button
                  disabled={mapping.surfaces.length <= 1}
                  onClick={() =>
                    updateMapping((m) => {
                      const next = m.surfaces.filter((x) => x.id !== s.id)
                      return { ...m, surfaces: next, selectedId: next[0]?.id ?? null }
                    })
                  }
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
          {selectedSurface && (
            <>
              <h3>Surface — {selectedSurface.name}</h3>
              <div className="param-row">
                <label>Brightness</label>
                <input
                  type="range" min={0} max={2} step={0.01} value={selectedSurface.brightness}
                  onChange={(e) => updateSelectedSurface({ brightness: Number(e.target.value) })}
                />
                <span className="value">{selectedSurface.brightness.toFixed(2)}</span>
                <label>Gamma</label>
                <input
                  type="range" min={0.25} max={3} step={0.01} value={selectedSurface.gamma}
                  onChange={(e) => updateSelectedSurface({ gamma: Number(e.target.value) })}
                />
                <span className="value">{selectedSurface.gamma.toFixed(2)}</span>
              </div>
              <h3>Input rect — {selectedSurface.name}</h3>
              <p className="note">
                Which part of the canvas this surface samples (input
                selection). The corners stay as the output placement.
                0..1 in canvas UV — e.g. x 0.5, w 0.5 takes the right half.
              </p>
              <div className="param-row">
                <label>X</label>
                <input type="range" min={0} max={1} step={0.01} value={selectedSurface.inputRect.x}
                  onChange={(e) => updateSelectedSurface({ inputRect: { ...selectedSurface.inputRect, x: Number(e.target.value) } })} />
                <span className="value">{selectedSurface.inputRect.x.toFixed(2)}</span>
                <label>Y</label>
                <input type="range" min={0} max={1} step={0.01} value={selectedSurface.inputRect.y}
                  onChange={(e) => updateSelectedSurface({ inputRect: { ...selectedSurface.inputRect, y: Number(e.target.value) } })} />
                <span className="value">{selectedSurface.inputRect.y.toFixed(2)}</span>
                <label>W</label>
                <input type="range" min={0.05} max={1} step={0.01} value={selectedSurface.inputRect.w}
                  onChange={(e) => updateSelectedSurface({ inputRect: { ...selectedSurface.inputRect, w: Number(e.target.value) } })} />
                <span className="value">{selectedSurface.inputRect.w.toFixed(2)}</span>
                <label>H</label>
                <input type="range" min={0.05} max={1} step={0.01} value={selectedSurface.inputRect.h}
                  onChange={(e) => updateSelectedSurface({ inputRect: { ...selectedSurface.inputRect, h: Number(e.target.value) } })} />
                <span className="value">{selectedSurface.inputRect.h.toFixed(2)}</span>
              </div>
              <div className="row">
                <label className="status">
                  Rotation{' '}
                  <select
                    value={selectedSurface.rotation}
                    onChange={(e) => updateSelectedSurface({ rotation: Number(e.target.value) as 0 | 90 | 270 })}
                    aria-label="Input rotation"
                  >
                    <option value={0}>0°</option>
                    <option value={90}>90°</option>
                    <option value={270}>270°</option>
                  </select>
                </label>
                <label className="status">
                  Fit{' '}
                  <select
                    value={selectedSurface.fit}
                    onChange={(e) =>
                      updateSelectedSurface({ fit: e.target.value as MapSurface['fit'] })
                    }
                    aria-label="Surface fit mode"
                    title="How this surface's input fits its output quad: Stretch warps, Fill crops with no distortion, Fit shows the whole input letterboxed"
                  >
                    <option value="stretch">Stretch — warp to the quad</option>
                    <option value="fill">Fill — crop, no distortion</option>
                    <option value="fit">Fit — whole input, letterboxed</option>
                  </select>
                </label>
                <button
                  onClick={() => updateSelectedSurface((surf) => matchOutputShape(surf))}
                  title="Set this surface's input rect to match its output quad's aspect — the pixel-perfect LED shortcut"
                >
                  ▣ Match Output Shape
                </button>
                <span className="status">For rotated LED panels, rotate the input here — the output quad stays put.</span>
              </div>
              <div className="param-row">
                <label>CRT curl</label>
                <input
                  type="range" min={0} max={1} step={0.01} value={selectedSurface.curl}
                  onChange={(e) => updateSelectedSurface({ curl: Number(e.target.value) })}
                />
                <span className="value">{selectedSurface.curl.toFixed(2)}</span>
                <span className="status">Barrel distortion, curved-CRT style — same curve as the Scanlines pedal.</span>
              </div>
              <div className="param-row">
                <label>Edge blend L</label>
                <input
                  type="range" min={0} max={0.5} step={0.01} value={selectedSurface.blend.left}
                  onChange={(e) => updateSelectedSurface({ blend: { ...selectedSurface.blend, left: Number(e.target.value) } })}
                />
                <span className="value">{selectedSurface.blend.left.toFixed(2)}</span>
                <label>Edge blend R</label>
                <input
                  type="range" min={0} max={0.5} step={0.01} value={selectedSurface.blend.right}
                  onChange={(e) => updateSelectedSurface({ blend: { ...selectedSurface.blend, right: Number(e.target.value) } })}
                />
                <span className="value">{selectedSurface.blend.right.toFixed(2)}</span>
              </div>
              <div className="param-row">
                <label>Edge blend T</label>
                <input
                  type="range" min={0} max={0.5} step={0.01} value={selectedSurface.blend.top}
                  onChange={(e) => updateSelectedSurface({ blend: { ...selectedSurface.blend, top: Number(e.target.value) } })}
                />
                <span className="value">{selectedSurface.blend.top.toFixed(2)}</span>
                <label>Edge blend B</label>
                <input
                  type="range" min={0} max={0.5} step={0.01} value={selectedSurface.blend.bottom}
                  onChange={(e) => updateSelectedSurface({ blend: { ...selectedSurface.blend, bottom: Number(e.target.value) } })}
                />
                <span className="value">{selectedSurface.blend.bottom.toFixed(2)}</span>
              </div>
              <p className="note">
                Edge blend fades the picture to black at that edge of the surface — overlap two
                projectors on the same wall and the seam disappears into the fade.
              </p>
              <h3>Mask — {selectedSurface.name}</h3>
              <div className="param-row">
                <label>Mask source</label>
                <select
                  value={selectedSurface.mask.source}
                  onChange={(e) =>
                    updateSelectedSurface({
                      mask: { ...selectedSurface.mask, source: e.target.value as MaskSource },
                    })
                  }
                >
                  <option value="shape">Shape (rect / ellipse / polygon)</option>
                  <option value="luma">Luma key — this picture&apos;s brightness</option>
                  <option value="deckA">Deck A as the mask</option>
                  <option value="deckB">Deck B as the mask</option>
                </select>
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={selectedSurface.mask.invert}
                    onChange={(e) =>
                      updateSelectedSurface({ mask: { ...selectedSurface.mask, invert: e.target.checked } })
                    }
                  />{' '}
                  Invert
                </label>
                <label>Feather</label>
                <input
                  type="range" min={0} max={0.25} step={0.005} value={selectedSurface.mask.feather}
                  onChange={(e) =>
                    updateSelectedSurface({ mask: { ...selectedSurface.mask, feather: Number(e.target.value) } })
                  }
                />
                <span className="value">{selectedSurface.mask.feather.toFixed(3)}</span>
              </div>
              {selectedSurface.mask.source === 'shape' && (
                <>
                  <div className="param-row">
                    <label>Shape</label>
                    <select
                      value={selectedSurface.mask.shape}
                      onChange={(e) =>
                        updateSelectedSurface({
                          mask: { ...selectedSurface.mask, shape: e.target.value as MaskShapeKind },
                        })
                      }
                    >
                      <option value="none">None</option>
                      <option value="rect">Rectangle</option>
                      <option value="ellipse">Ellipse</option>
                      <option value="polygon">Polygon</option>
                    </select>
                  </div>
                  {selectedSurface.mask.shape === 'rect' && (
                    <div className="param-row">
                      <label>X</label>
                      <input type="range" min={0} max={1} step={0.01} value={selectedSurface.mask.rect.x}
                        onChange={(e) => updateSelectedSurface({ mask: { ...selectedSurface.mask, rect: { ...selectedSurface.mask.rect, x: Number(e.target.value) } } })} />
                      <label>Y</label>
                      <input type="range" min={0} max={1} step={0.01} value={selectedSurface.mask.rect.y}
                        onChange={(e) => updateSelectedSurface({ mask: { ...selectedSurface.mask, rect: { ...selectedSurface.mask.rect, y: Number(e.target.value) } } })} />
                      <label>W</label>
                      <input type="range" min={0.05} max={1} step={0.01} value={selectedSurface.mask.rect.w}
                        onChange={(e) => updateSelectedSurface({ mask: { ...selectedSurface.mask, rect: { ...selectedSurface.mask.rect, w: Number(e.target.value) } } })} />
                      <label>H</label>
                      <input type="range" min={0.05} max={1} step={0.01} value={selectedSurface.mask.rect.h}
                        onChange={(e) => updateSelectedSurface({ mask: { ...selectedSurface.mask, rect: { ...selectedSurface.mask.rect, h: Number(e.target.value) } } })} />
                    </div>
                  )}
                  {selectedSurface.mask.shape === 'ellipse' && (
                    <div className="param-row">
                      <label>CX</label>
                      <input type="range" min={0} max={1} step={0.01} value={selectedSurface.mask.ellipse.cx}
                        onChange={(e) => updateSelectedSurface({ mask: { ...selectedSurface.mask, ellipse: { ...selectedSurface.mask.ellipse, cx: Number(e.target.value) } } })} />
                      <label>CY</label>
                      <input type="range" min={0} max={1} step={0.01} value={selectedSurface.mask.ellipse.cy}
                        onChange={(e) => updateSelectedSurface({ mask: { ...selectedSurface.mask, ellipse: { ...selectedSurface.mask.ellipse, cy: Number(e.target.value) } } })} />
                      <label>RX</label>
                      <input type="range" min={0.05} max={0.5} step={0.01} value={selectedSurface.mask.ellipse.rx}
                        onChange={(e) => updateSelectedSurface({ mask: { ...selectedSurface.mask, ellipse: { ...selectedSurface.mask.ellipse, rx: Number(e.target.value) } } })} />
                      <label>RY</label>
                      <input type="range" min={0.05} max={0.5} step={0.01} value={selectedSurface.mask.ellipse.ry}
                        onChange={(e) => updateSelectedSurface({ mask: { ...selectedSurface.mask, ellipse: { ...selectedSurface.mask.ellipse, ry: Number(e.target.value) } } })} />
                    </div>
                  )}
                  {selectedSurface.mask.shape === 'polygon' && (
                    <>
                      <p className="note">
                        {selectedSurface.mask.points.length} point(s) — click on the preview in Map
                        mode to add points (up to 8), or remove them here.
                      </p>
                      <div className="row">
                        <button
                          onClick={() => {
                            setPolyAddMode(true)
                            setMapMode(true)
                            setView('performance')
                          }}
                        >
                          {polyAddMode ? 'Click the preview to add points…' : 'Add points on preview'}
                        </button>
                        <button
                          onClick={() => {
                            setPolyAddMode(false)
                            updateSelectedSurface({
                              mask: {
                                ...selectedSurface.mask,
                                points: selectedSurface.mask.points.slice(0, -1),
                              },
                            })
                          }}
                          disabled={selectedSurface.mask.points.length <= 3}
                        >
                          Remove last point
                        </button>
                      </div>
                      <div className="row">
                        {selectedSurface.mask.points.map((p, i) => (
                          <span key={i} className="status">
                            {i + 1}: {p.x.toFixed(2)}, {p.y.toFixed(2)}
                          </span>
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}
              {(selectedSurface.mask.source === 'luma' ||
                selectedSurface.mask.source === 'deckA' ||
                selectedSurface.mask.source === 'deckB') && (
                <div className="param-row">
                  <label>Threshold</label>
                  <input
                    type="range" min={0} max={1} step={0.01} value={selectedSurface.mask.threshold}
                    onChange={(e) =>
                      updateSelectedSurface({ mask: { ...selectedSurface.mask, threshold: Number(e.target.value) } })
                    }
                  />
                  <span className="value">{selectedSurface.mask.threshold.toFixed(2)}</span>
                  <label>Softness</label>
                  <input
                    type="range" min={0} max={0.5} step={0.01} value={selectedSurface.mask.softness}
                    onChange={(e) =>
                      updateSelectedSurface({ mask: { ...selectedSurface.mask, softness: Number(e.target.value) } })
                    }
                  />
                  <span className="value">{selectedSurface.mask.softness.toFixed(2)}</span>
                  <span className="status">
                    {selectedSurface.mask.source === 'luma'
                      ? 'Keeps the bright parts of this surface’s own picture; dark parts go black.'
                      : 'Uses the other deck’s picture as a live key — move the deck and the mask moves.'}
                  </span>
                </div>
              )}
              <h3>Quirky warp — {selectedSurface.name}</h3>
              <div className="param-row">
                <label>Worn tape</label>
                <input
                  type="range" min={0} max={1} step={0.01} value={selectedSurface.wobble}
                  onChange={(e) => updateSelectedSurface({ wobble: Number(e.target.value) })}
                />
                <span className="value">{selectedSurface.wobble.toFixed(2)}</span>
                <span className="status">The quad drifts and jumps like a bad VHS — on purpose.</span>
              </div>
              <div className="param-row">
                <label>Beat-warp</label>
                <input
                  type="range" min={0} max={1} step={0.01} value={selectedSurface.beatWarp}
                  onChange={(e) => updateSelectedSurface({ beatWarp: Number(e.target.value) })}
                />
                <span className="value">{selectedSurface.beatWarp.toFixed(2)}</span>
                <span className="status">Corners breathe on the beat. Subtle at 0.2, wild at 1.</span>
              </div>
            </>
          )}
          <h3>Mapping tapes</h3>
          <p className="note">
            Save a whole mapping as a tape, spine label and all. Slot a tape in and the venue&apos;s
            mapping is back — corners, masks, blend, the lot.
          </p>
          <div className="row">
            <input
              type="text"
              placeholder="Tape name… (e.g. Crown — main wall)"
              value={tapeName}
              onChange={(e) => setTapeName(e.target.value)}
            />
            <button
              onClick={() => {
                const tape = newTape(tapeName, mappingRef.current, tapes.length)
                const next = [...tapes, tape]
                setTapes(next)
                saveTapes(next)
                setTapeName('')
              }}
            >
              📼 Save current mapping as tape
            </button>
          </div>
          {tapes.length === 0 ? (
            <p className="note">No tapes yet — save one and it will live here.</p>
          ) : (
            <div className="library-list">
              {tapes.map((t) => (
                <div className="library-row tape-row" key={t.id}>
                  <span
                    className="tape-spine"
                    style={{ background: t.colour }}
                    aria-hidden
                  />
                  <div className="library-info">
                    <strong>{t.name}</strong>
                    <span className="library-meta">
                      {t.mapping.surfaces.length} surface(s)
                      {t.created ? ` · ${new Date(t.created).toLocaleDateString()}` : ''}
                    </span>
                  </div>
                  <button
                    onClick={() => setMapping(JSON.parse(JSON.stringify(t.mapping)) as MappingState)}
                  >
                    Slot in
                  </button>
                  <button
                    onClick={() => {
                      const next = tapes.filter((x) => x.id !== t.id)
                      setTapes(next)
                      saveTapes(next)
                    }}
                  >
                    Eject ✕
                  </button>
                </div>
              ))}
            </div>
          )}
          <h3>Panel grid — LED wall helper</h3>
          <p className="note">
            Given a panel size and a layout, generate one surface per
            live panel (dead tiles get no surface). Each surface samples
            its panel&apos;s rectangle of the canvas and lands in the
            matching place on the output, gaps left black.
          </p>
          <div className="row">
            <label>Panel <input type="number" min={8} max={1024} value={panelSpec.panelW} onChange={(e) => setPanelSpec({ ...panelSpec, panelW: Number(e.target.value) || 128 })} aria-label="Panel width px" /> × <input type="number" min={8} max={1024} value={panelSpec.panelH} onChange={(e) => setPanelSpec({ ...panelSpec, panelH: Number(e.target.value) || 128 })} aria-label="Panel height px" /> px</label>
            <label>Across <input type="number" min={1} max={64} value={panelSpec.across} onChange={(e) => setPanelSpec({ ...panelSpec, across: Number(e.target.value) || 1 })} aria-label="Panels across" /></label>
            <label>Down <input type="number" min={1} max={64} value={panelSpec.down} onChange={(e) => setPanelSpec({ ...panelSpec, down: Number(e.target.value) || 1 })} aria-label="Panels down" /></label>
            <label>Gap <input type="number" min={0} max={256} value={panelSpec.gap} onChange={(e) => setPanelSpec({ ...panelSpec, gap: Number(e.target.value) || 0 })} aria-label="Gap px" /> px</label>
            <label>Dead tiles <input type="text" placeholder="e.g. 2,1" value={panelSpec.dead} onChange={(e) => setPanelSpec({ ...panelSpec, dead: e.target.value })} aria-label="Dead tiles as col,row" /></label>
          </div>
          <div className="row">
            <button
              onClick={() => {
                const spec = {
                  panelW: panelSpec.panelW, panelH: panelSpec.panelH,
                  panelsAcross: panelSpec.across, panelsDown: panelSpec.down,
                  gap: panelSpec.gap,
                  deadTiles: panelSpec.dead.split(/[,;\s]+/).filter(Boolean),
                }
                const total = panelGridTotal(spec)
                const rects = panelGridRects(spec)
                const surfaces = rects.map((r) => {
                  const surf = validSurface(null, r.name)
                  return { ...surf, inputRect: r.inputRect, corners: r.corners }
                })
                updateMapping((m) => ({ ...m, surfaces, selectedId: surfaces[0]?.id ?? null, enabled: true }))
                setCanvas({ ...canvasRef.current, preset: 'custom', width: total.width, height: total.height })
              }}
            >
              ▦ Generate {panelSpec.across}×{panelSpec.down} grid + set canvas to wall size
            </button>
            <span className="status">
              Wall size: {panelSpec.across * panelSpec.panelW + (panelSpec.across - 1) * panelSpec.gap} × {panelSpec.down * panelSpec.panelH + (panelSpec.down - 1) * panelSpec.gap} px
              {' · '}dead tiles are &quot;col,row&quot; (0-based), comma-separated.
            </span>
          </div>
        </section>

        <section className="panel output-panel">
          <h2>Output — Transport</h2>
          <div className="row transport-row">
            <select
              value={outputDisplayId}
              onChange={(e) => setOutputDisplayId(Number(e.target.value) || '')}
            >
              {displays.length === 0 && <option value="">No displays (Electron only)</option>}
              {displays.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label} — {d.bounds.width}×{d.bounds.height}
                  {d.primary ? ' (primary)' : ' (external)'}
                </option>
              ))}
            </select>
            <button className="transport-play" onClick={() => void showOutput()}>▶ Show output</button>
            <button className="transport-stop" onClick={() => void hideOutput()}>■ Hide</button>
            <button className="transport-fullscreen" onClick={() => void toggleFullscreen()}>⛶ Toggle fullscreen</button>
          </div>
          <p className="note">
            Output state:{' '}
            {outputState
              ? `${outputState.visible ? 'visible' : 'hidden'}, fullscreen: ${outputState.fullscreen ? 'yes' : 'no'}, ${outputState.displayCount} display(s)`
              : '—'}
            {' '}The output window goes fullscreen on the selected (external if present) display.
          </p>
          <div className="row">
            <button className="transport-play" onClick={() => void showOutput2()}>▶ Second output (windowed, {canvasState.width}×{canvasState.height})</button>
            <button className="transport-stop" onClick={() => void hideOutput2()}>■ Hide second output</button>
            <span className="status">
              Second output: {output2State ? (output2State.visible ? 'visible' : 'hidden') : '—'}
              {' · '}Same picture as the main output, at canvas size.
            </span>
          </div>

          <h3>Recording</h3>
          <p className="note">
            The ● Record mix button is on the performance screen, under
            the preview. Recordings are .webm files (VP9/VP8, not MP4)
            of the mix preview — the identical mix to the output window.
            In the Electron app a Save dialog asks where to put the file;
            in a browser tab it downloads instead. Long takes are held in
            memory until you stop, so keep takes reasonable.
            {!recorder.supported && ' MediaRecorder is not available in this window.'}
          </p>

          <h3>Syphon / Spout</h3>
          <div className="row">
            <label className="toggle">
              <input
                type="checkbox"
                checked={syphonOn}
                onChange={(e) => void toggleSyphon(e.target.checked)}
              />{' '}
              Enable Syphon (Mac) / Spout (Windows)
            </label>
          </div>
          <p className="note">
            Stub in v0.1: this toggle is recorded but does nothing yet. Real output will
            come via <code>@napolab/texture-bridge</code> (Electron 40+ shared textures).
          </p>

          <h3>NDI</h3>
          <div className="row">
            <button onClick={() => void toggleNdi()}>
              {ndiOn ? 'Stop NDI helper' : 'Start NDI helper'}
            </button>
            <span className="status">{ndiStatus || 'Helper not built yet (see README).'}</span>
          </div>
          <p className="note">
            Electron spawns <code>crates/ndi-bridge</code> in the background when it exists.
            Until the NDI SDK is wired in, the helper is a stub that prints a TODO.
          </p>
        </section>

        <section className="panel satellite-panel">
          <h2>Satellite Screens — spare screens, one big display</h2>
          <p className="note">
            The canvas is sliced into a grid of tiles. Each old phone,
            tablet or laptop on the same Wi-Fi network opens its tile
            in a browser, fullscreen — arrange the screens in the
            same grid and the pile becomes one big display. Built-in
            server, LAN-only: nothing leaves your local network, no
            cloud, no new service, no install on the satellite
            devices — just a web page.
          </p>
          <div className="row">
            <button
              className={satelliteStatus?.running ? 'transport-stop' : 'transport-play'}
              disabled={!hasBridge}
              onClick={() => {
                if (satelliteStatus?.running) void stopSatellite()
                else void startSatellite(satellite)
              }}
            >
              {satelliteStatus?.running ? '■ Stop satellite server' : '▶ Start satellite server'}
            </button>
            {satelliteStatus?.running && satellite.port !== satelliteStatus.port && (
              <button onClick={() => void startSatellite(satellite)}>
                ↻ Restart on port {satellite.port}
              </button>
            )}
            <label>
              Port{' '}
              <input
                type="number" min={1024} max={65535} step={1} value={satellite.port}
                onChange={(e) => setSatellite({ ...satellite, port: Math.max(1024, Number(e.target.value) || 8931) })}
                aria-label="Satellite server port"
              />
            </label>
            <span className="status">
              {satelliteStatus?.running
                ? `● Running — ${satelliteStatus.totalClients} device${satelliteStatus.totalClients === 1 ? '' : 's'} connected, ${tileCount(satellite)} tile${tileCount(satellite) === 1 ? '' : 's'}`
                : hasBridge
                  ? 'Server off'
                  : 'Needs the Electron app (not a plain browser tab).'}
            </span>
          </div>
          {satError && <p className="error">⚠ {satError}</p>}
          {satelliteStatus?.running && (
            <div className="row">
              <span className="status">
                Join: <code>{satelliteJoinUrl(satelliteStatus.lanIp, satelliteStatus.port)}</code>
              </span>
              <button
                onClick={() => {
                  const url = satelliteJoinUrl(satelliteStatus.lanIp, satelliteStatus.port)
                  const done = () => {
                    setSatCopied('Join link copied.')
                    window.setTimeout(() => setSatCopied(''), 2000)
                  }
                  if (navigator.clipboard?.writeText) {
                    void navigator.clipboard.writeText(url).then(done).catch(() => setSatCopied('Copy failed — select the link text instead.'))
                  } else {
                    setSatCopied('Copy failed — select the link text instead.')
                  }
                }}
              >
                Copy join link
              </button>
              {satCopied && <span className="status">{satCopied}</span>}
            </div>
          )}
          <div className="param-row">
            <label>Tile grid</label>
            <label>
              Cols{' '}
              <input
                type="number" min={1} max={4} step={1} value={satellite.cols}
                onChange={(e) => {
                  const next = { ...satellite, cols: Math.min(4, Math.max(1, Number(e.target.value) || 1)) }
                  setSatellite(next)
                  if (satelliteStatus?.running) void startSatellite(next)
                }}
                aria-label="Tile grid columns"
              />
            </label>
            <label>
              Rows{' '}
              <input
                type="number" min={1} max={4} step={1} value={satellite.rows}
                onChange={(e) => {
                  const next = { ...satellite, rows: Math.min(4, Math.max(1, Number(e.target.value) || 1)) }
                  setSatellite(next)
                  if (satelliteStatus?.running) void startSatellite(next)
                }}
                aria-label="Tile grid rows"
              />
            </label>
            <span className="status">
              {satellite.cols} × {satellite.rows} = {tileCount(satellite)} tile{tileCount(satellite) === 1 ? '' : 's'} over the {canvasState.width} × {canvasState.height} canvas. Tile 1 is top-left, numbered row-major.
            </span>
          </div>
          <div
            className="sat-grid"
            style={{ gridTemplateColumns: `repeat(${satellite.cols}, 1fr)` }}
            aria-label={`Tile grid preview, ${satellite.cols} by ${satellite.rows}`}
          >
            {Array.from({ length: tileCount(satellite) }, (_, i) => i + 1).map((n) => (
              <div
                key={n}
                className={`sat-tile${(satelliteStatus?.clients[n] ?? 0) > 0 ? ' sat-tile-live' : ''}`}
                title={`Tile ${n}${(satelliteStatus?.clients[n] ?? 0) > 0 ? ` — ${satelliteStatus!.clients[n]} connected` : ' — no device yet'}`}
              >
                {n}
                {(satelliteStatus?.clients[n] ?? 0) > 0 && <span className="sat-dot" />}
              </div>
            ))}
          </div>
          <div className="param-row">
            <label>Frame rate</label>
            <select
              value={satellite.fps}
              onChange={(e) => setSatellite({ ...satellite, fps: Number(e.target.value) as 10 | 15 | 30 })}
              aria-label="Satellite frame rate"
            >
              <option value={10}>10 fps — lightest on Wi-Fi</option>
              <option value={15}>15 fps — default</option>
              <option value={30}>30 fps — smoothest, hungriest</option>
            </select>
            <span className="status">Per tile, downscaled to at most 640 px wide. The mix keeps running locally at full rate.</span>
          </div>
          <div className="param-row">
            <label>JPEG quality</label>
            <input
              type="range" min={0.3} max={0.95} step={0.05} value={satellite.quality}
              onChange={(e) => setSatellite({ ...satellite, quality: Number(e.target.value) })}
              aria-label="Satellite JPEG quality"
            />
            <span className="status">{Math.round(satellite.quality * 100)}% — lower is lighter on Wi-Fi, higher is cleaner.</span>
          </div>
          {satelliteStatus?.running && (
            <div>
              <h3>Per-tile links</h3>
              <p className="note">Open one link per device, in any browser. Tap a satellite screen to cycle to the next tile.</p>
              <ul className="sat-links">
                {Array.from({ length: tileCount(satellite) }, (_, i) => i + 1).map((n) => (
                  <li key={n}>
                    <span className="status">
                      Tile {n}: <code>{satelliteTileUrl(satelliteStatus.lanIp, satelliteStatus.port, n)}</code>
                      {' · '}{satelliteStatus.clients[n] ?? 0} connected
                    </span>{' '}
                    <button
                      onClick={() => {
                        const url = satelliteTileUrl(satelliteStatus.lanIp, satelliteStatus.port, n)
                        if (navigator.clipboard?.writeText) {
                          void navigator.clipboard.writeText(url).then(() => {
                            setSatCopied(`Tile ${n} link copied.`)
                            window.setTimeout(() => setSatCopied(''), 2000)
                          }).catch(() => setSatCopied('Copy failed — select the link text instead.'))
                        }
                      }}
                    >
                      Copy
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="note">
            Limits, stated honestly: satellites lag the main output by
            a few hundred ms over Wi-Fi — do not expect frame-perfect
            sync. Tiles are a fixed grid over the canvas (no manual
            placement, no camera-calibration photo). LAN-only: a
            device has to be on the same network, and the server
            stops when BTVJ quits.
          </p>
        </section>
      </div>

      <div className={view === 'lab' ? 'lab-view' : 'lab-view view-hidden'}>
        <section className="panel lab-intro">
          <h2>FX Lab — v0.6 Phase 2</h2>
          <p className="note">
            Cue monitor, animation, presets, palette, lyrics and media
            tools. The show keeps running behind this screen — the
            preview, output and audio never stop.
          </p>
          <div className="row">
            <button className="settings-button" onClick={() => setView('performance')}>
              ← Back to performance
            </button>
            <button className="settings-button" onClick={doUndo} disabled={undoSize === 0}>
              ↩ Undo{undoSize > 0 ? ` (${undoSize})` : ''}
            </button>
            <span className="status">
              Undo is session-only (Ctrl+Z) — it covers scene fires,
              pedal add/remove/move, preset fires and deck source
              changes. Sliders are not snapshotted.
            </span>
          </div>
        </section>

        <section className="panel cue-panel">
          <h2>🎧 Cue Monitor — preview before live</h2>
          <p className="note">
            Audition any layer here before it goes live — DJ
            headphone-cueing for video. The mix preview and the output
            are untouched by the cue.
          </p>
          <div className="row">
            {([0, 1, 2, 3] as const).map((i) => (
              <button
                key={i}
                className={cueLayer === i ? 'cue-active' : ''}
                onClick={() => setCueLayer(cueLayer === i ? null : i)}
              >
                {cueLayer === i ? `Cued: Layer ${LAYER_LABELS[i]} ✓` : `Cue Layer ${LAYER_LABELS[i]}`}
              </button>
            ))}
            <button disabled={cueLayer === null} onClick={() => setCueLayer(null)}>Clear cue</button>
          </div>
          <div className="cue-deck">
            <canvas ref={cueCanvasRef} className="cue-canvas" />
            {cueLayer === null && (
              <p className="note">No layer cued — pick one above, or hit 🎧 Cue on a Layer card.</p>
            )}
          </div>
        </section>

        <section className="panel anim-panel">
          <h2>🎛 Animation, Macros &amp; FFT</h2>
          <p className="note">
            Animate any knob on a loop, drive knobs from the mic, or
            tie one dial to many knobs. Animated values are per-frame
            only — your knobs never move.
          </p>
          <h3>Macro dials — one dial, many knobs (MIDI-learnable)</h3>
          {animation.macros.map((macro, mi) => (
            <div className="macro-row" key={macro.id}>
              <input
                type="text"
                value={macro.name}
                aria-label={`Macro ${mi + 1} name`}
                onChange={(e) =>
                  updateAnimation((a) => ({
                    ...a,
                    macros: a.macros.map((m, j) =>
                      j === mi ? { ...m, name: e.target.value.slice(0, 24) } : m,
                    ),
                  }))
                }
              />
              <span
                className={`macro-dial${learnCls(learnMode, midi.learnTarget, `macro:${mi}`)}`}
                {...learnArmProps(midi, learnMode, `macro:${mi}`)}
                title={learnMode ? `Click to arm ${macro.name} for MIDI Learn` : undefined}
              >
                <input
                  type="range" min={0} max={1} step={0.01} value={macro.value}
                  aria-label={`${macro.name} value`}
                  onChange={(e) =>
                    updateAnimation((a) => ({
                      ...a,
                      macros: a.macros.map((m, j) =>
                        j === mi ? { ...m, value: Number(e.target.value) } : m,
                      ),
                    }))
                  }
                />
                <span className="value">{macro.value.toFixed(2)}</span>
              </span>
              {boundCc(midi, `macro:${mi}`) !== undefined && (
                <button
                  className="unbind"
                  title={`CC ${boundCc(midi, `macro:${mi}`)} bound — click to clear`}
                  onClick={() => midi.clearMapping(Number(boundCc(midi, `macro:${mi}`)))}
                >
                  CC {boundCc(midi, `macro:${mi}`)} ✕
                </button>
              )}
              {macro.links.map((l, li) => (
                <span className="cue-chip" key={`${l.target}-${li}`}>
                  {resolveTarget(l.target, decks, installed)?.label ?? l.target}
                  <input
                    type="range" min={-1} max={1} step={0.05} value={l.amount}
                    aria-label="Link amount"
                    onChange={(e) =>
                      updateAnimation((a) => ({
                        ...a,
                        macros: a.macros.map((m, j) =>
                          j === mi
                            ? { ...m, links: m.links.map((x, k) => (k === li ? { ...x, amount: Number(e.target.value) } : x)) }
                            : m,
                        ),
                      }))
                    }
                  />
                  <span className="value">×{l.amount.toFixed(2)}</span>
                  <button
                    className="cue-x"
                    onClick={() =>
                      updateAnimation((a) => ({
                        ...a,
                        macros: a.macros.map((m, j) =>
                          j === mi ? { ...m, links: m.links.filter((_, k) => k !== li) } : m,
                        ),
                      }))
                    }
                    title="Remove this link"
                  >
                    ✕
                  </button>
                </span>
              ))}
            </div>
          ))}
          <div className="row">
            <select
              value={macroLinkMacro}
              onChange={(e) => setMacroLinkMacro(Number(e.target.value))}
              aria-label="Macro to link to"
            >
              {animation.macros.map((m, i) => (
                <option key={m.id} value={i}>{m.name}</option>
              ))}
            </select>
            <AnimTargetSelect value={macroLinkTarget} onChange={setMacroLinkTarget} decks={decks} installed={installed} />
            <button
              onClick={() =>
                updateAnimation((a) => ({
                  ...a,
                  macros: a.macros.map((m, j) =>
                    j === macroLinkMacro
                      ? { ...m, links: [...m.links, { target: macroLinkTarget, amount: 0.5 }] }
                      : m,
                  ),
                }))
              }
            >
              ＋ Link to macro
            </button>
          </div>
          <h3>Timeline — animate a knob</h3>
          {animation.links.length === 0 && (
            <p className="note">No animations yet — pick a target below and add one.</p>
          )}
          {animation.links.map((link) => (
            <div className="anim-row" key={link.id}>
              <strong>{resolveTarget(link.target, decks, installed)?.label ?? link.target}</strong>
              <select
                value={link.waveform}
                onChange={(e) =>
                  updateAnimation((a) => ({
                    ...a,
                    links: a.links.map((x) => (x.id === link.id ? { ...x, waveform: e.target.value as typeof link.waveform } : x)),
                  }))
                }
                aria-label="Waveform"
              >
                <option value="sine">Sine</option>
                <option value="triangle">Triangle</option>
                <option value="square">Square</option>
                <option value="saw">Saw</option>
                <option value="random">Random (stepped)</option>
              </select>
              <label className="status">
                Rate{' '}
                <input
                  type="number" min={0.01} max={10} step={0.05} value={link.rate}
                  onChange={(e) =>
                    updateAnimation((a) => ({
                      ...a,
                      links: a.links.map((x) => (x.id === link.id ? { ...x, rate: Math.min(10, Math.max(0.01, Number(e.target.value) || 1)) } : x)),
                    }))
                  }
                  aria-label="Animation rate"
                />
              </label>
              <select
                value={link.rateUnit}
                onChange={(e) =>
                  updateAnimation((a) => ({
                    ...a,
                    links: a.links.map((x) => (x.id === link.id ? { ...x, rateUnit: e.target.value as typeof link.rateUnit } : x)),
                  }))
                }
                aria-label="Rate unit"
              >
                <option value="hz">Hz</option>
                <option value="beats">per beat</option>
              </select>
              <label className="status">
                Depth{' '}
                <input
                  type="range" min={0} max={1} step={0.01} value={link.depth}
                  onChange={(e) =>
                    updateAnimation((a) => ({
                      ...a,
                      links: a.links.map((x) => (x.id === link.id ? { ...x, depth: Number(e.target.value) } : x)),
                    }))
                  }
                  aria-label="Animation depth"
                />
              </label>
              <label className="status">
                Offset{' '}
                <input
                  type="range" min={0} max={1} step={0.01} value={link.offset}
                  onChange={(e) =>
                    updateAnimation((a) => ({
                      ...a,
                      links: a.links.map((x) => (x.id === link.id ? { ...x, offset: Number(e.target.value) } : x)),
                    }))
                  }
                  aria-label="Animation offset"
                />
              </label>
              <select
                value={link.mode}
                onChange={(e) =>
                  updateAnimation((a) => ({
                    ...a,
                    links: a.links.map((x) => (x.id === link.id ? { ...x, mode: e.target.value as typeof link.mode } : x)),
                  }))
                }
                aria-label="Animation mode"
              >
                <option value="loop">Loop</option>
                <option value="pingpong">Ping-pong</option>
                <option value="oneshot">One-shot</option>
              </select>
              <label className="toggle">
                <input
                  type="checkbox" checked={link.enabled}
                  onChange={(e) =>
                    updateAnimation((a) => ({
                      ...a,
                      links: a.links.map((x) => (x.id === link.id ? { ...x, enabled: e.target.checked } : x)),
                    }))
                  }
                />{' '}
                On
              </label>
              <button
                onClick={() =>
                  updateAnimation((a) => ({ ...a, links: a.links.filter((x) => x.id !== link.id) }))
                }
              >
                Delete
              </button>
            </div>
          ))}
          <div className="row">
            <AnimTargetSelect value={animTarget} onChange={setAnimTarget} decks={decks} installed={installed} />
            <button
              onClick={() =>
                updateAnimation((a) => ({
                  ...a,
                  links: [
                    ...a.links,
                    {
                      id: newAnimId('anim'),
                      target: animTarget,
                      waveform: 'sine',
                      rate: 1,
                      rateUnit: 'hz',
                      offset: 0.5,
                      depth: 0.5,
                      mode: 'loop',
                      enabled: true,
                    },
                  ],
                }))
              }
            >
              ＋ Add animation
            </button>
          </div>
          <h3>FFT — which band drives which knob</h3>
          {animation.fft.length === 0 && (
            <p className="note">No FFT routes yet — e.g. bass → kaleidoscope segments, highs → hue.</p>
          )}
          {animation.fft.map((route) => (
            <div className="anim-row" key={route.id}>
              <select
                value={route.band}
                onChange={(e) =>
                  updateAnimation((a) => ({
                    ...a,
                    fft: a.fft.map((x) => (x.id === route.id ? { ...x, band: e.target.value as typeof route.band } : x)),
                  }))
                }
                aria-label="Audio band"
              >
                <option value="bass">Bass</option>
                <option value="mid">Mid</option>
                <option value="treble">Treble</option>
                <option value="level">Level</option>
              </select>
              <span>→</span>
              <strong>{resolveTarget(route.target, decks, installed)?.label ?? route.target}</strong>
              <label className="status">
                Amount{' '}
                <input
                  type="range" min={-1} max={1} step={0.05} value={route.amount}
                  onChange={(e) =>
                    updateAnimation((a) => ({
                      ...a,
                      fft: a.fft.map((x) => (x.id === route.id ? { ...x, amount: Number(e.target.value) } : x)),
                    }))
                  }
                  aria-label="FFT amount"
                />
              </label>
              <span className="value">×{route.amount.toFixed(2)}</span>
              <label className="toggle">
                <input
                  type="checkbox" checked={route.enabled}
                  onChange={(e) =>
                    updateAnimation((a) => ({
                      ...a,
                      fft: a.fft.map((x) => (x.id === route.id ? { ...x, enabled: e.target.checked } : x)),
                    }))
                  }
                />{' '}
                On
              </label>
              <button
                onClick={() =>
                  updateAnimation((a) => ({ ...a, fft: a.fft.filter((x) => x.id !== route.id) }))
                }
              >
                Delete
              </button>
            </div>
          ))}
          <div className="row">
            <select
              value={fftBand}
              onChange={(e) => setFftBand(e.target.value as typeof fftBand)}
              aria-label="Audio band"
            >
              <option value="bass">Bass</option>
              <option value="mid">Mid</option>
              <option value="treble">Treble</option>
              <option value="level">Level</option>
            </select>
            <span>→</span>
            <AnimTargetSelect value={fftTarget} onChange={setFftTarget} decks={decks} installed={installed} />
            <button
              onClick={() =>
                updateAnimation((a) => ({
                  ...a,
                  fft: [...a.fft, { id: newAnimId('fft'), band: fftBand, target: fftTarget, amount: 0.5, enabled: true }],
                }))
              }
            >
              ＋ Add FFT route
            </button>
          </div>
          <h3>Clip Position — a knob follows the playhead</h3>
          {animation.clipLinks.length === 0 && (
            <p className="note">No clip-position links yet — a knob that sweeps 0→1 as the clip plays.</p>
          )}
          {animation.clipLinks.map((link) => (
            <div className="anim-row" key={link.id}>
              <span>Layer {LAYER_LABELS[link.layer]} playhead →</span>
              <strong>{resolveTarget(link.target, decks, installed)?.label ?? link.target}</strong>
              <label className="status">
                Depth{' '}
                <input
                  type="range" min={0} max={1} step={0.01} value={link.depth}
                  onChange={(e) =>
                    updateAnimation((a) => ({
                      ...a,
                      clipLinks: a.clipLinks.map((x) => (x.id === link.id ? { ...x, depth: Number(e.target.value) } : x)),
                    }))
                  }
                  aria-label="Clip position depth"
                />
              </label>
              <label className="toggle">
                <input
                  type="checkbox" checked={link.enabled}
                  onChange={(e) =>
                    updateAnimation((a) => ({
                      ...a,
                      clipLinks: a.clipLinks.map((x) => (x.id === link.id ? { ...x, enabled: e.target.checked } : x)),
                    }))
                  }
                />{' '}
                On
              </label>
              <button
                onClick={() =>
                  updateAnimation((a) => ({ ...a, clipLinks: a.clipLinks.filter((x) => x.id !== link.id) }))
                }
              >
                Delete
              </button>
            </div>
          ))}
          <div className="row">
            <select
              value={clipLinkLayer}
              onChange={(e) => setClipLinkLayer(Number(e.target.value))}
              aria-label="Clip layer"
            >
              {([0, 1, 2, 3] as const).map((i) => (
                <option key={i} value={i}>Layer {LAYER_LABELS[i]}</option>
              ))}
            </select>
            <span>playhead →</span>
            <AnimTargetSelect value={clipLinkTarget} onChange={setClipLinkTarget} decks={decks} installed={installed} />
            <button
              onClick={() =>
                updateAnimation((a) => ({
                  ...a,
                  clipLinks: [
                    ...a.clipLinks,
                    { id: newAnimId('clip'), layer: clipLinkLayer, target: clipLinkTarget, offset: 0, depth: 1, enabled: true },
                  ],
                }))
              }
            >
              ＋ Add clip link
            </button>
          </div>
        </section>

        <section className="panel presets-panel">
          <h2>🎛 Pedal Presets &amp; Master Chain</h2>
          <p className="note">
            Save a pedal chain as a named preset; fire it onto any layer
            like a scene — an effect clip. The master chain runs over
            the whole composite, after the mix, before the output.
          </p>
          <h3>Save a preset</h3>
          <div className="row">
            <select
              value={presetSaveLayer}
              onChange={(e) => setPresetSaveLayer(Number(e.target.value))}
              aria-label="Save chain from layer"
            >
              {([0, 1, 2, 3] as const).map((i) => (
                <option key={i} value={i}>Layer {LAYER_LABELS[i]}</option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Preset name…"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
            />
            <button
              disabled={decks[presetSaveLayer].pedals.length === 0}
              onClick={savePreset}
            >
              ＋ Save chain as preset
            </button>
            <span className="status">
              {decks[presetSaveLayer].pedals.length === 0
                ? 'That layer has no pedals to save.'
                : `${decks[presetSaveLayer].pedals.length} pedal(s) on Layer ${LAYER_LABELS[presetSaveLayer]}.`}
            </span>
          </div>
          <h3>Presets</h3>
          {pedalPresets.length === 0 && (
            <p className="note">No presets yet — build a chain on a layer, then save it.</p>
          )}
          {pedalPresets.map((preset) => (
            <div className="library-row tape-row" key={preset.id}>
              <div className="library-info">
                <strong>{preset.name}</strong>
                <span className="library-meta">
                  {preset.pedals.length} pedal{preset.pedals.length === 1 ? '' : 's'}
                  {' — '}
                  {preset.pedals.map((p) => PEDAL_DEFS.find((d) => d.type === p.type)?.label ?? p.type).join(', ')}
                </span>
              </div>
              <select
                value={presetFireLayer}
                onChange={(e) => setPresetFireLayer(Number(e.target.value))}
                aria-label="Fire preset onto layer"
              >
                {([0, 1, 2, 3] as const).map((i) => (
                  <option key={i} value={i}>Layer {LAYER_LABELS[i]}</option>
                ))}
              </select>
              <button onClick={() => firePreset(preset, presetFireLayer)}>
                ▶ Fire onto Layer {LAYER_LABELS[presetFireLayer]}
              </button>
              <button onClick={() => setPedalPresets(pedalPresets.filter((p) => p.id !== preset.id))}>
                Delete
              </button>
            </div>
          ))}
          <h3>Master chain — whole composite</h3>
          <p className="note">
            Runs after the mix, before present — one more pedalboard
            for the entire picture (a VHS pass over everything, a
            master vignette…). MIDI-learnable like any deck chain.
          </p>
          <div className="row">
            <select
              value={masterAddType}
              onChange={(e) => setMasterAddType(e.target.value as PedalType)}
            >
              <optgroup label="Audio DSP">
                {PEDAL_DEFS.filter((d) => d.kind === 'audio').map((d) => (
                  <option key={d.type} value={d.type}>{d.label}</option>
                ))}
              </optgroup>
              <optgroup label="Video FX">
                {PEDAL_DEFS.filter((d) => d.kind === 'video').map((d) => (
                  <option key={d.type} value={d.type}>{d.label}</option>
                ))}
              </optgroup>
            </select>
            <button
              disabled={masterPedals.length >= MAX_PEDALS}
              onClick={() => setMasterPedals([...masterPedals, newPedal(masterAddType)])}
            >
              Add pedal
            </button>
            <span className="status">
              {masterPedals.length}/{MAX_PEDALS} pedals
              {masterPedals.length === 0 && ' — master chain empty, mix passes through clean.'}
            </span>
          </div>
          <div className="pedal-grid">
          {masterPedals.map((pedal, idx) => (
            <PedalRow
              key={pedal.id}
              pedal={pedal}
              index={idx}
              isFirst={idx === 0}
              isLast={idx === masterPedals.length - 1}
              midi={midi}
              learnMode={learnMode}
              onToggle={(enabled) =>
                setMasterPedals(masterPedals.map((p) => (p.id === pedal.id ? { ...p, enabled } : p)))
              }
              onWet={(wet) =>
                setMasterPedals(masterPedals.map((p) => (p.id === pedal.id ? { ...p, wet } : p)))
              }
              onToggleMix={() =>
                setMasterPedals(masterPedals.map((p) => (p.id === pedal.id ? { ...p, showMix: !p.showMix } : p)))
              }
              onParam={(key, value) =>
                setMasterPedals(
                  masterPedals.map((p) =>
                    p.id === pedal.id ? { ...p, params: { ...p.params, [key]: value } } : p,
                  ),
                )
              }
              onMove={(dir) => {
                const arr = [...masterPedals]
                const j = idx + dir
                if (j < 0 || j >= arr.length) return
                ;[arr[idx], arr[j]] = [arr[j], arr[idx]]
                setMasterPedals(arr)
              }}
              onRemove={() => setMasterPedals(masterPedals.filter((p) => p.id !== pedal.id))}
            />
          ))}
          </div>
        </section>

        <section className="panel palette-panel">
          <h2>🎨 Colour Palette</h2>
          <p className="note">
            A little tape-box of colours that steps on the beat and
            drives the hue. Click a swatch to jump to it; arm the
            eyedropper and click the preview to steal a colour off the
            picture.
          </p>
          <div className="palette-row">
            {palette.colours.map((c, i) => (
              <button
                key={i}
                className={`palette-swatch${palette.current === i ? ' palette-current' : ''}`}
                style={{ background: c }}
                onClick={() => setPalette({ ...palette, current: i })}
                title={`${c} — click to make current`}
              >
                {c}
              </button>
            ))}
          </div>
          <div className="row">
            <label className="toggle">
              <input
                type="checkbox"
                checked={palette.cycleOnBeat}
                onChange={(e) => setPalette({ ...palette, cycleOnBeat: e.target.checked })}
              />{' '}
              Cycle on the beat
            </label>
            <label className="toggle">
              <input
                type="checkbox"
                checked={palette.drivesHue}
                onChange={(e) => setPalette({ ...palette, drivesHue: e.target.checked })}
              />{' '}
              Drives hue
            </label>
            <button
              className={eyedropArmed ? 'learn active' : ''}
              onClick={() => setEyedropArmed(!eyedropArmed)}
              title="Arm the eyedropper, then click the mix preview"
            >
              🎨 {eyedropArmed ? 'Click the preview…' : 'Eyedropper'}
            </button>
          </div>
          <div className="row">
            <label className="status">
              Current colour{' '}
              <input
                type="color"
                value={palette.colours[palette.current] ?? '#000000'}
                onChange={(e) => {
                  const colours = [...palette.colours]
                  colours[palette.current] = e.target.value
                  setPalette({ ...palette, colours })
                }}
                aria-label="Current palette colour"
              />
            </label>
            <button onClick={() => setPalette(defaultPalette())}>Reset palette</button>
            <span className="status">
              Now: {palette.colours[palette.current]} · hue {hexToHue(palette.colours[palette.current] ?? '#000000').toFixed(2)}
            </span>
          </div>
        </section>

        <section className="panel lyrics-panel">
          <h2>📼 Lyric Player — teleprompter tape</h2>
          <p className="note">
            Load a .txt or .srt file. The current line becomes the text
            overlay — it rides the output like any overlay. Live reload
            re-reads the file while you edit it (Electron only).
          </p>
          <div className="row">
            <button onClick={() => void loadLyricsFile()}>📂 Load .txt / .srt…</button>
            <button disabled={!lyrics.filePath} onClick={() => void reloadLyrics()}>↻ Re-read file</button>
            <span className="status">
              {lyrics.fileName
                ? `${lyrics.fileName} — ${lyrics.lines.length} lines`
                : 'No file loaded.'}
            </span>
          </div>
          <div className="row">
            <label className="toggle">
              <input
                type="checkbox"
                checked={lyrics.enabled}
                disabled={lyrics.lines.length === 0}
                onChange={(e) => setLyrics({ ...lyrics, enabled: e.target.checked })}
              />{' '}
              Show as overlay
            </label>
            <label className="toggle">
              <input
                type="checkbox"
                checked={lyrics.liveReload}
                disabled={!lyrics.filePath}
                onChange={(e) => setLyrics({ ...lyrics, liveReload: e.target.checked })}
                title="Re-reads the file every 2 seconds"
              />{' '}
              Live reload
            </label>
            <label className="status">
              Auto-advance{' '}
              <input
                type="number" min={0} max={600} step={1} value={lyrics.autoAdvanceSec}
                onChange={(e) =>
                  setLyrics({ ...lyrics, autoAdvanceSec: Math.max(0, Number(e.target.value) || 0) })
                }
                aria-label="Auto-advance seconds per line"
              />
              s / line (0 = off)
            </label>
          </div>
          <div className="lyrics-current">
            {lyrics.lines.length > 0 ? lyrics.lines[lyrics.index] : '—'}
          </div>
          <div className="row">
            <button
              disabled={lyrics.lines.length === 0}
              onClick={() => setLyrics({ ...lyrics, index: 0 })}
            >
              ⏮ Reset
            </button>
            <button
              disabled={lyrics.lines.length === 0}
              onClick={() => setLyrics({ ...lyrics, index: Math.max(0, lyrics.index - 1) })}
            >
              ◀ Previous
            </button>
            <button
              disabled={lyrics.lines.length === 0}
              onClick={() => setLyrics({ ...lyrics, index: Math.min(lyrics.lines.length - 1, lyrics.index + 1) })}
            >
              Next ▶
            </button>
            <span className="status">
              {lyrics.lines.length > 0 ? `Line ${lyrics.index + 1} of ${lyrics.lines.length}` : ''}
            </span>
          </div>
          <div className="lyrics-list">
            {lyrics.lines.map((line, i) => (
              <button
                key={i}
                className={i === lyrics.index ? 'lyrics-line lyrics-current-line' : 'lyrics-line'}
                onClick={() => setLyrics({ ...lyrics, index: i })}
              >
                {line}
              </button>
            ))}
          </div>
        </section>

        <section className="panel media-panel">
          <h2>🗄 Media Manager &amp; Converter</h2>
          <p className="note">
            Every clip in the show, where it lives, and whether the file
            is still there. Relink a moved file; convert a clip to
            .webm (real-time, video-only — BTVJ plays clips muted).
          </p>
          <div className="row">
            <button onClick={() => void checkClips()}>🔍 Check all clips</button>
            <span className="status">Missing = the file moved or was deleted. Relink picks the new location.</span>
          </div>
          {([0, 1, 2, 3] as const).map((i) => {
            const d = decks[i]
            if (d.kind !== 'clip' || !d.clipPath) return null
            const st = clipStatus[i]
            const converting = convertState?.layer === i
            return (
              <div className="library-row tape-row" key={i}>
                <div className="library-info">
                  <strong>Layer {LAYER_LABELS[i]} — {d.clipName ?? d.clipPath}</strong>
                  <span className="library-meta">{d.clipPath}</span>
                  <span className="library-file">
                    {st === 'missing'
                      ? '⚠ MISSING — file not found'
                      : st === 'ok'
                        ? '✓ File found'
                        : st === 'unknown'
                          ? '? Not checked (browser preview can’t see the disk)'
                          : 'Not checked yet'}
                    {clipDurations[i] > 0 ? ` · ${Math.round(clipDurations[i])}s` : ''}
                  </span>
                </div>
                <button onClick={() => void relinkClip(i)}>Relink…</button>
                <button disabled={converting} onClick={() => void runConvert(i)}>
                  {converting ? 'Converting…' : 'Convert to .webm'}
                </button>
              </div>
            )
          })}
          {decks.every((d) => d.kind !== 'clip') && (
            <p className="note">No clips loaded — pick a video file on a Layer card first.</p>
          )}
          {convertState && (
            <div className="row">
              <span className="status">{convertState.status}</span>
              {convertState.progress > 0 && convertState.progress < 1 && (
                <button onClick={() => convertAbortRef.current?.abort()}>Cancel convert</button>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

/** Target picker for animation / FFT / macro links: every
 *  animatable knob, grouped. A target whose pedal/shader is gone
 *  shows as "(gone)" rather than vanishing the row. */
function AnimTargetSelect({
  value,
  onChange,
  decks,
  installed,
}: {
  value: string
  onChange: (v: string) => void
  decks: DeckConfig[]
  installed: InstalledShaderMeta[]
}) {
  const targets = listTargets(decks, installed)
  const groups = new Map<string, { id: string; label: string }[]>()
  for (const t of targets) {
    const arr = groups.get(t.group) ?? []
    arr.push({ id: t.id, label: t.label })
    groups.set(t.group, arr)
  }
  const known = targets.some((t) => t.id === value)
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Animation target">
      {!known && <option value={value}>{value} (gone)</option>}
      {[...groups.entries()].map(([g, items]) => (
        <optgroup key={g} label={g}>
          {items.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
}

/** v0.5 mapping wireframe: the warp quads + draggable corner
 *  handles drawn over the preview canvas (Map mode only). The SVG
 *  viewBox is 160x90 to match the 16:9 canvas, so the handles stay
 *  round. Corners are in output UV (0..1); dragging converts the
 *  pointer position back to UV via the SVG's own bounding box. */
function MapWireframe({
  mapping,
  selectedCorner,
  onSelectCorner,
  onMoveCorner,
  polyAddMode,
  onAddPolyPoint,
  learnMode,
  learnTarget,
  onArmWarp,
}: {
  mapping: MappingState
  selectedCorner: number
  onSelectCorner: (i: number) => void
  onMoveCorner: (i: number, c: MapCorner) => void
  polyAddMode: boolean
  onAddPolyPoint: (c: MapCorner) => void
  learnMode: boolean
  learnTarget: string | null
  onArmWarp: () => void
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const dragRef = useRef<number | null>(null)
  const toUv = (e: { clientX: number; clientY: number }): MapCorner => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0.5, y: 0.5 }
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    }
  }
  const selected = mapping.surfaces.find((s) => s.id === mapping.selectedId) ?? null
  return (
    <svg
      ref={svgRef}
      className="map-wireframe"
      viewBox="0 0 160 90"
      preserveAspectRatio="none"
      aria-label="Mapping wireframe — drag the corner handles to pin the output"
      onPointerMove={(e) => {
        if (dragRef.current === null) return
        onMoveCorner(dragRef.current, toUv(e))
      }}
      onPointerUp={() => {
        dragRef.current = null
      }}
      onPointerLeave={() => {
        dragRef.current = null
      }}
      onClick={(e) => {
        if (!polyAddMode) return
        onAddPolyPoint(toUv(e))
      }}
    >
      {mapping.surfaces
        .filter((s) => s.enabled)
        .map((s) => {
          const pts = s.corners.map((c) => `${c.x * 160},${c.y * 90}`).join(' ')
          const isSel = selected?.id === s.id
          const cx = (s.corners.reduce((a, c) => a + c.x, 0) / 4) * 160
          const cy = (s.corners.reduce((a, c) => a + c.y, 0) / 4) * 90
          return (
            <g key={s.id}>
              <polygon
                points={pts}
                fill={isSel ? 'rgba(242,197,49,0.10)' : 'rgba(255,255,255,0.04)'}
                stroke={isSel ? '#f2c531' : '#9a9aa2'}
                strokeWidth={isSel ? 1.2 : 0.8}
                vectorEffect="non-scaling-stroke"
              />
              <text
                x={cx}
                y={cy}
                className="map-wire-label"
                textAnchor="middle"
                dominantBaseline="middle"
              >
                {s.name}
              </text>
              {isSel &&
                s.corners.map((c, i) => (
                  <circle
                    key={i}
                    cx={c.x * 160}
                    cy={c.y * 90}
                    r={3.2}
                    className={`map-handle ${i === selectedCorner ? 'map-handle-sel' : ''}${learnMode && i === selectedCorner ? ' learnable' : ''}${learnTarget === 'map:warp' && i === selectedCorner ? ' learn-armed' : ''}`}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      // v0.8.3: in Learn mode a corner handle is the warp
                      // control — clicking it selects that corner and
                      // arms map:warp instead of starting a drag.
                      if (learnMode) {
                        onSelectCorner(i)
                        onArmWarp()
                        return
                      }
                      dragRef.current = i
                      onSelectCorner(i)
                      ;(e.target as Element).setPointerCapture(e.pointerId)
                    }}
                  >
                    <title>{`Corner ${['top-left', 'top-right', 'bottom-right', 'bottom-left'][i]} — drag to pin, arrow keys nudge${learnMode ? '. Learn mode: click to arm warp, then wiggle a knob' : ''}`}</title>
                  </circle>
                ))}
              {isSel && s.mask.shape === 'polygon' && (
                <polygon
                  points={s.mask.points.map((p) => `${p.x * 160},${p.y * 90}`).join(' ')}
                  fill="rgba(34,168,200,0.15)"
                  stroke="#22a8c8"
                  strokeWidth={1}
                  strokeDasharray="3 2"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </g>
          )
        })}
    </svg>
  )
}

/** VHS tape counter for the preview OSD: elapsed time since the
 *  control window opened, H:MM:SS. Display-only, no logic. */
function TapeCounter() {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const id = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - start) / 1000)),
      250,
    )
    return () => window.clearInterval(id)
  }, [])
  const h = Math.floor(elapsed / 3600)
  const m = Math.floor((elapsed % 3600) / 60)
  const s = elapsed % 60
  return (
    <span className="osd-time">
      {h}:{String(m).padStart(2, '0')}:{String(s).padStart(2, '0')}
    </span>
  )
}

function Meter({ label, value }: { label: string; value: number }) {
  return (
    <div className="meter">
      <span>{label}</span>
      <div className="meter-track">
        <div className="meter-fill" style={{ width: `${Math.round(value * 100)}%` }} />
      </div>
    </div>
  )
}

/** One ISF input row: slider / checkbox / colour / point / event button.
 *  Float/long inputs are MIDI-learnable like the built-in parameters
 *  (v0.8.3: click the row in Learn mode to arm it). */
function IsfInputRow({
  shaderId,
  input,
  value,
  onChange,
  midi,
  learnMode,
}: {
  shaderId: string
  input: IsfInput
  value: IsfValue
  onChange: (v: IsfValue) => void
  midi: ReturnType<typeof useMidi>
  learnMode: boolean
}) {
  const target = `isf:${shaderId}:${input.name}`
  const boundCc = Object.entries(midi.mappings).find(([, key]) => key === target)?.[0]

  // v0.8.3: no per-control Learn button — the row itself arms in
  // learn mode (see the float/long branch below). The CC ✕ chip
  // stays so an existing binding can be seen and cleared.
  const boundChip = boundCc !== undefined && (
    <button
      className="unbind"
      title={`CC ${boundCc} bound — click to clear`}
      onClick={() => midi.clearMapping(Number(boundCc))}
    >
      CC {boundCc} ✕
    </button>
  )

  if (isAudioDriven(input)) {
    const band =
      input.type === 'audio'
        ? 'audio'
        : input.name.toLowerCase().replace(/^audio/, '') || 'level'
    return (
      <div className="param-row" key={input.name}>
        <label title={input.description}>{input.label}</label>
        <span className="status">Driven by {band} audio — no slider.</span>
      </div>
    )
  }

  if (input.type === 'float' || input.type === 'long') {
    const min = input.min ?? 0
    const max = input.max ?? 1
    const step = input.type === 'long' ? 1 : Math.max((max - min) / 200, 0.001)
    const v = typeof value === 'number' ? value : (input.default as number)
    return (
      <div
        className={`param-row${learnCls(learnMode, midi.learnTarget, target)}`}
        key={input.name}
        {...learnArmProps(midi, learnMode, target)}
        title={learnMode ? `Click to arm ${input.label} for MIDI Learn` : undefined}
      >
        <label title={input.description}>{input.label}</label>
        <input
          type="range" min={min} max={max} step={step} value={v}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <span className="value">{v.toFixed(2)}</span>
        {boundChip}
      </div>
    )
  }

  if (input.type === 'bool') {
    return (
      <div className="param-row" key={input.name}>
        <label title={input.description}>{input.label}</label>
        <input
          type="checkbox"
          checked={value === true}
          onChange={(e) => onChange(e.target.checked)}
        />
      </div>
    )
  }

  if (input.type === 'color') {
    const c = Array.isArray(value) ? value : (input.default as number[])
    return (
      <div className="param-row" key={input.name}>
        <label title={input.description}>{input.label}</label>
        <input
          type="color"
          value={rgbToHex(c)}
          onChange={(e) => {
            const rgb = hexToRgb(e.target.value)
            onChange(c.length >= 4 ? [...rgb, c[3]] : rgb)
          }}
        />
      </div>
    )
  }

  if (input.type === 'point2D') {
    const p = Array.isArray(value) ? value : (input.default as number[])
    return (
      <div className="param-row" key={input.name}>
        <label title={input.description}>{input.label}</label>
        <span className="status">X</span>
        <input
          type="range" min={0} max={1} step={0.01} value={p[0]}
          onChange={(e) => onChange([Number(e.target.value), p[1]])}
        />
        <span className="status">Y</span>
        <input
          type="range" min={0} max={1} step={0.01} value={p[1]}
          onChange={(e) => onChange([p[0], Number(e.target.value)])}
        />
      </div>
    )
  }

  // event: a button that pulses the value to 1 briefly.
  return (
    <div className="param-row" key={input.name}>
      <label title={input.description}>{input.label}</label>
      <button
        onClick={() => {
          onChange(1)
          setTimeout(() => onChange(0), 120)
        }}
      >
        Trigger
      </button>
    </div>
  )
}

/**
 * v0.8.3: a real rotary knob. A clock-dial pointer on the knob face
 * rotates with the value (min ~7 o'clock, max ~5 o'clock); the exact
 * number lives in the tooltip only, not under the knob. Drag left /
 * right to change the value (right = up), Shift for fine adjustment.
 * Arrow keys / Home / End work when the knob has focus. The pointer
 * is driven by the value prop, so MIDI / animation moving the value
 * moves the pointer too.
 */
function RotaryKnob({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format,
  size = 36,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (v: number) => void
  format: (v: number) => string
  size?: number
}) {
  const frac = max === min ? 0 : Math.min(1, Math.max(0, (value - min) / (max - min)))
  const deg = -135 + frac * 270
  const stepSize = step ?? (max - min) / 100
  const dragRef = useRef<{ startX: number; startValue: number } | null>(null)
  const clamp = (v: number) => Math.min(max, Math.max(min, v))
  return (
    <div
      className="rotary-dial"
      style={{ width: size, height: size }}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={format(value)}
      title={`${label}: ${format(value)} — drag left/right, Shift for fine`}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        dragRef.current = { startX: e.clientX, startValue: value }
        ;(e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        const d = dragRef.current
        if (!d) return
        const span = max - min
        const full = e.shiftKey ? span / 10 : span
        onChange(clamp(d.startValue + ((e.clientX - d.startX) / 180) * full))
      }}
      onPointerUp={() => {
        dragRef.current = null
      }}
      onPointerCancel={() => {
        dragRef.current = null
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault()
          onChange(clamp(value + stepSize))
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault()
          onChange(clamp(value - stepSize))
        } else if (e.key === 'Home') {
          e.preventDefault()
          onChange(min)
        } else if (e.key === 'End') {
          e.preventDefault()
          onChange(max)
        }
      }}
    >
      <div className="rotary-rotor" style={{ transform: `rotate(${deg}deg)` }}>
        <span className="rotary-pointer" aria-hidden />
      </div>
    </div>
  )
}

/** One pedal in the chain — a square stompbox (v0.8.1): 3 knobs
 *  across the top, a black footswitch filling the bottom half.
 *  The footswitch toggles bypass; the LED shows the state.
 *  v0.8.3: no per-knob Learn button — in Learn mode (header LEARN
 *  button) clicking a knob arms it, then wiggle a MIDI knob to bind.
 *  The MIX button in the header flips the card to a single Mix knob
 *  (wet/dry); reorder lives in the ⋯ menu. */
function PedalRow({
  pedal,
  index,
  isFirst,
  isLast,
  midi,
  learnMode,
  onToggle,
  onParam,
  onWet,
  onToggleMix,
  onMove,
  onRemove,
}: {
  pedal: PedalInstance
  index: number
  isFirst: boolean
  isLast: boolean
  midi: ReturnType<typeof useMidi>
  learnMode: boolean
  onToggle: (enabled: boolean) => void
  onParam: (key: string, value: number) => void
  onWet: (wet: number) => void
  onToggleMix: () => void
  onMove: (dir: -1 | 1) => void
  onRemove: () => void
}) {
  const def = PEDAL_DEFS.find((d) => d.type === pedal.type)
  if (!def) return null
  const fmt = (knob: { step?: number }, value: number) =>
    (knob.step ?? 0) >= 1 ? String(Math.round(value)) : value.toFixed(2)
  const [menuOpen, setMenuOpen] = useState(false)
  const mixTarget = `pedal:${pedal.id}:mix`
  const mixCc = boundCc(midi, mixTarget)
  return (
    <div className={`pedal-row pedal-${pedal.type} ${pedal.enabled ? 'pedal-on' : 'pedal-off'}`}>
      <div className="pedal-head">
        <span className="pedal-led" aria-hidden />
        <strong className="pedal-label" title={def.description}>
          {index + 1}. {def.label}
        </strong>
        {def.kind === 'video' && (
          <span className="pedal-kind" title="Video FX pedal — a picture effect, not an audio DSP emulation">
            VIDEO FX
          </span>
        )}
        <span className="pedal-mini-btns">
          <button
            className={`pedal-mini pedal-mix-btn ${pedal.showMix ? 'active' : ''}`}
            onClick={onToggleMix}
            title={pedal.showMix ? 'Back to the three parameter knobs' : 'Flip to the single Mix knob (wet/dry blend)'}
            aria-pressed={pedal.showMix}
          >MIX</button>
          <button
            className="pedal-mini"
            onClick={() => setMenuOpen((o) => !o)}
            title="More — move this pedal in the chain"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >⋯</button>
          <button className="pedal-mini" onClick={onRemove} title="Remove pedal">✕</button>
          {menuOpen && (
            <>
              <span className="pedal-menu-backdrop" onClick={() => setMenuOpen(false)} aria-hidden />
              <span className="pedal-menu" role="menu">
                <button disabled={isFirst} onClick={() => { onMove(-1); setMenuOpen(false) }}>↑ Move earlier</button>
                <button disabled={isLast} onClick={() => { onMove(1); setMenuOpen(false) }}>↓ Move later</button>
              </span>
            </>
          )}
        </span>
      </div>
      {pedal.showMix ? (
        <div className="pedal-knobs pedal-knobs-mix">
          <div
            className={`pedal-knob pedal-knob-mix${learnCls(learnMode, midi.learnTarget, mixTarget)}`}
            {...learnArmProps(midi, learnMode, mixTarget)}
            title={learnMode ? `Click to arm ${def.label} Mix for MIDI Learn` : undefined}
          >
            <span className="pedal-knob-label">Mix</span>
            <RotaryKnob
              label={`${def.label} Mix`}
              value={pedal.wet ?? 1}
              min={0}
              max={1}
              step={0.01}
              onChange={onWet}
              format={(v) => v.toFixed(2)}
              size={56}
            />
            <span className="pedal-knob-sub">0 dry · 1 wet</span>
            {mixCc !== undefined && (
              <button
                className="pedal-learn bound"
                title={`CC ${mixCc} bound — click to clear`}
                onClick={() => midi.clearMapping(Number(mixCc))}
              >
                CC {mixCc} ✕
              </button>
            )}
          </div>
        </div>
      ) : (
      <div className="pedal-knobs">
        {def.knobs.map((knob) => {
          const target = `pedal:${pedal.id}:${knob.key}`
          const boundCc = Object.entries(midi.mappings).find(([, key]) => key === target)?.[0]
          const value = pedal.params[knob.key] ?? knob.default
          return (
            <div
              className={`pedal-knob${learnCls(learnMode, midi.learnTarget, target)}`}
              key={knob.key}
              {...learnArmProps(midi, learnMode, target)}
              title={learnMode ? `Click to arm ${def.label} ${knob.label} for MIDI Learn` : undefined}
            >
              <span className="pedal-knob-label">{knob.label}</span>
              <RotaryKnob
                label={`${def.label} ${knob.label}`}
                value={value}
                min={knob.min}
                max={knob.max}
                step={knob.step ?? (knob.max - knob.min) / 100}
                onChange={(v) => onParam(knob.key, v)}
                format={(v) => fmt(knob, v)}
              />
              {boundCc !== undefined && (
                <button
                  className="pedal-learn bound"
                  title={`CC ${boundCc} bound — click to clear`}
                  onClick={() => midi.clearMapping(Number(boundCc))}
                >
                  CC {boundCc} ✕
                </button>
              )}
            </div>
          )
        })}
      </div>
      )}
      <button
        type="button"
        className="pedal-switch"
        aria-pressed={pedal.enabled}
        aria-label={`${def.label} footswitch — ${pedal.enabled ? 'engaged, click to bypass' : 'bypassed, click to engage'}`}
        title="Footswitch — click to bypass / engage"
        onClick={() => onToggle(!pedal.enabled)}
      >
        {pedal.enabled ? 'ON' : 'BYPASSED'}
      </button>
    </div>
  )
}

/** One side of the A/B mix: source picker (shader / clip / camera),
 *  shader controls, clip/camera controls, deck level, and this
 *  deck's own pedalboard. */
function DeckCard({
  index,
  deck,
  installed,
  activeShader,
  shaderError,
  isfValues,
  midi,
  learnMode,
  camStatus,
  camError,
  clipError,
  onShader,
  onKind,
  onGenerator,
  onGenParam,
  onBlend,
  onSolo,
  onBypass,
  onRenderScale,
  gamepadLabel,
  onResetCamera,
  onFocusCamera,
  onTransition,
  onTransitionParam,
  onFireTransition,
  onOpacity,
  onPlaying,
  onPickClip,
  cueActive,
  onToggleCue,
  onCueJump,
  onAddCue,
  onRemoveCue,
  onSetIn,
  onSetOut,
  onClearTrim,
  onPlayMode,
  onBeatLoop,
  onRandomJump,
  duration,
  currentTime,
  onIsfValue,
  onUninstall,
  onAddPedal,
  onTogglePedal,
  onWetPedal,
  onToggleMixPedal,
  onPedalParam,
  onMovePedal,
  onRemovePedal,
}: {
  index: number
  deck: DeckConfig
  installed: InstalledShaderMeta[]
  activeShader: ActiveShader | null
  shaderError: string
  isfValues: Record<string, Record<string, IsfValue>>
  midi: ReturnType<typeof useMidi>
  learnMode: boolean
  camStatus: string
  camError: string
  clipError: string
  onShader: (id: string) => void
  onKind: (kind: DeckConfig['kind']) => void
  onGenerator: (id: GeneratorId) => void
  onGenParam: (key: 'speed' | 'density' | 'hue', v: number) => void
  onBlend: (blend: BlendMode) => void
  onSolo: (solo: boolean) => void
  onBypass: (bypassed: boolean) => void
  onRenderScale: (rs: 0.5 | 0.75 | 1) => void
  /** v0.7: patched pad label for this layer (null = none). */
  gamepadLabel: string | null
  onResetCamera: () => void
  onFocusCamera: () => void
  onTransition: (t: import('./transitions').TransitionId) => void
  onTransitionParam: (key: 'p0' | 'p1' | 'p2' | 'duration', v: number) => void
  onFireTransition: () => void
  onOpacity: (v: number) => void
  onPlaying: (playing: boolean) => void
  onPickClip: () => void
  // v0.6 Phase 2 — clip transport + cue monitor.
  cueActive: boolean
  onToggleCue: () => void
  onCueJump: (time: number) => void
  onAddCue: () => void
  onRemoveCue: (id: string) => void
  onSetIn: () => void
  onSetOut: () => void
  onClearTrim: () => void
  onPlayMode: (mode: DeckConfig['playMode']) => void
  onBeatLoop: (beats: 0 | 1 | 2 | 4) => void
  onRandomJump: () => void
  duration: number
  currentTime: number
  onIsfValue: (name: string, v: IsfValue) => void
  onUninstall: (file: string) => void
  onAddPedal: (type: PedalType) => void
  onTogglePedal: (id: string, enabled: boolean) => void
  onWetPedal: (id: string, wet: number) => void
  onToggleMixPedal: (id: string) => void
  onPedalParam: (id: string, key: string, value: number) => void
  onMovePedal: (id: string, dir: -1 | 1) => void
  onRemovePedal: (id: string) => void
}) {
  const [addPedalType, setAddPedalType] = useState<PedalType>('chorus')
  const label = LAYER_LABELS[index] ?? String(index + 1)
  const activeValues = activeShader ? (isfValues[activeShader.parsed.id] ?? {}) : {}
  const fmtT = (s: number) => {
    if (!Number.isFinite(s) || s < 0) return '0:00'
    const m = Math.floor(s / 60)
    const sec = Math.floor(s % 60)
    return `${m}:${String(sec).padStart(2, '0')}`
  }
  return (
    <div className={`deck-card deck-${label.toLowerCase()}`}>
      <h3>Layer {label}{index < 2 ? ' — crossfader' : ' — overlay'}</h3>
      <div className="row">
        <select
          value={deck.kind}
          onChange={(e) => onKind(e.target.value as DeckConfig['kind'])}
          aria-label={`Layer ${label} source`}
        >
          <option value="shader">Shader</option>
          <option value="generator">Generator (no file)</option>
          <option value="clip">Video clip</option>
          <option value="camera">Live camera</option>
        </select>
        {deck.kind === 'shader' && (
          <select
            value={deck.shaderId}
            onChange={(e) => onShader(e.target.value)}
            aria-label={`Layer ${label} shader`}
          >
            <option value="builtin">Built-in Kaleidoscope (default)</option>
            {installed.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}{m.error ? ` — broken` : ''}
              </option>
            ))}
          </select>
        )}
      </div>

      {deck.kind === 'shader' && (
        <>
          {activeShader && (
            <button onClick={() => onUninstall(activeShader.meta.file)}>
              Uninstall {activeShader.meta.name}
            </button>
          )}
          {activeShader ? (
            <p className="note">
              {activeShader.meta.description || 'No description.'}
              {activeShader.meta.credit ? <><br />Credit: {activeShader.meta.credit}</> : null}
              {activeShader.meta.skipped.length > 0 ? (
                <><br />Skipped inputs: {activeShader.meta.skipped.join(', ')}</>
              ) : null}
            </p>
          ) : (
            <p className="note">
              Built-in kaleidoscope plasma shader. Install Ghost Arcade
              shaders from the Shader Library below.
            </p>
          )}
          {shaderError && <p className="error">{shaderError}</p>}
          {activeShader && (
            <>
              <h4>Shader controls</h4>
              {activeShader.meta.inputs.length === 0 && (
                <p className="note">This shader has no adjustable inputs.</p>
              )}
              {activeShader.meta.inputs.map((input) => (
                <IsfInputRow
                  key={input.name}
                  shaderId={activeShader.parsed.id}
                  input={input}
                  value={activeValues[input.name] ?? input.default}
                  onChange={(v) => onIsfValue(input.name, v)}
                  midi={midi}
                  learnMode={learnMode}
                />
              ))}
            </>
          )}
        </>
      )}

      {deck.kind === 'generator' && (
        <div className="video-controls">
          <div className="row">
            <select
              value={deck.generatorId}
              onChange={(e) => onGenerator(e.target.value as GeneratorId)}
              aria-label={`Layer ${label} generator`}
            >
              {GENERATOR_DEFS.map((g) => (
                <option key={g.id} value={g.id}>{g.label}</option>
              ))}
            </select>
          </div>
          <p className="note">
            {GENERATOR_DEFS.find((g) => g.id === deck.generatorId)?.description ?? ''}
            {' '}No file needed — drawn live, sound-reactive where it makes sense.
          </p>
          {(['speed', 'density', 'hue'] as const).map((key) => (
            <div className="param-row" key={key}>
              <label>{key === 'speed' ? 'Speed' : key === 'density' ? 'Density' : 'Hue'}</label>
              <input
                type="range"
                min={key === 'speed' ? 0 : key === 'density' ? 0.25 : 0}
                max={key === 'speed' ? 3 : key === 'density' ? 4 : 1}
                step={0.01}
                value={deck.genParams[key]}
                onChange={(e) => onGenParam(key, Number(e.target.value))}
              />
              <span className="value">{deck.genParams[key].toFixed(2)}</span>
            </div>
          ))}
        </div>
      )}

      {deck.kind === 'clip' && (
        <div className="video-controls">
          <p className="note">
            {deck.clipPath
              ? `Clip: ${deck.clipName ?? deck.clipPath}`
              : 'No clip picked yet.'}
          </p>
          <div className="row">
            <button onClick={onPickClip}>Pick video file…</button>
            <button
              disabled={!deck.clipPath}
              onClick={() => onPlaying(!deck.playing)}
            >
              {deck.playing ? '❚❚ Pause' : '▶ Play'}
            </button>
            <button disabled={!deck.clipPath} onClick={onRandomJump} title="Jump to a random spot in the clip (between in/out when trimmed)">
              🎲 Random jump
            </button>
          </div>
          {clipError && <p className="error">{clipError}</p>}
          {/* Tape counter — cue marks on the tape. */}
          <div className="tape-counter">
            <span className="tape-time">{fmtT(currentTime)} / {fmtT(duration)}</span>
            <div className="tape-track" aria-hidden>
              <div
                className="tape-playhead"
                style={{ width: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%` }}
              />
              {deck.cuePoints.map((cue) => (
                <button
                  key={cue.id}
                  className="tape-cue"
                  style={{ left: `${duration > 0 ? Math.min(100, (cue.time / duration) * 100) : 0}%` }}
                  onClick={() => onCueJump(cue.time)}
                  title={`Cue ${cue.name} — ${fmtT(cue.time)} (click to jump)`}
                >
                  ◆
                </button>
              ))}
              {deck.inPoint !== null && (
                <span className="tape-mark tape-in" style={{ left: `${duration > 0 ? Math.min(100, (deck.inPoint / duration) * 100) : 0}%` }} title={`In ${fmtT(deck.inPoint)}`}>[</span>
              )}
              {deck.outPoint !== null && (
                <span className="tape-mark tape-out" style={{ left: `${duration > 0 ? Math.min(100, (deck.outPoint / duration) * 100) : 0}%` }} title={`Out ${fmtT(deck.outPoint)}`}>]</span>
              )}
            </div>
          </div>
          <div className="row">
            <button disabled={!deck.clipPath} onClick={onAddCue} title="Mark a cue point at the current playhead">＋ Mark cue</button>
            {deck.cuePoints.map((cue) => (
              <span className="cue-chip" key={cue.id}>
                <button onClick={() => onCueJump(cue.time)} title={`Jump to ${cue.name} — ${fmtT(cue.time)}`}>
                  {cue.name} {fmtT(cue.time)}
                </button>
                <button className="cue-x" onClick={() => onRemoveCue(cue.id)} title={`Remove ${cue.name}`}>✕</button>
              </span>
            ))}
            {deck.cuePoints.length === 0 && <span className="status">No cue marks — hit ＋ Mark cue on the beat.</span>}
          </div>
          <div className="row">
            <button disabled={!deck.clipPath} onClick={onSetIn} title="Trim: loop starts here">Set In {deck.inPoint !== null ? fmtT(deck.inPoint) : ''}</button>
            <button disabled={!deck.clipPath} onClick={onSetOut} title="Trim: loop ends here">Set Out {deck.outPoint !== null ? fmtT(deck.outPoint) : ''}</button>
            <button disabled={deck.inPoint === null && deck.outPoint === null} onClick={onClearTrim}>Clear trim</button>
          </div>
          <div className="row">
            <label className="status">
              Play{' '}
              <select
                value={deck.playMode}
                onChange={(e) => onPlayMode(e.target.value as DeckConfig['playMode'])}
                aria-label={`Layer ${label} play mode`}
              >
                {PLAY_MODES.map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
            </label>
            <label className="status" title="Re-loop a slice of the clip, live, on the tap-BPM grid">
              Beat Loop{' '}
              <select
                value={deck.beatLoop}
                onChange={(e) => onBeatLoop(Number(e.target.value) as 0 | 1 | 2 | 4)}
                aria-label={`Layer ${label} beat loop`}
              >
                <option value={0}>Off</option>
                <option value={1}>1 beat</option>
                <option value={2}>2 beats</option>
                <option value={4}>4 beats</option>
              </select>
            </label>
            <span className="status">
              {deck.playMode === 'bounce' ? 'Ping-pong is frame-stepped on the way back — short loops hide it best.' : 'Muted, through this deck\u2019s pedals; the output window plays the same file.'}
            </span>
          </div>
        </div>
      )}

      {deck.kind === 'camera' && (
        <div className="video-controls">
          <p className="note">
            Live camera into this deck — also through its pedals.
            {camStatus === 'on'
              ? ' Camera is running.'
              : camStatus === 'loading'
                ? ' Starting camera…'
                : ' Camera is off.'}
          </p>
          <div className="row">
            <button onClick={() => onKind('shader')}>Stop camera</button>
            <span className="status">
              Status: {camStatus}
              {camError ? ` — ${camError}` : ''}
            </span>
          </div>
          <p className="note">
            The output window opens the camera itself too — if your
            camera can only be opened once, the output may stay black
            on that deck. Pick a clip or a shader for the output then.
          </p>
        </div>
      )}

      <h4>Layer — camera (gamepad)</h4>
      <div className="row">
        <span className="status">
          {gamepadLabel ? (
            <>🎮 {gamepadLabel}</>
          ) : (
            <>🎮 No pad — patch one in Settings → Gamepad</>
          )}
          {' · '}cam x {deck.camera.x.toFixed(2)} · y {deck.camera.y.toFixed(2)}
          {' · '}zoom {deck.camera.zoom.toFixed(2)}× · yaw {(deck.camera.rot * 180 / Math.PI).toFixed(0)}°
        </span>
        <button onClick={onResetCamera} title="Reset this layer's camera to centre / zoom 1.0">
          Reset camera
        </button>
        <button onClick={onFocusCamera} title="Drive this layer with the keyboard and mouse-look">
          ⌨ Focus
        </button>
      </div>

      <h4>Layer — blend &amp; transition</h4>
      <div className="row">
        <select
          value={deck.blend}
          onChange={(e) => onBlend(e.target.value as BlendMode)}
          aria-label={`Layer ${label} blend mode`}
        >
          {BLEND_MODES.map((b) => (
            <option key={b.id} value={b.id}>{b.label}</option>
          ))}
        </select>
        <label className="toggle">
          <input type="checkbox" checked={deck.solo} onChange={(e) => onSolo(e.target.checked)} /> Solo
        </label>
        <label className="toggle">
          <input type="checkbox" checked={deck.bypassed} onChange={(e) => onBypass(e.target.checked)} /> Bypass
        </label>
        <button
          className={cueActive ? 'cue-active' : ''}
          onClick={onToggleCue}
          title="Cue this layer in the FX Lab cue monitor — audition it before it goes live (the mix is untouched)"
        >
          {cueActive ? '🎧 Cued ✓' : '🎧 Cue'}
        </button>
        <label className="status">
          Render{' '}
          <select
            value={deck.renderScale}
            onChange={(e) => onRenderScale(Number(e.target.value) as 0.5 | 0.75 | 1)}
            aria-label={`Layer ${label} render resolution`}
          >
            <option value={1}>Full res</option>
            <option value={0.75}>¾ res</option>
            <option value={0.5}>½ res</option>
          </select>
        </label>
      </div>
      <div className="row">
        <select
          value={deck.transition}
          onChange={(e) => onTransition(e.target.value as import('./transitions').TransitionId)}
          aria-label={`Layer ${label} transition`}
        >
          {TRANSITION_DEFS.map((t) => (
            <option key={t.id} value={t.id}>{t.label}</option>
          ))}
        </select>
        <button
          data-learn-control
          className={learnCls(learnMode, midi.learnTarget, `transition:${label}`).trim() || undefined}
          {...learnArmProps(midi, learnMode, `transition:${label}`)}
          onClick={onFireTransition}
          title={learnMode ? "Click to arm this transition for MIDI Learn, then hit a pad" : "Fire this layer's transition now"}
        >▶ Fire transition</button>
        {boundNote(midi, `transition:${label}`) !== undefined && (
          <button className="unbind" title={`Note ${boundNote(midi, `transition:${label}`)} bound — click to clear`} onClick={() => midi.clearNoteMapping(Number(boundNote(midi, `transition:${label}`)))}>
            Note {boundNote(midi, `transition:${label}`)} ✕
          </button>
        )}
        {boundCc(midi, `transition:${label}`) !== undefined && (
          <button className="unbind" title={`CC ${boundCc(midi, `transition:${label}`)} bound — click to clear`} onClick={() => midi.clearMapping(Number(boundCc(midi, `transition:${label}`)))}>
            CC {boundCc(midi, `transition:${label}`)} ✕
          </button>
        )}
        <span className="status">
          {TRANSITION_DEFS.find((t) => t.id === deck.transition)?.description ?? ''}
        </span>
      </div>
      <div className="param-row">
        <label>Fade time</label>
        <input
          type="range" min={0.1} max={5} step={0.1} value={deck.transitionParams.duration}
          onChange={(e) => onTransitionParam('duration', Number(e.target.value))}
        />
        <span className="value">{deck.transitionParams.duration.toFixed(1)}s</span>
        <label>Amount</label>
        <input
          type="range" min={0} max={1} step={0.01} value={deck.transitionParams.p0}
          onChange={(e) => onTransitionParam('p0', Number(e.target.value))}
        />
        <span className="value">{deck.transitionParams.p0.toFixed(2)}</span>
      </div>
      <p className="note">
        The transition fires when this layer&apos;s source changes or a scene fires.
        {index < 2 ? ' The crossfader still blends A/B underneath it.' : ''}
      </p>

      <div
        className={`param-row${learnCls(learnMode, midi.learnTarget, `layer:${index}:opacity`)}`}
        {...learnArmProps(midi, learnMode, `layer:${index}:opacity`)}
        title={learnMode ? `Click to arm Layer ${label} level for MIDI Learn` : undefined}
      >
        <label>Layer level</label>
        <input
          type="range" min={0} max={1} step={0.01} value={deck.opacity}
          onChange={(e) => onOpacity(Number(e.target.value))}
        />
        <span className="value">{deck.opacity.toFixed(2)}</span>
        {boundCc(midi, `layer:${index}:opacity`) !== undefined && (
          <button
            className="unbind"
            title={`CC ${boundCc(midi, `layer:${index}:opacity`)} bound — click to clear`}
            onClick={() => midi.clearMapping(Number(boundCc(midi, `layer:${index}:opacity`)))}
          >
            CC {boundCc(midi, `layer:${index}:opacity`)} ✕
          </button>
        )}
      </div>

      <h4>Pedalboard — Deck {label}</h4>
      <p className="note">
        This deck&apos;s visual signal through guitar-pedal emulations —
        VHS yellow RCA → pedal → TV. GPU post-process, in order.
      </p>
      <div className="row">
        <select
          value={addPedalType}
          onChange={(e) => setAddPedalType(e.target.value as PedalType)}
        >
          <optgroup label="Audio DSP">
            {PEDAL_DEFS.filter((d) => d.kind === 'audio').map((d) => (
              <option key={d.type} value={d.type}>{d.label}</option>
            ))}
          </optgroup>
          <optgroup label="Video FX">
            {PEDAL_DEFS.filter((d) => d.kind === 'video').map((d) => (
              <option key={d.type} value={d.type}>{d.label}</option>
            ))}
          </optgroup>
        </select>
        <button
          disabled={deck.pedals.length >= MAX_PEDALS}
          onClick={() => onAddPedal(addPedalType)}
        >
          Add pedal
        </button>
        <span className="status">
          {deck.pedals.length}/{MAX_PEDALS} pedals
          {deck.pedals.length === 0 && ' — chain empty, picture passes through clean.'}
        </span>
      </div>
      <div className="pedal-grid">
        {deck.pedals.map((pedal, idx) => (
          <PedalRow
            key={pedal.id}
            pedal={pedal}
            index={idx}
            isFirst={idx === 0}
            isLast={idx === deck.pedals.length - 1}
            midi={midi}
            learnMode={learnMode}
            onToggle={(enabled) => onTogglePedal(pedal.id, enabled)}
            onWet={(wet) => onWetPedal(pedal.id, wet)}
            onToggleMix={() => onToggleMixPedal(pedal.id)}
            onParam={(key, value) => onPedalParam(pedal.id, key, value)}
            onMove={(dir) => onMovePedal(pedal.id, dir)}
            onRemove={() => onRemovePedal(pedal.id)}
          />
        ))}
      </div>
    </div>
  )
}
