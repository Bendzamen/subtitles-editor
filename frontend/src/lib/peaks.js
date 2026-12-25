/** Loudness of the audio, 100 values a second, as bytes. An hour takes 360 kB. */
export const PEAKS_PER_SECOND = 100

export class PeakBuilder {
  constructor(expectedSeconds = 60) {
    this.data = new Uint8Array(Math.ceil(expectedSeconds * PEAKS_PER_SECOND) + PEAKS_PER_SECOND)
    this.length = 0
  }

  /** channels: Float32Array[] at any sample rate; time: where they start, in seconds. */
  add(channels, sampleRate, time) {
    const frames = channels[0].length
    const last = Math.ceil((time + frames / sampleRate) * PEAKS_PER_SECOND)
    if (last > this.data.length) {
      const bigger = new Uint8Array(Math.max(last, Math.ceil(this.data.length * 1.5)))
      bigger.set(this.data)
      this.data = bigger
    }
    for (const samples of channels) {
      for (let i = 0; i < frames; i++) {
        const slot = Math.floor((time + i / sampleRate) * PEAKS_PER_SECOND)
        if (slot < 0) continue
        const value = Math.min(255, Math.abs(samples[i]) * 255)
        if (value > this.data[slot]) this.data[slot] = value
      }
    }
    this.length = Math.max(this.length, last)
  }

  result() {
    return this.data.slice(0, this.length)
  }
}

/** Halved copies of the peaks, so drawing three hours zoomed out costs the same as one minute. */
export function buildLevels(peaks) {
  const levels = [peaks]
  while (levels.at(-1).length > 2048) {
    const from = levels.at(-1)
    const to = new Uint8Array(Math.ceil(from.length / 2))
    for (let i = 0; i < to.length; i++) to[i] = Math.max(from[i * 2], from[i * 2 + 1] ?? 0)
    levels.push(to)
  }
  return levels
}

/** Loudest value between two times, read from the coarsest level that is still precise enough. */
export function peakBetween(levels, from, to) {
  let level = 0
  let perSecond = PEAKS_PER_SECOND
  while (level < levels.length - 1 && (to - from) * perSecond > 4) {
    level++
    perSecond /= 2
  }
  const data = levels[level]
  const end = Math.min(data.length, Math.max(Math.floor(from * perSecond) + 1, Math.ceil(to * perSecond)))
  let peak = 0
  for (let i = Math.max(0, Math.floor(from * perSecond)); i < end; i++) if (data[i] > peak) peak = data[i]
  return peak
}

/** Scale that makes normal speech fill the height, whatever the recording level. */
export function normalisation(peaks) {
  if (!peaks.length) return 1
  const histogram = new Uint32Array(256)
  for (const p of peaks) histogram[p]++
  let left = peaks.length * 0.005
  let level = 255
  while (level > 1 && (left -= histogram[level]) > 0) level--
  return 255 / Math.max(12, level)
}
