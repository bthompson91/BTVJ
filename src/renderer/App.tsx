import { useCallback, useEffect, useRef, useState } from 'react'
import { useAudioAnalyser } from './audio'
import { useMidi } from './midi'
import { VisualRenderer } from './visuals'
import {
  DEFAULT_AUDIO,
  DEFAULT_PARAMS,
  PARAM_DEFS,
  type AudioLevels,
  type ParamKey,
  type Params,
  type VisualState,
} from './types'
import type { DisplayInfo, OutputState } from '../preload/preload'

const isOutput = window.location.hash === '#output'
const hasBridge = typeof window !== 'undefined' && !!window.btvj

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
  })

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
      // If the control window hasn't sent state yet, run the idle visual.
      const time = s.time || (performance.now() - start) / 1000
      renderer.render(s.params, effectiveAudio(s.audio, s.audio.level > 0), time)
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

  const onMidiCc = useCallback((param: ParamKey, normalised: number) => {
    const def = PARAM_DEFS.find((d) => d.key === param)
    if (!def) return
    const value = def.min + normalised * (def.max - def.min)
    setParams((prev) => ({ ...prev, [param]: value }))
  }, [])
  const midi = useMidi(onMidiCc)

  const [displays, setDisplays] = useState<DisplayInfo[]>([])
  const [outputDisplayId, setOutputDisplayId] = useState<number | ''>('')
  const [outputState, setOutputState] = useState<OutputState | null>(null)
  const [syphonOn, setSyphonOn] = useState(false)
  const [ndiStatus, setNdiStatus] = useState('')
  const [ndiOn, setNdiOn] = useState(false)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const startRef = useRef(performance.now())

  // Load displays + output state (Electron only; in a plain browser
  // this section just stays empty and the preview still works).
  useEffect(() => {
    const btvj = window.btvj
    if (!hasBridge || !btvj) return
    void btvj.getDisplays().then((d) => {
      setDisplays(d)
      const ext = d.find((x) => !x.primary)
      setOutputDisplayId(ext?.id ?? d[0]?.id ?? '')
    })
    void btvj.getOutputState().then(setOutputState)
    return btvj.onOutputState(setOutputState)
  }, [])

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
      const time = (performance.now() - startRef.current) / 1000
      const micOn = audio.micStatus === 'on'
      const raw = audio.levelsRef.current
      // Sound-reactive wiring:
      //  bass -> scale pulse + beat, treble -> hue shift, level -> brightness
      const p = paramsRef.current
      const eff: Params = {
        speed: p.speed,
        hue: (p.hue + raw.treble * 0.25) % 1,
        scale: p.scale * (1 + raw.bass * 0.45),
        brightness: Math.min(1.5, p.brightness * (0.55 + raw.level * 0.9)),
        strobe: p.strobe,
      }
      const state: VisualState = { params: eff, audio: raw, time }
      renderer.render(eff, raw, time)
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

  const meter = audio.meter
  const micOn = audio.micStatus === 'on'

  return (
    <div className="app">
      <header>
        <h1>BTVJ <span className="version">v0.1</span></h1>
        <span className="hint">
          {hasBridge ? 'Electron' : 'Browser preview — output window, MIDI + mic still work, NDI needs the app'}
        </span>
      </header>

      <main>
        <section className="panel preview-panel">
          <h2>Preview</h2>
          <canvas ref={canvasRef} className="preview-canvas" />
          <div className="meters">
            <Meter label="Bass" value={meter.bass} />
            <Meter label="Mid" value={meter.mid} />
            <Meter label="Treble" value={meter.treble} />
            <Meter label="Level" value={meter.level} />
            <span className={`beat ${meter.beat > 0.5 ? 'hit' : ''}`}>● BEAT</span>
          </div>
        </section>

        <section className="panel">
          <h2>Parameters</h2>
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
        </section>

        <section className="panel">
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

        <section className="panel">
          <h2>Output</h2>
          <div className="row">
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
            <button onClick={() => void showOutput()}>Show output</button>
            <button onClick={() => void hideOutput()}>Hide</button>
            <button onClick={() => void toggleFullscreen()}>Toggle fullscreen</button>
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
