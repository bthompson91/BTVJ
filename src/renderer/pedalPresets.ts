// Effect presets + effect clips — BTVJ v0.6 Phase 2 (report gap 9).
//
// A preset is a saved pedal chain (up to 8 pedals, in order). Save
// one from any layer, fire it onto any layer — firing a preset is
// an "effect clip": the chain lands on
// a layer like a scene lands on the show. Presets live in
// localStorage (btvj.pedalPresets); they are performance data, not
// files in the repo.

import { newPedal, validPedalParams, type PedalInstance, type PedalType } from './pedals'

export type PedalPreset = {
  id: string
  name: string
  pedals: PedalInstance[]
  created: number
}

const PRESETS_KEY = 'btvj.pedalPresets'

export function newPresetId(): string {
  return `preset-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`
}

function validPedals(raw: unknown): PedalInstance[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      (p): p is PedalInstance =>
        !!p && typeof p === 'object' && typeof (p as PedalInstance).type === 'string',
    )
    .slice(0, 8)
    .map((p) => ({
      id: typeof p.id === 'string' ? p.id : newPedal(p.type).id,
      type: p.type,
      enabled: p.enabled !== false,
      wet: typeof p.wet === 'number' ? Math.min(1, Math.max(0, p.wet)) : 1,
      showMix: (p as PedalInstance).showMix === true,
      params: validPedalParams(p.type as PedalType, p.params),
    }))
}

export function loadPedalPresets(): PedalPreset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PRESETS_KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw
      .filter(
        (p): p is PedalPreset =>
          !!p && typeof p === 'object' && typeof (p as PedalPreset).id === 'string',
      )
      .map((p) => ({
        id: p.id,
        name: typeof p.name === 'string' && p.name ? p.name.slice(0, 40) : 'Preset',
        pedals: validPedals(p.pedals),
        created: typeof p.created === 'number' ? p.created : 0,
      }))
      .slice(0, 64)
  } catch {
    return []
  }
}

export function savePedalPresets(presets: PedalPreset[]) {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(presets))
  } catch {
    /* storage unavailable */
  }
}

/** Deep-copy a chain with fresh pedal ids, so firing a preset
 *  never shares pedal objects (and MIDI bindings) with the preset. */
export function cloneChainForFire(pedals: PedalInstance[]): PedalInstance[] {
  return JSON.parse(JSON.stringify(pedals)).map((p: PedalInstance) => ({
    ...p,
    id: newPedal(p.type).id,
  }))
}
