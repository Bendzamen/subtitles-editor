const pad = (n, width = 2) => String(n).padStart(width, '0')

/** 3723.5 -> "01:02:03,500" (SRT) or "01:02:03.500" (VTT). */
export function toTimestamp(seconds, separator = ',') {
  const ms = Math.max(0, Math.round(seconds * 1000))
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${separator}${pad(ms % 1000, 3)}`
}

/** Short form for the interface: "2:03.5", or "1:02:03.5" past an hour. */
export function toClock(seconds, digits = 1) {
  const unit = 10 ** digits
  const total = Math.max(0, Math.floor(seconds * unit + 1e-6))
  const s = Math.floor(total / unit)
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  const fraction = digits ? `.${pad(total % unit, digits)}` : ''
  return `${h ? `${h}:${pad(m)}` : m}:${pad(s % 60)}${fraction}`
}

/** Reads "1:02:03,5", "2:03.5", "63.5" or "63,5". Returns null when it is not a time. */
export function parseTime(text) {
  const parts = text.trim().replace(',', '.').split(':')
  if (parts.length > 3 || !/^\d+(\.\d*)?$/.test(parts.at(-1))) return null
  if (!parts.slice(0, -1).every((p) => /^\d+$/.test(p))) return null
  return parts.reduce((total, part) => total * 60 + Number(part), 0)
}
