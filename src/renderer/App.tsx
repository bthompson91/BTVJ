import { useCallback, useEffect, useRef, useState } from 'react'
import { useAudioAnalyser } from './audio'
import { useMidi } from './midi'
import { VisualRenderer } from './visuals'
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

const SELECTED_SHADER_KEY = 'btvj.selectedShader'
const SHADER_VALUES_KEY = 'btvj.shaderValues'
const PEDALBOARD_KEY = 'btvj.pedalboard'

function loadPedalboard(): PedalInstance[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PEDALBOARD_KEY) ?? '[]') as unknown[]
    if (!Array.isArray(raw)) return []
    return raw
      .filter(
        (p): p is PedalInstance =>
          !!p && typeof p === 'object' &&
          typeof (p as PedalInstance).type === 'string' &&
          PEDAL_DEFS.some((d) => d.type === (p as PedalInstance).type),
      )
      .slice(0, MAX_PEDALS)
      .map((p) => ({
        id: typeof p.id === 'string' ? p.id : newPedal(p.type).id,
        type: p.type,
        enabled: p.enabled !== false,
        wet: typeof p.wet === 'number' ? Math.min(1, Math.max(0, p.wet)) : 1,
        params: { ...p.params },
      }))
  } catch {
    return []
  }
}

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

function OutputView() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stateRef = useRef<VisualState>({
    params: DEFAULT_PARAMS,
    audio: DEFAULT_AUDIO,
    time: 0,
    shaderId: 'builtin',
  })
  const activeRef = useRef<IsfShader | null>(null)
  const failedRef = useRef<string | null>(null)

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
    })
    let raf = 0
    const start = performance.now()
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const s = stateRef.current
      const time = s.time || (performance.now() - start) / 1000
      const audio = effectiveAudio(s.audio, s.audio.level > 0)
      renderer.setPedals(s.pedals ?? [])
      try {
        if (s.shaderId === 'builtin') {
          activeRef.current = null
          renderer.render(s.params, audio, time)
        } else if (failedRef.current === s.shaderId) {
          renderer.render(s.params, audio, time)
        } else if (s.shaderSource && activeRef.current?.id !== s.shaderId) {
          const parsed = parseIsf(s.shaderSource, `${s.shaderId}.fs`)
          if (!parsed.ok) {
            failedRef.current = s.shaderId
            console.error('Output: installed shader failed to parse:', parsed.error)
            renderer.render(s.params, audio, time)
          } else {
            activeRef.current = parsed.shader
            renderer.renderIsf(parsed.shader, s.isfValues ?? {}, audio, time)
          }
        } else if (activeRef.current) {
          renderer.renderIsf(activeRef.current, s.isfValues ?? {}, audio, time)
        } else {
          // Control hasn't sent the shader source yet — run built-in.
          renderer.render(s.params, audio, time)
        }
      } catch (err) {
        // Compile failure: fall back to built-in, don't retry this shader.
        console.error('Output: shader render failed, falling back to built-in:', err)
        failedRef.current = s.shaderId
        activeRef.current = null
        try {
          renderer.setBuiltin()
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
  }, [])

  return <canvas ref={canvasRef} className="output-canvas" />
}

/* ---------------- Control window ---------------- */

function ControlView() {
  const [params, setParams] = useState<Params>(DEFAULT_PARAMS)
  const paramsRef = useRef(params)
  paramsRef.current = params

  const audio = useAudioAnalyser()

  // --- Shaders ---
  const [shaderId, setShaderIdState] = useState<string>(() => {
    try {
      return localStorage.getItem(SELECTED_SHADER_KEY) ?? 'builtin'
    } catch {
      return 'builtin'
    }
  })
  const [installed, setInstalled] = useState<InstalledShaderMeta[]>([])
  const [activeShader, setActiveShader] = useState<ActiveShader | null>(null)
  const [isfValues, setIsfValues] = useState<Record<string, Record<string, IsfValue>>>(
    loadShaderValues,
  )
  const [shaderError, setShaderError] = useState('')
  const [shadersDir, setShadersDir] = useState('')

  // --- Pedalboard ---
  const [chain, setChain] = useState<PedalInstance[]>(loadPedalboard)
  const chainRef = useRef(chain)
  chainRef.current = chain
  const compStateRef = useRef(createCompressorState())
  const lastTickRef = useRef(performance.now())

  const persistChain = useCallback((next: PedalInstance[]) => {
    setChain(next)
    try {
      localStorage.setItem(PEDALBOARD_KEY, JSON.stringify(next))
    } catch {
      /* storage unavailable */
    }
  }, [])

  const updatePedal = useCallback(
    (id: string, patch: Partial<PedalInstance> | ((p: PedalInstance) => PedalInstance)) => {
      const next = chainRef.current.map((p) =>
        p.id === id ? (typeof patch === 'function' ? patch(p) : { ...p, ...patch }) : p,
      )
      persistChain(next)
    },
    [persistChain],
  )

  const setPedalParam = useCallback(
    (id: string, key: string, value: number) => {
      updatePedal(id, (p) => ({ ...p, params: { ...p.params, [key]: value } }))
    },
    [updatePedal],
  )

  const shaderIdRef = useRef(shaderId)
  shaderIdRef.current = shaderId
  const activeShaderRef = useRef<ActiveShader | null>(null)
  activeShaderRef.current = activeShader
  const isfValuesRef = useRef(isfValues)
  isfValuesRef.current = isfValues
  const failedShaderRef = useRef<string | null>(null)

  const setShaderId = useCallback((id: string) => {
    failedShaderRef.current = null
    setShaderError('')
    setShaderIdState(id)
    try {
      localStorage.setItem(SELECTED_SHADER_KEY, id)
    } catch {
      /* storage unavailable */
    }
  }, [])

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

  const installedRef = useRef(installed)
  installedRef.current = installed

  // MIDI: built-in params by key, ISF inputs by "isf:<shaderId>:<name>".
  const onMidiCc = useCallback(
    (target: string, normalised: number) => {
      const def = PARAM_DEFS.find((d) => d.key === target)
      if (def) {
        const value = def.min + normalised * (def.max - def.min)
        setParams((prev) => ({ ...prev, [def.key]: value }))
        return
      }
      if (target.startsWith('pedal:')) {
        const [, id, key] = target.split(':')
        if (!id || !key) return
        const pedal = chainRef.current.find((p) => p.id === id)
        if (!pedal) return
        if (key === 'wet') {
          updatePedal(id, { wet: normalised })
          return
        }
        const def = PEDAL_DEFS.find((d) => d.type === pedal.type)
        const knob = def?.knobs.find((k) => k.key === key)
        if (!knob) return
        setPedalParam(id, key, knob.min + normalised * (knob.max - knob.min))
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
    [setIsfValue, updatePedal, setPedalParam],
  )
  const midi = useMidi(onMidiCc)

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
  const [addPedalType, setAddPedalType] = useState<PedalType>('chorus')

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

  // Resolve the selected shader id to a loaded shader (or an error).
  useEffect(() => {
    if (shaderId === 'builtin') {
      setActiveShader(null)
      return
    }
    const meta = installed.find((m) => m.id === shaderId)
    if (!meta) return // installed list still loading
    if (meta.error) {
      setShaderError(`Shader "${meta.name}" is broken: ${meta.error}`)
      setActiveShader(null)
      return
    }
    if (!hasBridge || !window.btvj) {
      setShaderError('Installed shaders need the Electron app to load from disk.')
      setActiveShader(null)
      return
    }
    let cancelled = false
    void window.btvj
      .shadersLoad(meta.file)
      .then(({ source }) => {
        if (cancelled) return
        const parsed = parseIsf(source, meta.file)
        if (!parsed.ok) {
          setShaderError(`Shader "${meta.name}" failed to parse: ${parsed.error}`)
          setActiveShader(null)
          return
        }
        setShaderError('')
        setActiveShader({ meta, source, parsed: parsed.shader })
        setIsfValues((prev) => {
          if (prev[meta.id]) return prev
          const next = { ...prev, [meta.id]: isfDefaults(parsed.shader) }
          try {
            localStorage.setItem(SHADER_VALUES_KEY, JSON.stringify(next))
          } catch {
            /* ignore */
          }
          return next
        })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setShaderError(
          `Could not load shader "${meta.name}": ${err instanceof Error ? err.message : err}`,
        )
        setActiveShader(null)
      })
    return () => {
      cancelled = true
    }
  }, [shaderId, installed])

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const startRef = useRef(performance.now())
  const lastSentShaderRef = useRef<string>('')

  // Preview render loop + relay state to the output window every frame.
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
    let raf = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const now = performance.now()
      const dt = Math.min(0.1, (now - lastTickRef.current) / 1000)
      lastTickRef.current = now
      const time = (now - startRef.current) / 1000
      const micOn = audio.micStatus === 'on'
      const raw = audio.levelsRef.current
      // JS-side compressor: envelope follower on the audio levels,
      // before they reach any shader (see pedals.ts). The GLSL
      // compressor stage handles the picture's luminance.
      const compPedal = chainRef.current.find(
        (p) => p.type === 'compressor' && p.enabled,
      )
      const aud = compPedal
        ? applyCompressorToLevels(raw, compPedal, compStateRef.current, dt)
        : raw
      const p = paramsRef.current
      const eff: Params = {
        speed: p.speed,
        hue: (p.hue + aud.treble * 0.25) % 1,
        scale: p.scale * (1 + aud.bass * 0.45),
        brightness: Math.min(1.5, p.brightness * (0.55 + aud.level * 0.9)),
        strobe: p.strobe,
      }
      const active = activeShaderRef.current
      const values = active ? (isfValuesRef.current[active.parsed.id] ?? {}) : {}
      renderer.setPedals(chainRef.current)
      try {
        if (active && failedShaderRef.current !== active.parsed.id) {
          renderer.renderIsf(active.parsed, values, aud, time)
        } else {
          if (active) renderer.setBuiltin()
          renderer.render(eff, aud, time)
        }
      } catch (err) {
        // ISF compile failure: fall back to built-in, never black-screen.
        console.error('Shader render failed, falling back to built-in:', err)
        if (active) failedShaderRef.current = active.parsed.id
        setShaderError(
          `Shader "${active?.meta.name ?? '?'}" failed to compile and was skipped: ${
            err instanceof Error ? err.message : err
          }`,
        )
        try {
          renderer.setBuiltin()
          renderer.render(eff, aud, time)
        } catch {
          /* builtin failed too */
        }
      }
      const state: VisualState = {
        params: eff,
        audio: aud,
        time,
        shaderId: active && failedShaderRef.current !== active.parsed.id ? active.parsed.id : 'builtin',
        isfValues: values,
        pedals: chainRef.current,
      }
      // Send the shader source only when it changes — the output
      // window caches it by shaderId.
      if (state.shaderId !== 'builtin' && lastSentShaderRef.current !== state.shaderId) {
        state.shaderSource = active?.source
        state.shaderInputs = active?.parsed.inputs
        lastSentShaderRef.current = state.shaderId
      } else if (state.shaderId === 'builtin') {
        lastSentShaderRef.current = 'builtin'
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
      if (shaderId === file.replace(/\.fs$/i, '')) setShaderId('builtin')
      await refreshInstalled()
    } catch (err) {
      setShaderError(
        `Could not uninstall ${file}: ${err instanceof Error ? err.message : err}`,
      )
    }
  }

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
  const activeValues = activeShader ? (isfValues[activeShader.parsed.id] ?? {}) : {}

  return (
    <div className="app">
      <header className="deck-header">
        <h1>BTVJ <span className="version">v0.2</span></h1>
        <span className="hint">
          {hasBridge ? 'Electron' : 'Browser preview — output window, MIDI + mic still work, NDI needs the app'}
        </span>
        <span className="deck-status">
          <span><span className="led led-red rec-blink" />REC</span>
          <span><span className="led led-green" />SP</span>
          <span><span className="led led-amber" />HI-FI</span>
        </span>
      </header>

      <main>
        <section className="panel preview-panel">
          <h2>Preview</h2>
          <div className="preview-deck">
            <canvas ref={canvasRef} className="preview-canvas" />
            <div className="osd">
              <span className="osd-play">▶ PLAY</span>
              <span className="osd-mode">SP</span>
              <TapeCounter />
            </div>
            <div className="scanlines" aria-hidden />
          </div>
          <div className="meters">
            <Meter label="Bass" value={meter.bass} />
            <Meter label="Mid" value={meter.mid} />
            <Meter label="Treble" value={meter.treble} />
            <Meter label="Level" value={meter.level} />
            <span className={`beat ${meter.beat > 0.5 ? 'hit' : ''}`}>● BEAT</span>
          </div>
        </section>

        <section className="panel">
          <h2>Shader</h2>
          <div className="row">
            <select
              value={shaderId}
              onChange={(e) => setShaderId(e.target.value)}
            >
              <option value="builtin">Built-in Kaleidoscope (default)</option>
              {installed.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}{m.error ? ` — broken` : ''}
                </option>
              ))}
            </select>
            {activeShader && (
              <button onClick={() => void uninstallShader(activeShader.meta.file)}>
                Uninstall
              </button>
            )}
          </div>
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
              shaders from the Shader Library below — they are downloaded
              into your app data folder, never bundled in BTVJ.
            </p>
          )}
          {shaderError && <p className="error">{shaderError}</p>}
          {shadersDir && (
            <p className="note">Installed shaders live in: <code>{shadersDir}</code></p>
          )}

          {activeShader && (
            <>
              <h3>Shader controls</h3>
              {activeShader.meta.inputs.length === 0 && (
                <p className="note">This shader has no adjustable inputs.</p>
              )}
              {activeShader.meta.inputs.map((input) => (
                <IsfInputRow
                  key={input.name}
                  shaderId={activeShader.parsed.id}
                  input={input}
                  value={activeValues[input.name] ?? input.default}
                  onChange={(v) => setIsfValue(activeShader.parsed.id, input.name, v)}
                  midi={midi}
                />
              ))}
            </>
          )}
        </section>

        <section className="panel pedalboard-panel">
          <h2>Pedalboard</h2>
          <p className="note">
            Visual signal through guitar-pedal emulations — VHS yellow RCA
            → pedal → TV. The chain runs as a GPU post-process on the
            shader output, in order, in both the preview and the output
            window, for the built-in shader and installed ISF shaders.
            The compressor also tames the audio envelopes in JS.
            No real VST/AU — these are built-in emulations.
          </p>
          <div className="row">
            <select
              value={addPedalType}
              onChange={(e) => setAddPedalType(e.target.value as PedalType)}
            >
              {PEDAL_DEFS.map((d) => (
                <option key={d.type} value={d.type}>{d.label}</option>
              ))}
            </select>
            <button
              disabled={chain.length >= MAX_PEDALS}
              onClick={() => persistChain([...chainRef.current, newPedal(addPedalType)])}
            >
              Add pedal
            </button>
            <span className="status">
              {chain.length}/{MAX_PEDALS} pedals
              {chain.length === 0 && ' — chain empty, picture passes through clean.'}
            </span>
          </div>
          {chain.map((pedal, idx) => (
            <PedalRow
              key={pedal.id}
              pedal={pedal}
              index={idx}
              isFirst={idx === 0}
              isLast={idx === chain.length - 1}
              midi={midi}
              onToggle={(enabled) => updatePedal(pedal.id, { enabled })}
              onWet={(wet) => updatePedal(pedal.id, { wet })}
              onParam={(key, value) => setPedalParam(pedal.id, key, value)}
              onMove={(dir) => {
                const next = [...chainRef.current]
                const j = idx + dir
                if (j < 0 || j >= next.length) return
                ;[next[idx], next[j]] = [next[j], next[idx]]
                persistChain(next)
              }}
              onRemove={() =>
                persistChain(chainRef.current.filter((p) => p.id !== pedal.id))
              }
            />
          ))}
        </section>

        <section className="panel mixer-panel">
          <h2>Parameters — Mixer</h2>
          <p className="note">Built-in shader parameters — only used while the Built-in Kaleidoscope shader is selected.</p>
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
                      onClick={() => setShaderId(entry.id)}
                    >
                      {shaderId === entry.id ? 'Selected ✓' : 'Select'}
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
        </section>

        <section className="panel vu-panel">
          <h2>Sound reactive</h2>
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
      </main>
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
