import { describe, expect, it } from 'vitest'
import * as C from '../lib/cues.js'
import { historyReducer, initialHistory } from '../lib/history.js'
import { buildLevels, normalisation, PeakBuilder, peakBetween } from '../lib/peaks.js'
import { decodeText, parseSubtitles, toPlainText, toSrt, toVtt } from '../lib/subtitles.js'
import { parseTime, toClock, toTimestamp } from '../lib/time.js'

const cue = (id, start, end, text = id) => ({ id, start, end, text })

describe('time', () => {
  it('formats without rounding errors at the edges', () => {
    expect(toTimestamp(3723.5)).toBe('01:02:03,500')
    expect(toTimestamp(59.9996)).toBe('00:01:00,000')
    expect(toClock(62.05)).toBe('1:02.0')
    expect(toClock(3723.5)).toBe('1:02:03.5')
  })
  it('reads what people type and rejects the rest', () => {
    expect(parseTime('1:02:03,5')).toBe(3723.5)
    expect(parseTime(' 2:03.25 ')).toBe(123.25)
    expect(parseTime('63,5')).toBe(63.5)
    for (const bad of ['', 'abc', '1:2:3:4', '-5', '1::2']) expect(parseTime(bad)).toBeNull()
  })
})

describe('subtitle files', () => {
  it('survives a byte order mark, Windows line ends and missing numbers', () => {
    const cues = parseSubtitles('\uFEFF1\r\n00:00:01,000 --> 00:00:02,000\r\nAhoj\r\nsvet\r\n\r\n00:00:03,000 --> 00:00:04,000\r\nDruhý\r\n')
    expect(cues).toEqual([{ start: 1, end: 2, text: 'Ahoj\nsvet' }, { start: 3, end: 4, text: 'Druhý' }])
  })
  it('keeps text that is only a number, and text after a blank line', () => {
    const cues = parseSubtitles('1\n00:00:01,000 --> 00:00:02,000\n42\n\n2\n00:00:03,000 --> 00:00:04,000\nOne\n\nTwo\n\n3\n00:00:05,000 --> 00:00:06,000\nEnd')
    expect(cues.map((c) => c.text)).toEqual(['42', 'One\nTwo', 'End'])
  })
  it('reads WebVTT with settings, notes and identifiers', () => {
    const cues = parseSubtitles('WEBVTT\n\nNOTE hidden\n\nintro\n00:01.000 --> 00:02.500 align:start\nHello\n\nNOTE\nalso hidden\n\n00:03.000 --> 00:04.000\nBye')
    expect(cues).toEqual([{ start: 1, end: 2.5, text: 'Hello' }, { start: 3, end: 4, text: 'Bye' }])
  })
  it('round-trips through SRT', () => {
    const cues = [{ start: 0.04, end: 1.5, text: 'A\nB' }, { start: 3600, end: 3601.999, text: 'C' }]
    expect(parseSubtitles(toSrt(cues))).toEqual(cues)
  })
  it('numbers from 1 and leaves out empty cues', () => {
    const srt = toSrt([cue('a', 0, 1, ' '), cue('b', 1, 2, 'x')])
    expect(srt).toBe('1\n00:00:01,000 --> 00:00:02,000\nx\n')
  })
  it('exports the original, the translation or both', () => {
    const cues = [{ start: 0, end: 1, text: 'Ahoj', source: 'Hello' }]
    expect(toPlainText(cues)).toBe('Ahoj\n')
    expect(toPlainText(cues, 'source')).toBe('Hello\n')
    expect(toVtt(cues, 'both')).toContain('Ahoj\nHello')
  })
  it('recognises Windows-1250 Slovak and Windows-1252 French', () => {
    const slovak = Uint8Array.from([0x9d, 0x61, 0x9e, 0x6b, 0xfd, 0x20, 0xe8, 0x61, 0x73]) // ťažký čas
    expect(decodeText(slovak)).toBe('ťažký čas')
    const french = Uint8Array.from([0xe0, 0x20, 0x6c, 0x27, 0xea, 0x74, 0x72, 0x65]) // à l'être
    expect(decodeText(french)).toBe("à l'être")
    expect(decodeText(new TextEncoder().encode('ľščť'))).toBe('ľščť')
  })
})

describe('cues', () => {
  const list = [cue('a', 1, 2), cue('b', 3, 4), cue('c', 4, 6, 'one two three four')]
  it('finds the cue on screen, treating the end as exclusive', () => {
    expect([0, 1, 1.99, 2, 4, 5.9, 6].map((t) => C.cueAt(list, t))).toEqual([-1, 0, 0, -1, 2, 2, -1])
  })
  it('inserts into free space without overlapping', () => {
    const { cues, id } = C.insertCue(list, 2.5)
    expect(cues.find((c) => c.id === id)).toMatchObject({ start: 2.5, end: 3 })
    expect(C.insertCue(list, 1.5)).toBeNull()
    expect(C.insertCue([cue('a', 0, 1), cue('b', 1.05, 2)], 1.01)).toBeNull()
  })
  it('splits text with time and keeps every word', () => {
    const { cues, id } = C.splitCue(list, 'c', 5)
    expect(cues.slice(2).map((c) => c.text)).toEqual(['one two', 'three four'])
    expect(cues[3].id).toBe(id)
    expect(C.splitCue(list, 'c', 4.05)).toBeNull()
  })
  it('merges with the next cue', () => {
    expect(C.mergeWithNext(list, 'a')[0]).toMatchObject({ id: 'a', start: 1, end: 4, text: 'a b' })
    expect(C.mergeWithNext(list, 'c')).toBeNull()
  })
  it('keeps order and a minimum length when times change', () => {
    expect(C.updateCue(list, 'a', { start: 7, end: 7 }).map((c) => c.id)).toEqual(['b', 'c', 'a'])
    expect(C.updateCue(list, 'a', { end: 0 })[0].end).toBeCloseTo(1.2)
  })
  it('shifts everything and drops what falls off the start', () => {
    expect(C.shiftAll(list, -2).map((c) => [c.id, c.start])).toEqual([['b', 1], ['c', 2]])
  })
  it('reports reading problems', () => {
    expect(C.problems(cue('x', 0, 1, 'x'.repeat(50)))).toHaveLength(2)
    expect(C.problems(cue('x', 0, 2, 'Fine.'), cue('y', 1.5, 3))).toEqual(['Overlaps the next subtitle'])
    expect(C.problems(cue('x', 0, 2, 'Fine.'), cue('y', 2, 3))).toEqual([])
  })
})

describe('undo history', () => {
  const run = (state, ...actions) => actions.reduce(historyReducer, state)
  const texts = (s) => s.present.cues.map((c) => c.text)
  it('treats typing in one field as one step', () => {
    const s = run(
      initialHistory([cue('a', 0, 1, '')]),
      { type: 'edit', cues: [cue('a', 0, 1, 'H')], tag: 'text:a' },
      { type: 'edit', cues: [cue('a', 0, 1, 'Hi')], tag: 'text:a' },
      { type: 'undo' },
    )
    expect(texts(s)).toEqual([''])
    expect(texts(run(s, { type: 'redo' }))).toEqual(['Hi'])
  })
  it('keeps arriving subtitles when an edit made during the job is undone', () => {
    const s = run(
      initialHistory([cue('old', 0, 1)]),
      { type: 'job-start', job: 'j', clear: true },
      { type: 'job-cues', job: 'j', cues: [cue('n1', 0, 1, 'first')] },
      { type: 'edit', cues: [cue('n1', 0, 1, 'edited')] },
      { type: 'job-cues', job: 'j', cues: [cue('n2', 2, 3, 'second')] },
    )
    expect(texts(s)).toEqual(['edited', 'second'])
    const undone = run(s, { type: 'undo' })
    expect(texts(undone)).toEqual(['first', 'second'])
    expect(texts(run(undone, { type: 'undo' }))).toEqual(['old'])
  })
  it('leaves no trace of a job that failed before producing anything', () => {
    const s = run(initialHistory([cue('old', 0, 1)]), { type: 'job-start', job: 'j', clear: true }, { type: 'job-end', job: 'j', discardIfEmpty: true })
    expect(texts(s)).toEqual(['old'])
    expect(s.past).toHaveLength(0)
  })
  it('keeps the first original when translating twice', () => {
    const s = run(
      initialHistory([cue('a', 0, 1, 'Hello')]),
      { type: 'job-start', job: 'j' },
      { type: 'job-lines', job: 'j', lines: [{ id: 'a', text: 'Ahoj' }] },
      { type: 'job-end', job: 'j' },
      { type: 'job-start', job: 'k' },
      { type: 'job-lines', job: 'k', lines: [{ id: 'a', text: 'Hallo' }, { id: 'deleted', text: 'x' }] },
    )
    expect(s.present.cues[0]).toMatchObject({ source: 'Hello', text: 'Hallo' })
  })
})

describe('waveform', () => {
  it('puts loud audio at the right time, also when audio arrives in pieces', () => {
    const b = new PeakBuilder(1)
    b.add([new Float32Array(16000)], 16000, 0)
    b.add([new Float32Array(16000).fill(0.5)], 16000, 1)
    b.add([new Float32Array(48000)], 48000, 2)
    const peaks = b.result()
    expect(peaks.length).toBe(300)
    expect([peaks[99], peaks[100], peaks[199], peaks[200]]).toEqual([0, 127, 127, 0])
  })
  it('never loses a short click when zoomed out', () => {
    const peaks = new Uint8Array(100 * 3600)
    peaks[123456] = 200
    const levels = buildLevels(peaks)
    expect(peakBetween(levels, 1200, 1260)).toBe(200)
    expect(peakBetween(levels, 1300, 1360)).toBe(0)
  })
  it('scales quiet recordings up and ignores a single spike', () => {
    const quiet = new Uint8Array(10000).fill(25)
    quiet[5] = 255
    expect(normalisation(quiet)).toBeCloseTo(255 / 25)
  })
})
