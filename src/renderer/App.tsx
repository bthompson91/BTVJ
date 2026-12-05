import { useCallback, useEffect, useRef, useState } from 'react'
import { useAudioAnalyser } from './audio'
import { useMidi } from './midi'
import { VisualRenderer, type DeckRenderInput } from './visuals'
import {
  DEFAULT_OVERLAY,
  loadDecks,
  loadOverlay,
  loadScenes,
  newSceneId,
  saveDecks,
  saveOverlay,
  saveScenes,
  type DeckConfig,
  type DeckState,
  type OverlayState,
  type Scene,
} from './decks'
import { useTapTempo } from './tempo'
import { CAMERA_DEVICE_KEY, useVideoSources } from './video'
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
  type PedalInstance,
  type PedalType,
} from './pedals'
import {
  DEFAULT_AUDIO,
  DEFAULT_PARAMS,
  PARAM_DEFS,
  type AudioLevels,
  type Params,
  type VisualState,
} from './types'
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
  const appliedVideoRef = useRef(['', ''])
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

      // v0.3 decks: render both sides of the mix, crossfade, present.
      if (s.decks) {
        const decks = s.decks
        decks.forEach((deck, i) => {
          const slot = i as 0 | 1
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
            values: deck.isfValues ?? {},
            params: s.params,
            audio,
            time,
            video: deck.kind === 'shader' ? null : video.getVideo(i as 0 | 1),
            pedals: deck.pedals ?? [],
          }
        })
        try {
          renderer.renderDeck(0, inputs[0])
        } catch (err) {
          console.error('Output: deck A render failed, falling back to built-in:', err)
          if (inputs[0].shader) failedRef.current.add(inputs[0].shaderId)
          renderer.renderDeck(0, { ...inputs[0], shader: null })
        }
        try {
          renderer.renderDeck(1, inputs[1])
        } catch (err) {
          console.error('Output: deck B render failed, falling back to built-in:', err)
          if (inputs[1].shader) failedRef.current.add(inputs[1].shaderId)
          renderer.renderDeck(1, { ...inputs[1], shader: null })
        }
        renderer.presentMix(s.crossfade ?? 0, decks[0].opacity, decks[1].opacity)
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

  return (
    <div className="output-wrap">
      <canvas ref={canvasRef} className="output-canvas" />
      <OverlayView overlay={overlay} scale={2} />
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
  const [view, setView] = useState<'performance' | 'settings'>('performance')
  const [params, setParams] = useState<Params>(DEFAULT_PARAMS)
  const paramsRef = useRef(params)
  paramsRef.current = params

  const audio = useAudioAnalyser()

  // --- Decks (v0.3): two sources, each with its own pedal chain ---
  const [decks, setDecks] = useState<[DeckConfig, DeckConfig]>(loadDecks)
  const decksRef = useRef(decks)
  decksRef.current = decks
  const compStateRef = useRef(createCompressorState())
  const lastTickRef = useRef(performance.now())

  const persistDecks = useCallback((next: [DeckConfig, DeckConfig]) => {
    setDecks(next)
    saveDecks(next)
  }, [])

  const updateDeck = useCallback(
    (i: 0 | 1, patch: Partial<DeckConfig>) => {
      const next = [...decksRef.current] as [DeckConfig, DeckConfig]
      next[i] = { ...next[i], ...patch }
      persistDecks(next)
    },
    [persistDecks],
  )

  const updateDeckPedal = useCallback(
    (
      deckIndex: 0 | 1,
      id: string,
      patch: Partial<PedalInstance> | ((p: PedalInstance) => PedalInstance),
    ) => {
      const next = [...decksRef.current] as [DeckConfig, DeckConfig]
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
    (deckIndex: 0 | 1, id: string, key: string, value: number) => {
      updateDeckPedal(deckIndex, id, (p) => ({
        ...p,
        params: { ...p.params, [key]: value },
      }))
    },
    [updateDeckPedal],
  )

  const failedShaderRef = useRef(new Set<string>())

  const setDeckShader = useCallback(
    (i: 0 | 1, id: string) => {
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
      // Deep-copy so the live decks never share pedal objects with
      // the stored snapshot.
      const copy = JSON.parse(JSON.stringify(scene.decks)) as [DeckConfig, DeckConfig]
      persistDecks(copy)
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
      setActiveSceneId(scene.id)
    },
    [persistDecks, setCrossfade, setOverlay],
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
      decks: JSON.parse(JSON.stringify(decksRef.current)) as [DeckConfig, DeckConfig],
      params: { ...paramsRef.current },
      crossfade: crossfadeRef.current,
      isfValues: JSON.parse(JSON.stringify(isfValuesRef.current)) as Record<
        string,
        Record<string, IsfValue>
      >,
      overlay: { ...overlayRef.current },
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
  //   "pedal:<pedalId>:<param>" / "pedal:<pedalId>:wet" — any deck's pedals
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
      return false
    },
    [setCrossfade, setOverlay, fireNextScene, firePrevScene, fireScene],
  )

  const onMidiCc = useCallback(
    (target: string, normalised: number) => {
      if (fireMidiTarget(target, normalised)) return
      const def = PARAM_DEFS.find((d) => d.key === target)
      if (def) {
        const value = def.min + normalised * (def.max - def.min)
        setParams((prev) => ({ ...prev, [def.key]: value }))
        return
      }
      if (target.startsWith('pedal:')) {
        const [, id, key] = target.split(':')
        if (!id || !key) return
        // Pedal ids are unique across decks — find which deck owns it.
        const deckIndex = decksRef.current.findIndex((d) =>
          d.pedals.some((p) => p.id === id),
        ) as 0 | 1
        if (deckIndex < 0) return
        const pedal = decksRef.current[deckIndex].pedals.find((p) => p.id === id)
        if (!pedal) return
        if (key === 'wet') {
          updateDeckPedal(deckIndex, id, { wet: normalised })
          return
        }
        const def = PEDAL_DEFS.find((d) => d.type === pedal.type)
        const knob = def?.knobs.find((k) => k.key === key)
        if (!knob) return
        setDeckPedalParam(deckIndex, id, key, knob.min + normalised * (knob.max - knob.min))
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
    [fireMidiTarget, setIsfValue, updateDeckPedal, setDeckPedalParam],
  )

  // Note-on fires the same scene/overlay targets at full value.
  const onMidiNote = useCallback(
    (target: string, _velocity: number) => {
      fireMidiTarget(target, 1)
    },
    [fireMidiTarget],
  )
  const midi = useMidi(onMidiCc, onMidiNote)

  const [displays, setDisplays] = useState<DisplayInfo[]>([])
  const [outputDisplayId, setOutputDisplayId] = useState<number | ''>('')
  const [outputState, setOutputState] = useState<OutputState | null>(null)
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

  // Resolve each deck's shader id to a loaded shader (or an error).
  const activeA = useActiveShader(decks[0].shaderId, installed)
  const activeB = useActiveShader(decks[1].shaderId, installed)
  const activeShaders = [activeA, activeB] as const
  const activeShadersRef = useRef(activeShaders)
  activeShadersRef.current = activeShaders
  const tempoRef = useRef(tempo)
  tempoRef.current = tempo

  // Seed ISF input defaults when a deck's shader first loads.
  useEffect(() => {
    for (const { active } of [activeA, activeB]) {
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
  }, [activeA.active, activeB.active])

  const deckCanvasRefs = [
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
      void video.applyDeck(i as 0 | 1, deck)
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

  // Preview render loop: deck thumbnails + mix preview, relay state
  // to the output window every frame.
  useEffect(() => {
    const mixCanvas = mixCanvasRef.current
    const deckCanvases = [deckCanvasRefs[0].current, deckCanvasRefs[1].current]
    if (!mixCanvas || !deckCanvases[0] || !deckCanvases[1]) return
    let mixRenderer: VisualRenderer
    let deckRenderers: VisualRenderer[]
    try {
      mixRenderer = new VisualRenderer(mixCanvas)
      deckRenderers = deckCanvases.map((c) => new VisualRenderer(c!))
    } catch (err) {
      console.error(err)
      return
    }
    let raf = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const now = performance.now()
      const dt = Math.min(0.1, (now - lastTickRef.current) / 1000)
      lastTickRef.current = now
      const time = (now - startRef.current) / 1000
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
      const p = paramsRef.current
      const eff: Params = {
        speed: p.speed,
        hue: (p.hue + aud.treble * 0.25) % 1,
        scale: p.scale * (1 + aud.bass * 0.45),
        brightness: Math.min(1.5, p.brightness * (0.55 + aud.level * 0.9)),
        strobe: p.strobe,
      }
      const deckInputs: DeckRenderInput[] = decksRef.current.map((deck, i) => {
        const slot = i as 0 | 1
        const active = activeShadersRef.current[i]?.active ?? null
        const failed = active ? failedShaderRef.current.has(active.parsed.id) : false
        return {
          kind: deck.kind,
          shaderId: deck.shaderId,
          shader: deck.kind === 'shader' && active && !failed ? active.parsed : null,
          values: active ? (isfValuesRef.current[active.parsed.id] ?? {}) : {},
          params: eff,
          audio: aud,
          time,
          video: deck.kind === 'shader' ? null : video.getVideo(slot),
          pedals: deck.pedals,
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
      ;([0, 1] as const).forEach((i) => {
        try {
          mixRenderer.renderDeck(i, deckInputs[i])
        } catch (err) {
          // ISF compile failure: fall back to built-in, never black-screen.
          console.error(`Deck ${i} render failed, falling back to built-in:`, err)
          if (deckInputs[i].shader) failedShaderRef.current.add(deckInputs[i].shaderId)
          try {
            mixRenderer.renderDeck(i, { ...deckInputs[i], shader: null })
          } catch {
            /* builtin failed too */
          }
        }
      })
      mixRenderer.presentMix(
        crossfadeRef.current,
        decksRef.current[0].opacity,
        decksRef.current[1].opacity,
      )

      // Relay to the output window (shader source only when it changes
      // — the output window caches it by shaderId).
      const deckStates: [DeckState, DeckState] = decksRef.current.map((deck, i) => {
        const active = activeShadersRef.current[i]?.active ?? null
        const failed = active ? failedShaderRef.current.has(active.parsed.id) : false
        const state: DeckState = {
          ...deck,
          isfValues: active ? (isfValuesRef.current[active.parsed.id] ?? {}) : {},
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
      }) as [DeckState, DeckState]
      const state: VisualState = {
        params: eff,
        audio: aud,
        time,
        shaderId: deckStates[0].shaderId,
        isfValues: deckStates[0].isfValues,
        pedals: decksRef.current[0].pedals,
        decks: deckStates,
        crossfade: crossfadeRef.current,
        overlay: overlayRef.current,
        videoTimes: [video.videoTime(0), video.videoTime(1)],
        videoPlaying: [decksRef.current[0].playing, decksRef.current[1].playing],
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
        if (deck.shaderId === id) updateDeck(i as 0 | 1, { shaderId: 'builtin' })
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
    async (deckIndex: 0 | 1) => {
      if (hasBridge && window.btvj) {
        const picked = await window.btvj.pickVideoFile()
        if (!picked) return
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
    [updateDeck],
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
  const [libraryDeck, setLibraryDeck] = useState<0 | 1>(0)
  // Tap beat shown on the meter when the tap clock is on.
  const beatShown = tempo.source === 'tap' ? tempo.tapBeat(performance.now()) : meter.beat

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

  return (
    <div className="app">
      <header className="deck-header">
        <div className="tape-slot" aria-hidden><span className="tape-label">BTVJ • VHS</span></div>
        <h1>BTVJ <span className="version">v0.4.2</span></h1>
        <span className="hint">
          {hasBridge ? 'Electron' : 'Browser preview — output window, MIDI + mic still work, NDI needs the app'}
        </span>
        <span className="deck-status">
          <span><span className="led led-red rec-blink" />REC</span>
          <span><span className="led led-green" />SP</span>
          <span><span className="led led-amber" />HI-FI</span>
        </span>
        {view === 'performance' ? (
          <button className="settings-button" onClick={() => setView('settings')}>
            ⚙ Settings
          </button>
        ) : (
          <button className="settings-button" onClick={() => setView('performance')}>
            ← Back to performance
          </button>
        )}
      </header>

      <main className={view === 'settings' ? 'performance-main view-hidden' : 'performance-main'}>
        <section className="panel preview-panel">
          <h2>Preview — Mix</h2>
          <div className="preview-deck">
            <canvas ref={mixCanvasRef} className="preview-canvas" />
            <div className="osd">
              <span className="osd-play">▶ PLAY</span>
              <span className="osd-mode">SP</span>
              <TapeCounter />
            </div>
            <OverlayView overlay={overlay} />
            <div className="scanlines" aria-hidden />
          </div>
          <div className="deck-thumbs">
            <div className="deck-thumb">
              <span className="deck-thumb-label">DECK A</span>
              <canvas ref={deckCanvasRefs[0]} className="deck-thumb-canvas" />
            </div>
            <div className="deck-thumb">
              <span className="deck-thumb-label">DECK B</span>
              <canvas ref={deckCanvasRefs[1]} className="deck-thumb-canvas" />
            </div>
            <div className="crossfader">
              <label>Crossfader</label>
              <input
                type="range" min={0} max={1} step={0.01} value={crossfade}
                onChange={(e) => setCrossfade(Number(e.target.value))}
                aria-label="Crossfader: 0 is deck A only, 1 is deck B only"
              />
              <span className="value">{crossfade.toFixed(2)}</span>
              <button
                className={midi.learnTarget === 'crossfade' ? 'learn active' : 'learn'}
                onClick={() => midi.setLearnTarget(midi.learnTarget === 'crossfade' ? null : 'crossfade')}
                title="MIDI Learn: click, then move a knob/fader"
              >
                {midi.learnTarget === 'crossfade' ? 'Move a knob…' : 'Learn'}
              </button>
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
        </section>

        <section className="panel decks-panel">
          <h2>Decks — A / B</h2>
          <p className="note">
            Two decks, one mix. Each deck is a shader, a video clip, or
            a live camera, with its own pedal chain. The crossfader in
            the Preview panel blends them (0 = A only, 1 = B only).
            Clips and camera run through the deck&apos;s pedals exactly
            like a shader does.
          </p>
          <div className="decks-grid">
            {([0, 1] as const).map((i) => (
              <DeckCard
                key={i}
                index={i}
                deck={decks[i]}
                installed={installed}
                activeShader={activeShaders[i].active}
                shaderError={activeShaders[i].error}
                isfValues={isfValues}
                midi={midi}
                camStatus={video.camStatus[i]}
                camError={video.camError[i]}
                clipError={video.clipError[i]}
                onShader={(id) => setDeckShader(i, id)}
                onKind={(kind) => updateDeck(i, { kind })}
                onOpacity={(v) => updateDeck(i, { opacity: v })}
                onPlaying={(playing) => updateDeck(i, { playing })}
                onPickClip={() => void pickClip(i)}
                onIsfValue={(name, v) => {
                  const active = activeShaders[i].active
                  if (active) setIsfValue(active.parsed.id, name, v)
                }}
                onUninstall={(file) => void uninstallShader(file)}
                onAddPedal={(type) => {
                  const next = [...decksRef.current] as [DeckConfig, DeckConfig]
                  next[i] = {
                    ...next[i],
                    pedals: [...next[i].pedals, newPedal(type)],
                  }
                  persistDecks(next)
                }}
                onTogglePedal={(id, enabled) => updateDeckPedal(i, id, { enabled })}
                onWetPedal={(id, wet) => updateDeckPedal(i, id, { wet })}
                onPedalParam={(id, key, value) => setDeckPedalParam(i, id, key, value)}
                onMovePedal={(id, dir) => {
                  const next = [...decksRef.current] as [DeckConfig, DeckConfig]
                  const arr = [...next[i].pedals]
                  const idx = arr.findIndex((p) => p.id === id)
                  const j = idx + dir
                  if (idx < 0 || j < 0 || j >= arr.length) return
                  ;[arr[idx], arr[j]] = [arr[j], arr[idx]]
                  next[i] = { ...next[i], pedals: arr }
                  persistDecks(next)
                }}
                onRemovePedal={(id) => {
                  const next = [...decksRef.current] as [DeckConfig, DeckConfig]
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
            <button onClick={firePrevScene} disabled={scenes.length === 0}>◀ Prev</button>
            <button onClick={fireNextScene} disabled={scenes.length === 0}>Next ▶</button>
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
                const learning = midi.learnTarget === target
                return (
                  <div
                    key={scene.id}
                    className={`scene-row ${scene.id === activeSceneId ? 'scene-active' : ''}`}
                  >
                    <span className="scene-index">{idx + 1}</span>
                    <strong className="scene-name">{scene.name}</strong>
                    <span className="scene-meta">
                      {scene.decks[0].kind === 'shader'
                        ? scene.decks[0].shaderId
                        : scene.decks[0].kind}{' '}
                      /{' '}
                      {scene.decks[1].kind === 'shader'
                        ? scene.decks[1].shaderId
                        : scene.decks[1].kind}
                      {' '}· fader {scene.crossfade.toFixed(2)}
                    </span>
                    <button onClick={() => fireScene(scene)}>Fire</button>
                    <button
                      className={learning ? 'learn active' : 'learn'}
                      onClick={() => midi.setLearnTarget(learning ? null : target)}
                      title="MIDI Learn: click, then hit a pad/note (or move a knob)"
                    >
                      {learning ? 'Hit a pad…' : 'Learn'}
                    </button>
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
            <button
              className={midi.learnTarget === 'scene:prev' ? 'learn active' : 'learn'}
              onClick={() => midi.setLearnTarget(midi.learnTarget === 'scene:prev' ? null : 'scene:prev')}
            >
              {midi.learnTarget === 'scene:prev' ? 'Hit a pad…' : 'Learn Prev'}
            </button>
            <button
              className={midi.learnTarget === 'scene:next' ? 'learn active' : 'learn'}
              onClick={() => midi.setLearnTarget(midi.learnTarget === 'scene:next' ? null : 'scene:next')}
            >
              {midi.learnTarget === 'scene:next' ? 'Hit a pad…' : 'Learn Next'}
            </button>
            <span className="status">Prev / Next also learnable from a pad or knob.</span>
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
            <label className="toggle">
              <input
                type="checkbox"
                checked={overlay.visible}
                onChange={(e) => setOverlay({ ...overlay, visible: e.target.checked })}
              />{' '}
              Show
            </label>
            <button
              className={midi.learnTarget === 'overlay:toggle' ? 'learn active' : 'learn'}
              onClick={() =>
                midi.setLearnTarget(midi.learnTarget === 'overlay:toggle' ? null : 'overlay:toggle')
              }
              title="MIDI Learn: click, then hit a pad/note (or move a knob)"
            >
              {midi.learnTarget === 'overlay:toggle' ? 'Hit a pad…' : 'Learn toggle'}
            </button>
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
          <p className="note">Built-in shader parameters — shared by both decks, used whenever a deck runs the Built-in Kaleidoscope shader.</p>
          <div className="mixer-strips">
          {PARAM_DEFS.map((def) => {
            const boundCc = Object.entries(midi.mappings).find(
              ([, key]) => key === def.key,
            )?.[0]
            const learning = midi.learnTarget === def.key
            return (
              <div className="param-row" key={def.key}>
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
                <button
                  className={learning ? 'learn active' : 'learn'}
                  onClick={() => midi.setLearnTarget(learning ? null : def.key)}
                  title="MIDI Learn: click, then move a knob/fader"
                >
                  {learning ? 'Move a knob…' : 'Learn'}
                </button>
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
        <section className="panel library-panel">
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
                    <button
                      onClick={() => setDeckShader(libraryDeck, entry.id)}
                    >
                      {decks[libraryDeck].shaderId === entry.id &&
                      decks[libraryDeck].kind === 'shader'
                        ? 'Selected ✓'
                        : `Load into Deck ${libraryDeck === 0 ? 'A' : 'B'}`}
                    </button>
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
                ? `Learning: move a knob for ${midi.learnTarget}…`
                : 'Click Learn on a parameter, then move a knob/fader.'}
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
            Individual bindings are cleared from the Learn buttons on the
            performance screen (CC ✕ / Note ✕ next to each parameter).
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
      </div>
    </div>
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

/** One ISF input row: slider / checkbox / colour / point / event button,
 *  with MIDI Learn for float inputs, same as the built-in parameters. */
function IsfInputRow({
  shaderId,
  input,
  value,
  onChange,
  midi,
}: {
  shaderId: string
  input: IsfInput
  value: IsfValue
  onChange: (v: IsfValue) => void
  midi: ReturnType<typeof useMidi>
}) {
  const target = `isf:${shaderId}:${input.name}`
  const boundCc = Object.entries(midi.mappings).find(([, key]) => key === target)?.[0]
  const learning = midi.learnTarget === target

  const learnButton = (
    <>
      <button
        className={learning ? 'learn active' : 'learn'}
        onClick={() => midi.setLearnTarget(learning ? null : target)}
        title="MIDI Learn: click, then move a knob/fader"
      >
        {learning ? 'Move a knob…' : 'Learn'}
      </button>
      {boundCc !== undefined && (
        <button
          className="unbind"
          title={`CC ${boundCc} bound — click to clear`}
          onClick={() => midi.clearMapping(Number(boundCc))}
        >
          CC {boundCc} ✕
        </button>
      )}
    </>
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
      <div className="param-row" key={input.name}>
        <label title={input.description}>{input.label}</label>
        <input
          type="range" min={min} max={max} step={step} value={v}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <span className="value">{v.toFixed(2)}</span>
        {learnButton}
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

/** One pedal in the chain: bypass, wet/dry, knobs (MIDI-learnable),
 *  reorder and remove. */
function PedalRow({
  pedal,
  index,
  isFirst,
  isLast,
  midi,
  onToggle,
  onWet,
  onParam,
  onMove,
  onRemove,
}: {
  pedal: PedalInstance
  index: number
  isFirst: boolean
  isLast: boolean
  midi: ReturnType<typeof useMidi>
  onToggle: (enabled: boolean) => void
  onWet: (wet: number) => void
  onParam: (key: string, value: number) => void
  onMove: (dir: -1 | 1) => void
  onRemove: () => void
}) {
  const def = PEDAL_DEFS.find((d) => d.type === pedal.type)
  if (!def) return null
  const wetTarget = `pedal:${pedal.id}:wet`
  const wetCc = Object.entries(midi.mappings).find(([, key]) => key === wetTarget)?.[0]
  const wetLearning = midi.learnTarget === wetTarget
  return (
    <div className={`pedal-row pedal-${pedal.type} ${pedal.enabled ? 'pedal-on' : 'pedal-off'}`}>
      <div className="row">
        <span className="pedal-led" aria-hidden />
        <strong className="pedal-label">
          {index + 1}. {def.label}
        </strong>
        {def.kind === 'video' && (
          <span className="pedal-kind" title="Video FX pedal — a picture effect, not an audio DSP emulation">
            VIDEO FX
          </span>
        )}
        <label className="toggle" title="Footswitch — click to bypass / engage">
          <input
            type="checkbox"
            checked={pedal.enabled}
            onChange={(e) => onToggle(e.target.checked)}
            aria-label={`${def.label} bypass`}
          />{' '}
          {pedal.enabled ? 'On' : 'Bypassed'}
        </label>
        <button disabled={isFirst} onClick={() => onMove(-1)} title="Move earlier in the chain">↑</button>
        <button disabled={isLast} onClick={() => onMove(1)} title="Move later in the chain">↓</button>
        <button onClick={onRemove}>Remove</button>
      </div>
      <p className="note">{def.description}</p>
      <div className="param-row">
        <label>Wet / dry</label>
        <input
          type="range" min={0} max={1} step={0.01} value={pedal.wet}
          onChange={(e) => onWet(Number(e.target.value))}
        />
        <span className="value">{pedal.wet.toFixed(2)}</span>
        <button
          className={wetLearning ? 'learn active' : 'learn'}
          onClick={() => midi.setLearnTarget(wetLearning ? null : wetTarget)}
          title="MIDI Learn: click, then move a knob/fader"
        >
          {wetLearning ? 'Move a knob…' : 'Learn'}
        </button>
        {wetCc !== undefined && (
          <button
            className="unbind"
            title={`CC ${wetCc} bound — click to clear`}
            onClick={() => midi.clearMapping(Number(wetCc))}
          >
            CC {wetCc} ✕
          </button>
        )}
      </div>
      {def.knobs.map((knob) => {
        const target = `pedal:${pedal.id}:${knob.key}`
        const boundCc = Object.entries(midi.mappings).find(([, key]) => key === target)?.[0]
        const learning = midi.learnTarget === target
        const value = pedal.params[knob.key] ?? knob.default
        return (
          <div className="param-row" key={knob.key}>
            <label>{knob.label}</label>
            <input
              type="range"
              min={knob.min}
              max={knob.max}
              step={knob.step ?? (knob.max - knob.min) / 100}
              value={value}
              onChange={(e) => onParam(knob.key, Number(e.target.value))}
            />
            <span className="value">{value.toFixed(2)}</span>
            <button
              className={learning ? 'learn active' : 'learn'}
              onClick={() => midi.setLearnTarget(learning ? null : target)}
              title="MIDI Learn: click, then move a knob/fader"
            >
              {learning ? 'Move a knob…' : 'Learn'}
            </button>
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
  camStatus,
  camError,
  clipError,
  onShader,
  onKind,
  onOpacity,
  onPlaying,
  onPickClip,
  onIsfValue,
  onUninstall,
  onAddPedal,
  onTogglePedal,
  onWetPedal,
  onPedalParam,
  onMovePedal,
  onRemovePedal,
}: {
  index: 0 | 1
  deck: DeckConfig
  installed: InstalledShaderMeta[]
  activeShader: ActiveShader | null
  shaderError: string
  isfValues: Record<string, Record<string, IsfValue>>
  midi: ReturnType<typeof useMidi>
  camStatus: string
  camError: string
  clipError: string
  onShader: (id: string) => void
  onKind: (kind: DeckConfig['kind']) => void
  onOpacity: (v: number) => void
  onPlaying: (playing: boolean) => void
  onPickClip: () => void
  onIsfValue: (name: string, v: IsfValue) => void
  onUninstall: (file: string) => void
  onAddPedal: (type: PedalType) => void
  onTogglePedal: (id: string, enabled: boolean) => void
  onWetPedal: (id: string, wet: number) => void
  onPedalParam: (id: string, key: string, value: number) => void
  onMovePedal: (id: string, dir: -1 | 1) => void
  onRemovePedal: (id: string) => void
}) {
  const [addPedalType, setAddPedalType] = useState<PedalType>('chorus')
  const label = index === 0 ? 'A' : 'B'
  const activeValues = activeShader ? (isfValues[activeShader.parsed.id] ?? {}) : {}
  return (
    <div className={`deck-card deck-${label.toLowerCase()}`}>
      <h3>Deck {label}</h3>
      <div className="row">
        <select
          value={deck.kind}
          onChange={(e) => onKind(e.target.value as DeckConfig['kind'])}
          aria-label={`Deck ${label} source`}
        >
          <option value="shader">Shader</option>
          <option value="clip">Video clip</option>
          <option value="camera">Live camera</option>
        </select>
        {deck.kind === 'shader' && (
          <select
            value={deck.shaderId}
            onChange={(e) => onShader(e.target.value)}
            aria-label={`Deck ${label} shader`}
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
                />
              ))}
            </>
          )}
        </>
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
          </div>
          {clipError && <p className="error">{clipError}</p>}
          <p className="note">
            Loops forever, muted. The clip runs through this deck&apos;s
            pedals, and the output window plays the same file.
          </p>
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

      <div className="param-row">
        <label>Deck level</label>
        <input
          type="range" min={0} max={1} step={0.01} value={deck.opacity}
          onChange={(e) => onOpacity(Number(e.target.value))}
        />
        <span className="value">{deck.opacity.toFixed(2)}</span>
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
      {deck.pedals.map((pedal, idx) => (
        <PedalRow
          key={pedal.id}
          pedal={pedal}
          index={idx}
          isFirst={idx === 0}
          isLast={idx === deck.pedals.length - 1}
          midi={midi}
          onToggle={(enabled) => onTogglePedal(pedal.id, enabled)}
          onWet={(wet) => onWetPedal(pedal.id, wet)}
          onParam={(key, value) => onPedalParam(pedal.id, key, value)}
          onMove={(dir) => onMovePedal(pedal.id, dir)}
          onRemove={() => onRemovePedal(pedal.id)}
        />
      ))}
    </div>
  )
}
