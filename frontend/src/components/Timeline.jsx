import { Magnet, ZoomIn, ZoomOut } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { lastStartingBefore, MIN_DURATION } from '../lib/cues.js'
import { renderMarkup } from '../lib/markup.jsx'
import { peakBetween } from '../lib/peaks.js'
import { toClock } from '../lib/time.js'
import { Button, useStored } from './ui.jsx'

const RULER = 24
const LANE = 46
const MAX_SCALE = 500
const SNAP_PIXELS = 8
const STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]

/**
 * Subtitles over the waveform. The scroll container is a real one, so trackpads, inertia and the scrollbar behave
 * normally. Only what is visible is drawn: a three-hour film costs the same as a clip.
 */
export default function Timeline({ player, cues, selectedId, levels, gain, duration, reading, error, onSelect, onChange, onCreate }) {
  const scroller = useRef(null)
  const canvas = useRef(null)
  const playhead = useRef(null)
  const [size, setSize] = useState({ width: 800, height: 180 })
  const [zoom, setZoom] = useState(80) // pixels per second
  const [range, setRange] = useState([0, 20])
  const [draft, setDraft] = useState(null)
  const [snap, setSnap] = useStored('snap', true)
  const anchor = useRef(null)
  const holdFollow = useRef(0)

  const fit = size.width / duration
  const scale = Math.min(MAX_SCALE, Math.max(fit, zoom))

  useLayoutEffect(() => {
    const element = scroller.current
    const measure = () => setSize({ width: element.clientWidth || 800, height: element.clientHeight || 180 })
    measure()
    if (!globalThis.ResizeObserver) return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // -- drawing -------------------------------------------------------------------------------------
  const draw = useCallback(() => {
    const element = canvas.current
    const context = element?.getContext?.('2d')
    if (!context) return
    const { width, height } = size
    const ratio = devicePixelRatio || 1
    if (element.width !== Math.round(width * ratio) || element.height !== Math.round(height * ratio)) {
      element.width = Math.round(width * ratio)
      element.height = Math.round(height * ratio)
    }
    const style = getComputedStyle(element)
    const color = (name) => style.getPropertyValue(name)
    const left = scroller.current.scrollLeft
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.clearRect(0, 0, width, height)

    // Ruler: the smallest step whose labels do not touch.
    const step = STEPS.find((s) => s * scale >= 74) ?? STEPS.at(-1)
    context.font = `12px ${style.fontFamily}`
    context.textBaseline = 'middle'
    const digits = step < 1 ? (step === 0.25 ? 2 : 1) : 0
    for (let i = Math.floor(left / scale / step); i * step * scale < left + width; i++) {
      const x = Math.round(i * step * scale - left) + 0.5
      context.fillStyle = color('--line')
      context.fillRect(x, RULER - 7, 1, 7)
      for (let k = 1; k < 5; k++) context.fillRect(Math.round(x + (k * step * scale) / 5), RULER - 3, 1, 3)
      context.fillStyle = color('--quiet')
      if (i >= 0) context.fillText(toClock(i * step, digits), x + 5, 9)
    }

    if (!levels) return
    const top = RULER + LANE + 6
    const middle = top + (height - top - 6) / 2
    const reach = (height - top - 6) / 2
    context.fillStyle = color('--wave')
    for (let x = 0; x < width; x += 2) {
      const from = (left + x) / scale
      const peak = Math.min(1, (peakBetween(levels, from, from + 2 / scale) * gain) / 255)
      const half = Math.max(0.5, peak * reach)
      context.fillRect(x, middle - half, 1.4, half * 2)
    }
  }, [size, scale, levels, gain])

  const frame = useRef(0)
  const schedule = useCallback(() => {
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(draw)
  }, [draw])

  useLayoutEffect(() => {
    // Zooming keeps the time under the pointer (or the playhead) where it was.
    const element = scroller.current
    if (anchor.current) {
      element.scrollLeft = anchor.current.time * scale - anchor.current.x
      anchor.current = null
    }
    draw()
    const from = element.scrollLeft / scale
    setRange([from - size.width / scale, from + (2 * size.width) / scale])
  }, [draw, scale, size])

  useEffect(() => {
    const theme = matchMedia?.('(prefers-color-scheme: dark)')
    theme?.addEventListener?.('change', schedule)
    document.fonts?.ready.then(schedule)
    return () => theme?.removeEventListener?.('change', schedule)
  }, [schedule])

  const onScroll = () => {
    schedule()
    const from = scroller.current.scrollLeft / scale
    const to = from + size.width / scale
    if (from < range[0] + (to - from) / 4 || to > range[1] - (to - from) / 4) setRange([from - (to - from), to + (to - from)])
  }

  // -- playhead ------------------------------------------------------------------------------------
  useEffect(() => {
    const element = scroller.current
    const place = () => {
      playhead.current.style.transform = `translateX(${player.time * scale}px)`
    }
    place()
    return player.subscribe((_, kind) => {
      place()
      const x = player.time * scale - element.scrollLeft
      if (kind === 'time' && player.playing) {
        if (performance.now() < holdFollow.current) return
        if (x > size.width * 0.92 || x < 0) element.scrollLeft = player.time * scale - size.width * 0.08
      } else if (kind === 'seek' && (x < 24 || x > size.width - 24)) {
        element.scrollLeft = player.time * scale - size.width * 0.3
      }
    })
  }, [player, scale, size.width])

  // -- zoom ----------------------------------------------------------------------------------------
  const zoomTo = useCallback(
    (next, x) => {
      const left = scroller.current.scrollLeft
      const at = x ?? Math.min(size.width, Math.max(0, player.time * scale - left))
      anchor.current = { time: (left + at) / scale, x: at }
      setZoom(Math.min(MAX_SCALE, Math.max(fit, next)))
    },
    [fit, player, scale, size.width],
  )
  useEffect(() => {
    const element = scroller.current
    const onWheel = (e) => {
      holdFollow.current = performance.now() + 2500
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        zoomTo(scale * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.01)), e.clientX - element.getBoundingClientRect().left)
      } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault()
        element.scrollLeft += e.deltaY * (e.deltaMode ? 24 : 1)
      }
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [scale, zoomTo])

  // -- pointer -------------------------------------------------------------------------------------
  const timeAt = (e) => {
    const box = scroller.current.getBoundingClientRect()
    return Math.min(duration, Math.max(0, (e.clientX - box.left + scroller.current.scrollLeft) / scale))
  }

  const scrub = (e) => {
    if (e.button !== 0) return
    const element = e.currentTarget
    element.setPointerCapture?.(e.pointerId)
    player.seek(timeAt(e), 'scrub')
    const move = (m) => player.seek(timeAt(m), 'scrub')
    const stop = () => {
      element.removeEventListener('pointermove', move)
      element.removeEventListener('pointerup', stop)
      element.removeEventListener('pointercancel', stop)
    }
    element.addEventListener('pointermove', move)
    element.addEventListener('pointerup', stop)
    element.addEventListener('pointercancel', stop)
  }

  const latest = useRef(null)
  latest.current = { cues, scale, snap, duration, onChange, onSelect, player }

  const dragCue = useCallback((e, cue, mode) => {
    if (e.button !== 0) return
    e.stopPropagation()
    const { cues, scale, snap, duration, onChange, onSelect, player } = latest.current
    const element = e.currentTarget
    element.setPointerCapture?.(e.pointerId)
    const i = cues.findIndex((c) => c.id === cue.id)
    const floor = cues[i - 1]?.end ?? 0
    const ceiling = cues[i + 1]?.start ?? Math.max(duration, cue.end)
    const origin = e.clientX
    let result = null

    const move = (m) => {
      const dx = m.clientX - origin
      if (!result && Math.abs(dx) < 3) return
      const delta = dx / scale
      const pull = (time) => {
        if (!snap || m.altKey) return time
        const near = [player.time, floor, ceiling].filter((t) => Math.abs(t - time) * scale < SNAP_PIXELS)
        return near.sort((a, b) => Math.abs(a - time) - Math.abs(b - time))[0] ?? time
      }
      let { start, end } = cue
      if (mode === 'start') start = Math.min(end - MIN_DURATION, Math.max(floor, pull(start + delta)))
      else if (mode === 'end') end = Math.max(start + MIN_DURATION, Math.min(ceiling, pull(end + delta)))
      else {
        const length = end - start
        start += delta
        const byStart = pull(start)
        const byEnd = pull(start + length) - length
        start = byStart !== start ? byStart : byEnd
        // Overlapping files happen; never let the limits push the cue where it was not.
        start = Math.max(Math.min(floor, cue.start), Math.min(start, Math.max(ceiling - length, cue.start)))
        end = start + length
      }
      result = { id: cue.id, start, end }
      setDraft(result)
    }
    const stop = (u) => {
      element.removeEventListener('pointermove', move)
      element.removeEventListener('pointerup', stop)
      element.removeEventListener('pointercancel', stop)
      setDraft(null)
      if (u.type === 'pointercancel') return
      if (result) onChange(cue.id, { start: result.start, end: result.end })
      onSelect(cue.id, { seek: !result })
    }
    element.addEventListener('pointermove', move)
    element.addEventListener('pointerup', stop)
    element.addEventListener('pointercancel', stop)
  }, [])

  const edit = useCallback((cue) => latest.current.onSelect(cue.id, { seek: false, focus: true }), [])

  const visible = useMemo(() => {
    const first = Math.max(0, lastStartingBefore(cues, range[0]))
    return cues.slice(first, lastStartingBefore(cues, range[1]) + 1)
  }, [cues, range])

  return (
    <section className="timeline" aria-label="Timeline">
      <div className="timeline-tools">
        <Button icon={ZoomOut} label="Zoom out" disabled={scale <= fit * 1.01} onClick={() => zoomTo(scale / 1.6)} />
        <input
          type="range"
          aria-label="Zoom"
          min={0}
          max={100}
          value={Math.round((Math.log(scale / fit) / Math.log(MAX_SCALE / fit)) * 100) || 0}
          onChange={(e) => zoomTo(fit * (MAX_SCALE / fit) ** (e.target.value / 100))}
        />
        <Button icon={ZoomIn} label="Zoom in" disabled={scale >= MAX_SCALE} onClick={() => zoomTo(scale * 1.6)} />
        <Button icon={Magnet} label="Snap to the playhead and neighbours" aria-pressed={snap} onClick={() => setSnap(!snap)} />
        <span className="quiet">
          {error ??
            (reading !== null
              ? `Reading the sound${reading ? `, ${Math.round(reading * 100)}%` : ''}`
              : 'Drag a subtitle or its edges to time it. Double-click a gap to add one.')}
        </span>
      </div>
      <div className="track" ref={scroller} onScroll={onScroll} tabIndex={-1}>
        <canvas ref={canvas} aria-hidden style={{ width: size.width, height: size.height }} />
        <div
          className="track-content"
          data-testid="track"
          style={{ width: Math.max(size.width, duration * scale), height: size.height }}
          onPointerDown={scrub}
          onDoubleClick={(e) => e.target === e.currentTarget && onCreate(timeAt(e))}
        >
          {visible.map((cue) => {
            const shown = draft?.id === cue.id ? draft : cue
            return (
              <Block
                key={cue.id}
                cue={cue}
                left={shown.start * scale}
                width={(shown.end - shown.start) * scale}
                selected={cue.id === selectedId}
                dragging={draft?.id === cue.id}
                onDrag={dragCue}
                onEdit={edit}
              />
            )
          })}
          <div className="playhead" ref={playhead} />
        </div>
      </div>
    </section>
  )
}

const Block = memo(function Block({ cue, left, width, selected, dragging, onDrag, onEdit }) {
  return (
    <div
      className={`block${selected ? ' selected' : ''}${dragging ? ' dragging' : ''}`}
      style={{ transform: `translateX(${left}px)`, width: Math.max(2, width - 1) }}
      data-id={cue.id}
    >
      <div className="block-label" onPointerDown={(e) => onDrag(e, cue, 'move')} onDoubleClick={() => onEdit(cue)}>
        {width > 26 && <span>{renderMarkup(cue.text)}</span>}
      </div>
      <div className="edge start" onPointerDown={(e) => onDrag(e, cue, 'start')} />
      <div className="edge end" onPointerDown={(e) => onDrag(e, cue, 'end')} />
    </div>
  )
})
