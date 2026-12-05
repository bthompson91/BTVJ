import { useCallback, useEffect, useRef, useState } from 'react'
export type MidiMessage = {
  input: string
  channel: number
  cc: number
  value: number
  time: string
}

const STORAGE_KEY = 'btvj.midiMap'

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

/**
 * Web MIDI: list inputs, select one, MIDI Learn.
 * Click a parameter's Learn button, then move a knob/fader — the CC
 * that arrives gets bound to that target and saved to localStorage.
 * A target is either a built-in parameter key (e.g. "speed") or an
 * ISF input key "isf:<shaderId>:<inputName>". After that, moving the
 * knob live-adjusts the target (0..127 maps onto the target's
 * min..max range, via the onCc callback).
 */
export function useMidi(onCc: (target: string, normalised: number) => void) {
  const [supported, setSupported] = useState(true)
  const [inputs, setInputs] = useState<{ id: string; name: string }[]>([])
  const [selectedId, setSelectedId] = useState<string>('')
  const [lastMessage, setLastMessage] = useState<MidiMessage | null>(null)
  const [learnTarget, setLearnTarget] = useState<string | null>(null)
  const [mappings, setMappings] = useState<Record<number, string>>(loadMap)

  const onCcRef = useRef(onCc)
  onCcRef.current = onCc
  const learnTargetRef = useRef<string | null>(null)
  learnTargetRef.current = learnTarget
  const mappingsRef = useRef(mappings)
  mappingsRef.current = mappings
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
            if ((status & 0xf0) !== 0xb0) return // control change only
            const channel = (status & 0x0f) + 1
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

  return {
    supported, inputs, selectedId, setSelectedId,
    lastMessage, learnTarget, setLearnTarget, mappings, clearMapping,
  }
}
