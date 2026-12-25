import { AlertTriangle, Combine, Play, Scissors, Search, Trash2, WrapText, X } from 'lucide-react'
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { charsPerSecond, cueAt, LIMITS, problems } from '../lib/cues.js'
import { renderMarkup } from '../lib/markup.jsx'
import { parseTime, toClock } from '../lib/time.js'
import { Button } from './ui.jsx'

export default function CueList({
  cues, selectedId, focusId, onFocused, player, actions, onSelect, onChange, onReplaceAll, translated, busy, progress, onCancelJob, empty,
}) {
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [searching, setSearching] = useState(false)
  const [onlyProblems, setOnlyProblems] = useState(false)
  const [activeId, setActiveId] = useState(null)
  const list = useRef(null)
  const needle = useDeferredValue(query.trim().toLowerCase())

  const rows = useMemo(() => cues.map((cue, i) => ({ cue, number: i + 1, issues: problems(cue, cues[i + 1]).join('\n') })), [cues])
  const count = useMemo(() => rows.filter((r) => r.issues).length, [rows])
  const shown = rows.filter(
    (r) =>
      (!onlyProblems || r.issues || r.cue.id === selectedId) &&
      (!needle || r.cue.text.toLowerCase().includes(needle) || r.cue.source?.toLowerCase().includes(needle)),
  )

  // Follow playback. State changes only when another subtitle comes up, not on every frame.
  useEffect(() => {
    const update = () => setActiveId(cues[cueAt(cues, player.time)]?.id ?? null)
    update()
    return player.subscribe(update)
  }, [cues, player])

  const reveal = (id) => {
    const row = id && list.current?.querySelector(`[data-id="${id}"]`)
    row?.scrollIntoView?.({ block: 'nearest' })
  }
  useEffect(() => reveal(selectedId), [selectedId])
  useEffect(() => {
    if (player.playing && !list.current?.contains(document.activeElement)) reveal(activeId)
  }, [activeId, player])

  const replaceAll = () => {
    const pattern = new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
    onReplaceAll(cues.map((c) => (pattern.test(c.text) ? { ...c, text: c.text.replace(pattern, () => replacement) } : c)))
  }

  return (
    <section className="cues" aria-label="Subtitles">
      {progress && (
        <div className="job" role="status">
          <div>
            <strong>{progress.text}</strong>
            {progress.detail && <span>{progress.detail}</span>}
          </div>
          <span className="percent">{progress.done === null || progress.done === undefined ? '' : `${Math.round(progress.done * 100)}%`}</span>
          <Button onClick={onCancelJob}>Cancel</Button>
          <progress value={progress.done ?? undefined} max={1} aria-label={progress.text} />
        </div>
      )}
      {cues.length > 0 && (
        <div className="cues-head">
          <span>
            {cues.length} {cues.length === 1 ? 'subtitle' : 'subtitles'}
          </span>
          <button type="button" className="chip" aria-pressed={onlyProblems} disabled={!count && !onlyProblems} onClick={() => setOnlyProblems(!onlyProblems)}>
            <AlertTriangle size={14} aria-hidden />
            {count ? `${count} to check` : 'Nothing to check'}
          </button>
          <span className="spacer" />
          <Button
            icon={searching ? X : Search}
            label={searching ? 'Close search' : 'Find and replace'}
            onClick={() => {
              setSearching(!searching)
              setQuery('')
            }}
          />
        </div>
      )}
      {searching && cues.length > 0 && (
        <div className="find">
          <input autoFocus type="search" placeholder="Find" aria-label="Find" value={query} onChange={(e) => setQuery(e.target.value)} />
          <input placeholder="Replace with" aria-label="Replace with" value={replacement} onChange={(e) => setReplacement(e.target.value)} />
          <Button disabled={!needle || !shown.length} onClick={replaceAll}>
            Replace all
          </Button>
        </div>
      )}
      {cues.length === 0 ? (
        !busy && empty
      ) : (
        <ol ref={list}>
          {shown.map(({ cue, number, issues }) => (
            <Row
              key={cue.id}
              cue={cue}
              number={number}
              issues={issues}
              selected={cue.id === selectedId}
              active={cue.id === activeId}
              takeFocus={cue.id === selectedId && cue.id === focusId}
              onFocused={onFocused}
              showSource={translated}
              actions={actions}
              onSelect={onSelect}
              onChange={onChange}
            />
          ))}
          {!shown.length && <li className="quiet none">Nothing matches.</li>}
        </ol>
      )}
    </section>
  )
}

const Row = memo(function Row({ cue, number, issues, selected, active, takeFocus, onFocused, showSource, actions, onSelect, onChange }) {
  const text = useRef(null)
  useEffect(() => {
    if (!takeFocus) return
    text.current.focus()
    text.current.setSelectionRange(text.current.value.length, text.current.value.length)
    onFocused()
  }, [takeFocus, onFocused])
  const cps = Math.round(charsPerSecond(cue))
  const className = `cue${selected ? ' selected' : ''}${active ? ' active' : ''}`

  if (!selected) {
    return (
      <li className={className} data-id={cue.id}>
        <button type="button" className="cue-row" onClick={() => onSelect(cue.id)} onDoubleClick={() => onSelect(cue.id, { focus: true })}>
          <span className="number">{number}</span>
          <span className="time">{toClock(cue.start)}</span>
          <span className="text">
            {cue.text ? <span>{renderMarkup(cue.text)}</span> : <em>Empty</em>}
            {showSource && cue.source && <span className="source">{cue.source}</span>}
          </span>
          {issues && <AlertTriangle size={15} role="img" aria-label={issues} />}
        </button>
      </li>
    )
  }
  return (
    <li className={className} data-id={cue.id} aria-current="true">
      <div className="cue-edit">
        <div className="cue-times">
          <span className="number">{number}</span>
          <TimeField label="Start" value={cue.start} onChange={(start) => onChange(cue.id, { start })} />
          <span aria-hidden>–</span>
          <TimeField label="End" value={cue.end} onChange={(end) => onChange(cue.id, { end })} />
          <span className={`cps${cps > LIMITS.cps ? ' high' : ''}`} title="Reading speed. Aim for 20 characters a second or fewer.">
            {cps} char/s
          </span>
        </div>
        <textarea
          ref={text}
          aria-label={`Text of subtitle ${number}`}
          rows={Math.max(2, cue.text.split('\n').length)}
          value={cue.text}
          placeholder="Type the subtitle"
          onChange={(e) => onChange(cue.id, { text: e.target.value }, `text:${cue.id}`)}
        />
        {showSource && cue.source && <p className="source">{cue.source}</p>}
        {issues && (
          <ul className="issues">
            {issues.split('\n').map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        )}
        <div className="cue-tools">
          <Button icon={Play} label="Play this subtitle (P)" onClick={() => actions.playCue(cue.id)} />
          <Button icon={Scissors} label="Split at the playhead (S)" onClick={() => actions.split(cue.id)} />
          <Button icon={Combine} label="Merge with the next (M)" onClick={() => actions.merge(cue.id)} />
          <Button icon={WrapText} label="Balance the lines" onClick={() => actions.wrap(cue.id)} />
          <span className="spacer" />
          <Button icon={Trash2} label="Delete (Del)" onClick={() => actions.remove(cue.id)} />
        </div>
      </div>
    </li>
  )
})

/** Time you can type in several ways ("1:02.5", "62,5"). Up and Down change it by a tenth of a second. */
function TimeField({ label, value, onChange }) {
  const [draft, setDraft] = useState(null)
  const commit = () => {
    const time = draft === null ? null : parseTime(draft)
    if (time !== null) onChange(time)
    setDraft(null)
  }
  return (
    <input
      className="time-field"
      aria-label={label}
      inputMode="decimal"
      value={draft ?? toClock(value, 2)}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') setDraft(null)
        const step = { ArrowUp: 0.1, ArrowDown: -0.1 }[e.key]
        if (step) {
          e.preventDefault()
          setDraft(null)
          onChange(Math.max(0, value + step))
        }
      }}
    />
  )
}
