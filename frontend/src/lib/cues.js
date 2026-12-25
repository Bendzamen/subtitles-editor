/** Pure operations on a list of cues: [{id, start, end, text, source?}], always sorted by start. */

export const MIN_DURATION = 0.2
export const LIMITS = { lineChars: 42, lines: 2, cps: 20, minDuration: 0.7, maxDuration: 7 }

let counter = 0
/** Ids are stable and never reused, so selection and focus survive adding, deleting and sorting. */
export const newId = () => `c${Date.now().toString(36)}${(counter++).toString(36)}`

const round = (t) => Math.round(t * 1000) / 1000
const sorted = (cues) => [...cues].sort((a, b) => a.start - b.start || a.end - b.end)

export const withIds = (cues) =>
  sorted(cues.map((c) => ({ ...c, id: c.id ?? newId(), start: round(c.start), end: round(c.end) })))

export const indexOf = (cues, id) => cues.findIndex((c) => c.id === id)

export function updateCue(cues, id, patch) {
  const next = cues.map((c) => {
    if (c.id !== id) return c
    const cue = { ...c, ...patch }
    cue.start = round(Math.max(0, cue.start))
    cue.end = round(Math.max(cue.start + MIN_DURATION, cue.end))
    return cue
  })
  return 'start' in patch ? sorted(next) : next
}

export const removeCues = (cues, ids) => cues.filter((c) => !ids.includes(c.id))

/** Index of the cue showing at time t, or -1. Binary search: this runs on every animation frame. */
export function cueAt(cues, t) {
  const i = lastStartingBefore(cues, t)
  return i >= 0 && t < cues[i].end ? i : -1
}

/** Index of the last cue that starts at or before t, or -1. */
export function lastStartingBefore(cues, t) {
  let low = 0
  let high = cues.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (cues[middle].start <= t) low = middle + 1
    else high = middle - 1
  }
  return high
}

/** Adds an empty cue at t that fits the free space. Returns {cues, id}, or null when t is occupied. */
export function insertCue(cues, t, length = 2, limit = Infinity) {
  if (cueAt(cues, t) >= 0) return null
  const next = cues[lastStartingBefore(cues, t) + 1]
  let start = t
  const end = Math.min(t + length, next ? next.start : Infinity, limit)
  if (end - start < MIN_DURATION) {
    const previous = cues[lastStartingBefore(cues, t)]
    start = Math.max(previous?.end ?? 0, end - MIN_DURATION)
    if (end - start < MIN_DURATION - 1e-6) return null
  }
  const cue = { id: newId(), start: round(start), end: round(end), text: '' }
  return { cues: sorted([...cues, cue]), id: cue.id }
}

/** Splits text near a fraction of its length, on a space or line break. */
function splitText(text, fraction) {
  if (!text) return [text, text]
  const target = text.length * fraction
  const breaks = [...text.matchAll(/\s+/g)].map((m) => m.index)
  if (!breaks.length) return [text, '']
  const at = breaks.reduce((best, i) => (Math.abs(i - target) < Math.abs(best - target) ? i : best))
  return [text.slice(0, at).trim(), text.slice(at).trim()]
}

export function splitCue(cues, id, t) {
  const cue = cues.find((c) => c.id === id)
  if (!cue || t - cue.start < MIN_DURATION || cue.end - t < MIN_DURATION) return null
  const fraction = (t - cue.start) / (cue.end - cue.start)
  const [a, b] = splitText(cue.text, fraction)
  const first = { ...cue, end: round(t), text: a }
  const second = { ...cue, id: newId(), start: round(t), text: b }
  if (cue.source) [first.source, second.source] = splitText(cue.source, fraction)
  return { cues: cues.flatMap((c) => (c.id === id ? [first, second] : [c])), id: second.id }
}

const join = (a, b) => [a, b].filter((t) => t?.trim()).join(' ').replace(/\s*\n\s*/g, ' ')

export function mergeWithNext(cues, id) {
  const i = indexOf(cues, id)
  const next = cues[i + 1]
  if (i < 0 || !next) return null
  const merged = { ...cues[i], end: Math.max(cues[i].end, next.end), text: wrap(join(cues[i].text, next.text)) }
  if (cues[i].source || next.source) merged.source = join(cues[i].source, next.source)
  return [...cues.slice(0, i), merged, ...cues.slice(i + 2)]
}

export const shiftAll = (cues, offset) =>
  cues
    .map((c) => ({ ...c, start: round(Math.max(0, c.start + offset)), end: round(c.end + offset) }))
    .filter((c) => c.end - c.start >= MIN_DURATION / 2)

/** Breaks one long line into two balanced ones. */
export function wrap(text, limit = LIMITS.lineChars) {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= limit) return flat
  const words = flat.split(' ')
  let best = null
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ')
    const b = words.slice(i).join(' ')
    const over = Math.max(0, a.length - limit) + Math.max(0, b.length - limit)
    const score = over * 100 + Math.abs(a.length - b.length) - (/[,.;:!?…]$/.test(a) ? 12 : 0)
    if (!best || score < best.score) best = { score, text: `${a}\n${b}` }
  }
  return best?.text ?? flat
}

const visible = (text) => text.replace(/<[^>]+>/g, '')

export const charsPerSecond = (cue) =>
  visible(cue.text).replace(/\n/g, ' ').trim().length / Math.max(0.001, cue.end - cue.start)

/** Problems a viewer would notice, as short sentences. */
export function problems(cue, next) {
  const found = []
  const lines = visible(cue.text).split('\n')
  if (!cue.text.trim()) found.push('Empty')
  const longest = Math.max(...lines.map((l) => l.length))
  if (longest > LIMITS.lineChars) found.push(`Line has ${longest} characters; keep it to ${LIMITS.lineChars}`)
  if (lines.length > LIMITS.lines) found.push(`${lines.length} lines; keep it to ${LIMITS.lines}`)
  const cps = charsPerSecond(cue)
  if (cue.text.trim() && cps > LIMITS.cps) found.push(`Too fast to read: ${Math.round(cps)} characters a second`)
  if (cue.end - cue.start < LIMITS.minDuration) found.push('On screen for too short a time')
  if (cue.end - cue.start > LIMITS.maxDuration + 1) found.push('On screen for a long time')
  if (next && cue.end > next.start + 0.001) found.push('Overlaps the next subtitle')
  return found
}
