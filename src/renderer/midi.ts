import { useCallback, useEffect, useRef, useState } from 'react'
export type MidiMessage = {
  input: string
  channel: number
  cc: number
  value: number
  time: string
}

const STORAGE_KEY = 'btvj.midiMap'
const NOTE_STORAGE_KEY = 'btvj.midiNotes'

function loadMap(): Record<number, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, string>
    const out: Record<number, string> = {}
    for (const [cc, key] of Object.entries(parsed)) {
      out[Number(cc)] = key
    }
    return out
  } catch {
    return {}
  }
}

function loadNoteMap(): Record<number, string> {
  try {
    const raw = localStorage.getItem(NOTE_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, string>
    const out: Record<number, string> = {}
    for (const [note, key] of Object.entries(parsed)) {
      out[Number(note)] = key
    }
    return out
  } catch {
    return {}
  }
}

/**
 * Web MIDI: list inputs, select one, MIDI Learn.
 * v0.8.3: one LEARN button in the header arms learn mode; clicking
 * a control arms it as the learn target, then the next CC / note
 * that arrives gets bound to that target and saved to localStorage
 * (and learn mode exits). A target is either a built-in parameter
 * key (e.g. "speed") or an ISF input key
 * "isf:<shaderId>:<inputName>". After that, moving the knob
 * live-adjusts the target (0..127 maps onto the target's min..max
 * range, via the onCc callback).
 * Note-on (v0.3): scene triggers. Hitting a pad/note while a target
 * is armed binds that note to the target ("scene:<id>",
 * "scene:next", "scene:prev", "overlay:toggle") and saves it to
 * localStorage (btvj.midiNotes). A bound note fires the target at
 * full value (via onNote); CCs can also fire scene targets
 * (value > 0.5 counts as a hit).
 */
export function useMidi(
  onCc: (target: string, normalised: number) => void,
  onNote?: (target: string, velocity: number) => void,
) {
  const [supported, setSupported] = useState(true)
  const [inputs, setInputs] = useState<{ id: string; name: string }[]>([])
  const [selectedId, setSelectedId] = useState<string>('')
  const [lastMessage, setLastMessage] = useState<MidiMessage | null>(null)
  const [learnTarget, setLearnTarget] = useState<string | null>(null)
  const [mappings, setMappings] = useState<Record<number, string>>(loadMap)
  const [noteMappings, setNoteMappings] = useState<Record<number, string>>(loadNoteMap)

  const onCcRef = useRef(onCc)
  onCcRef.current = onCc
  const onNoteRef = useRef(onNote)
  onNoteRef.current = onNote
  const learnTargetRef = useRef<string | null>(null)
  learnTargetRef.current = learnTarget
  const mappingsRef = useRef(mappings)
  mappingsRef.current = mappings
  const noteMappingsRef = useRef(noteMappings)
  noteMappingsRef.current = noteMappings
  const selectedIdRef = useRef('')
  selectedIdRef.current = selectedId
  const accessRef = useRef<MIDIAccess | null>(null)

  const refreshInputs = useCallback(() => {
    const access = accessRef.current
    if (!access) return
    const list = [...access.inputs.values()].map((i) => ({
      id: i.id,
      name: i.name ?? 'Unknown MIDI device',
    }))
    setInputs(list)
    setSelectedId((prev) => (list.some((i) => i.id === prev) ? prev : list[0]?.id ?? ''))
  }, [])

  useEffect(() => {
    let cancelled = false
    const nav = navigator as Navigator & {
      requestMIDIAccess?: (opts?: { sysex?: boolean }) => Promise<MIDIAccess>
    }
    if (typeof nav.requestMIDIAccess !== 'function') {
      setSupported(false)
      return
    }
    nav
      .requestMIDIAccess()
      .then((access) => {
        if (cancelled) return
        accessRef.current = access
        access.onstatechange = () => refreshInputs()
        access.inputs.forEach((input) => {
          input.onmidimessage = (ev: MIDIMessageEvent) => {
            // Only listen to the selected input (all inputs if none chosen yet).
            if (selectedIdRef.current && input.id !== selectedIdRef.current) return
            const data = ev.data
            if (!data || data.length < 3) return
            const [status, cc, value] = data
            const channel = (status & 0x0f) + 1
            const kind = status & 0xf0
            if (kind === 0x90 && value > 0) {
              // Note on: scene trigger (or Learn binding).
              setLastMessage({
                input: input.name ?? 'MIDI',
                channel,
                cc,
                value,
                time: new Date().toLocaleTimeString(),
              })
              const target = learnTargetRef.current
              if (target) {
                const next = { ...noteMappingsRef.current, [cc]: target }
                noteMappingsRef.current = next
                setNoteMappings(next)
                localStorage.setItem(NOTE_STORAGE_KEY, JSON.stringify(next))
                setLearnTarget(null)
                return
              }
              const noteTarget = noteMappingsRef.current[cc]
              if (noteTarget) onNoteRef.current?.(noteTarget, value / 127)
              return
            }
            if (kind !== 0xb0) return // control change only from here
            setLastMessage({
              input: input.name ?? 'MIDI',
              channel,
              cc,
              value,
              time: new Date().toLocaleTimeString(),
            })
            const target = learnTargetRef.current
            if (target) {
              // MIDI Learn: bind this CC to the waiting parameter.
              const next = { ...mappingsRef.current, [cc]: target }
              mappingsRef.current = next
              setMappings(next)
              localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
              setLearnTarget(null)
              return
            }
            const param = mappingsRef.current[cc]
            if (param) onCcRef.current(param, value / 127)
          }
        })
        refreshInputs()
      })
      .catch(() => setSupported(false))
    return () => {
      cancelled = true
    }
  }, [refreshInputs])

  const clearMapping = useCallback((cc: number) => {
    const next = { ...mappingsRef.current }
    delete next[cc]
    mappingsRef.current = next
    setMappings(next)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }, [])

  const clearNoteMapping = useCallback((note: number) => {
    const next = { ...noteMappingsRef.current }
    delete next[note]
    noteMappingsRef.current = next
    setNoteMappings(next)
    localStorage.setItem(NOTE_STORAGE_KEY, JSON.stringify(next))
  }, [])

  /** v0.4 Settings: wipe every CC + note binding at once. */
  const clearAllMappings = useCallback(() => {
    mappingsRef.current = {}
    noteMappingsRef.current = {}
    setMappings({})
    setNoteMappings({})
    try {
      localStorage.removeItem(STORAGE_KEY)
      localStorage.removeItem(NOTE_STORAGE_KEY)
    } catch {
      /* ignore */
    }
  }, [])

  return {
    supported, inputs, selectedId, setSelectedId,
    lastMessage, learnTarget, setLearnTarget, mappings, clearMapping,
    noteMappings, clearNoteMapping, clearAllMappings,
  }
}
