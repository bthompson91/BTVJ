// Undo — BTVJ v0.6 Phase 2 (report gap 15).
//
// A snapshot stack of the whole show state (decks, params,
// crossfader, overlay, mapping, master pedals), as JSON strings,
// capped at 50. Snapshots are pushed before discrete actions
// (scene fire, pedal add/remove/move, preset fire, deck source
// change, mapping tape slot-in) — not on every slider tick, or the
// stack would fill with one drag. Ctrl+Z (or the Undo button)
// restores the last snapshot. Session-only: the stack is not
// persisted, so it empties when the app restarts.

export type UndoSnapshot = {
  decks: unknown
  params: unknown
  crossfade: number
  overlay: unknown
  mapping: unknown
  masterPedals: unknown
}

export function createUndoStack(cap = 50) {
  let stack: string[] = []
  return {
    get size() {
      return stack.length
    },
    get canUndo() {
      return stack.length > 0
    },
    push(snap: UndoSnapshot) {
      try {
        stack.push(JSON.stringify(snap))
      } catch {
        return
      }
      if (stack.length > cap) stack = stack.slice(stack.length - cap)
    },
    pop(): UndoSnapshot | null {
      const raw = stack.pop()
      if (!raw) return null
      try {
        return JSON.parse(raw) as UndoSnapshot
      } catch {
        return null
      }
    },
    clear() {
      stack = []
    },
  }
}

export type UndoStack = ReturnType<typeof createUndoStack>
