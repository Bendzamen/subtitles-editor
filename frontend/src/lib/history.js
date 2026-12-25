import { withIds } from './cues.js'

/**
 * Undo history for the cue list.
 *
 * A running job (transcription or translation) writes into the document while the person may already be
 * editing it. States made during the job carry its id, and each result goes into all of those. So undoing an
 * edit never loses arriving subtitles, and one more undo brings back what was there before the job.
 */
const LIMIT = 200

/** `seq` is the last job event included here. It is saved with the cues, so a reload resumes exactly after it. */
export const initialHistory = (cues = [], job = null, seq = 0) => ({
  past: [],
  present: { cues, job },
  future: [],
  tag: null,
  seq,
})

function push(state, present, tag = null) {
  return { ...state, past: [...state.past, state.present].slice(-LIMIT), present, future: [], tag }
}

const everywhere = (state, job, change) => {
  const apply = (entry) => (entry.job === job ? { ...entry, cues: change(entry.cues) } : entry)
  return { ...state, past: state.past.map(apply), present: apply(state.present), future: state.future.map(apply) }
}

export function historyReducer(state, action) {
  switch (action.type) {
    case 'load':
      return initialHistory(action.cues, action.job ?? null, action.seq ?? 0)
    case 'edit': {
      if (action.cues === state.present.cues) return state
      const present = { ...state.present, cues: action.cues }
      // Typing in one field is one undo step, not one per letter.
      if (action.tag && action.tag === state.tag) return { ...state, present, future: [] }
      return push(state, present, action.tag ?? null)
    }
    case 'settle': // typing stopped or moved elsewhere: the next edit is a new step
      return state.tag ? { ...state, tag: null } : state
    case 'job-start':
      return { ...push(state, { cues: action.clear ? [] : state.present.cues, job: action.job }), seq: 0 }
    case 'job-cues': {
      const cues = withIds(action.cues)
      const next = everywhere(state, action.job, (existing) => withIds([...existing, ...cues]))
      return { ...next, seq: action.seq ?? state.seq }
    }
    case 'job-lines': {
      const lines = new Map(action.lines.map((l) => [l.id, l.text]))
      const next = everywhere(state, action.job, (existing) =>
        existing.map((c) => (lines.has(c.id) ? { ...c, source: c.source ?? c.text, text: lines.get(c.id) } : c)),
      )
      return { ...next, seq: action.seq ?? state.seq }
    }
    case 'job-end': {
      const clear = (entry) => (entry.job === action.job ? { ...entry, job: null } : entry)
      const past = state.past.map(clear)
      // A job that failed before producing anything should leave no trace.
      if (action.discardIfEmpty && state.present.job === action.job && !state.present.cues.length && past.length) {
        return { ...state, past: past.slice(0, -1), present: past.at(-1), future: [], tag: null }
      }
      return { ...state, past, present: clear(state.present), future: state.future.map(clear) }
    }
    case 'undo': {
      if (!state.past.length) return state
      return { ...state, past: state.past.slice(0, -1), present: state.past.at(-1), future: [state.present, ...state.future], tag: null }
    }
    case 'redo': {
      if (!state.future.length) return state
      return { ...state, past: [...state.past, state.present], present: state.future[0], future: state.future.slice(1), tag: null }
    }
    default:
      throw new Error(`Unknown action ${action.type}`)
  }
}
