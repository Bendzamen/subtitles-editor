import { toTimestamp } from './time.js'

const TIMING = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})/

const seconds = (h, m, s, ms) => Number(h || 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000

/**
 * Reads SRT or WebVTT into [{start, end, text}].
 *
 * It looks for timing lines and ignores everything else about the layout, so missing numbers, extra blank
 * lines, Windows line ends and text with blank lines in it all survive.
 */
export function parseSubtitles(content) {
  const lines = content.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
  const cues = []
  let current = null
  let inNote = false
  const finish = () => {
    if (!current) return
    const { rows, ...cue } = current
    cue.text = rows.join('\n').replace(/\n{2,}/g, '\n').trim()
    if (cue.end > cue.start) cues.push(cue)
    current = null
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const match = line.match(TIMING)
    if (match) {
      finish()
      current = { start: seconds(...match.slice(1, 5)), end: seconds(...match.slice(5, 9)), rows: [] }
      inNote = false
    } else if (current && !inNote) {
      // The number (or VTT identifier) of the next cue is not part of this one's text.
      const next = lines[i + 1]
      const isNumber = next && TIMING.test(next) && (/^\s*\d+\s*$/.test(line) || !lines[i - 1]?.trim())
      if (/^(NOTE|STYLE|REGION)\b/.test(line) && !lines[i - 1]?.trim()) inNote = true
      else if (!isNumber) current.rows.push(line.trimEnd())
    }
  }
  finish()
  return cues.sort((a, b) => a.start - b.start)
}

/** Decodes subtitle bytes. Older Slovak and Czech files are usually Windows-1250, not UTF-8. */
export function decodeText(bytes) {
  const view = new Uint8Array(bytes)
  if (view[0] === 0xff && view[1] === 0xfe) return new TextDecoder('utf-16le').decode(view)
  if (view[0] === 0xfe && view[1] === 0xff) return new TextDecoder('utf-16be').decode(view)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(view)
  } catch {
    // Same bytes, two readings. Count the letters that only make sense in one of them.
    const central = new TextDecoder('windows-1250').decode(view)
    const western = new TextDecoder('windows-1252').decode(view)
    const count = (text, letters) => [...text].filter((c) => letters.includes(c)).length
    return count(central, 'ľščťžďňřěůőűąęłśźżĽŠČŤŽĎŇŘĚŮŐŰĄĘŁŚŹŻ') > count(western, 'ñõãàèìòùêîûïëåæøÑÕÃÀÈÌÒÙÊÎÛÏËÅÆØ¿¡')
      ? central
      : western
  }
}

/** which: "text" (what the editor shows), "source" (before translation) or "both". */
function textOf(cue, which) {
  if (which === 'source') return cue.source ?? cue.text
  if (which === 'both' && cue.source) return `${cue.text}\n${cue.source}`
  return cue.text
}

const usable = (cues, which) =>
  cues.map((c) => ({ ...c, text: textOf(c, which).trim().replace(/\n{2,}/g, '\n') })).filter((c) => c.text)

export const toSrt = (cues, which = 'text') =>
  usable(cues, which)
    .map((c, i) => `${i + 1}\n${toTimestamp(c.start)} --> ${toTimestamp(c.end)}\n${c.text}\n`)
    .join('\n')

export const toVtt = (cues, which = 'text') =>
  `WEBVTT\n\n${usable(cues, which)
    .map((c) => `${toTimestamp(c.start, '.')} --> ${toTimestamp(c.end, '.')}\n${c.text}\n`)
    .join('\n')}`

export const toPlainText = (cues, which = 'text') =>
  `${usable(cues, which)
    .map((c) => c.text.replace(/\n/g, ' ').replace(/<[^>]+>/g, ''))
    .join('\n')}\n`

export function download(content, filename) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: filename })
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
