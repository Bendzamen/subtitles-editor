import { useMemo, useState } from 'react'
import { TARGET_LANGUAGES } from '../lib/formats.js'
import { download, toPlainText, toSrt, toVtt } from '../lib/subtitles.js'
import { Button, Dialog, Field, useStored } from './ui.jsx'

export function TranscribeDialog({ stt, count, onClose, onStart }) {
  const [saved, setLanguage] = useStored('language', 'auto')
  const [model, setModel] = useState('auto')
  const chosen = stt.models.find((m) => m.id === model)
  const usable = (code) => (code === 'auto' ? stt.can_detect_language : stt.languages.some((l) => l.code === code) && (!chosen || chosen.languages.includes(code)))
  const languages = stt.languages.filter((l) => usable(l.code))
  const language = usable(saved) ? saved : usable('auto') ? 'auto' : languages[0].code
  const best = useMemo(() => stt.models.find((m) => m.languages.includes(language)), [stt, language])
  return (
    <Dialog
      title="Transcribe"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" data-primary onClick={() => onStart({ language, model })}>
            Transcribe
          </Button>
        </>
      }
    >
      <Field label="Spoken language" hint={language === 'auto' ? 'Choosing the language is more reliable than detecting it.' : null}>
        <select autoFocus value={language} onChange={(e) => setLanguage(e.target.value)}>
          {usable('auto') && <option value="auto">Detect automatically</option>}
          {languages.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Model" hint={chosen?.blurb ?? (language === 'auto' ? 'Picked once the language is known.' : best && `Will use ${best.label}.`)}>
        <select value={model} onChange={(e) => setModel(e.target.value)}>
          <option value="auto">Best for the language</option>
          {stt.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </Field>
      <p className="quiet">
        Only the sound is sent, and the server deletes it when the transcript is done. You can keep editing while subtitles
        arrive.
      </p>
      {count > 0 && <p className="warning">This replaces the {count} subtitles you have now. Undo brings them back.</p>}
    </Dialog>
  )
}

export function TranslateDialog({ current, translated, onClose, onStart }) {
  const [target, setTarget] = useStored('target', 'English')
  return (
    <Dialog
      title="Translate"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" data-primary onClick={() => onStart(target)}>
            Translate
          </Button>
        </>
      }
    >
      <Field label="Translate to">
        <select autoFocus value={target} onChange={(e) => setTarget(e.target.value)}>
          {TARGET_LANGUAGES.map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
      </Field>
      <p className="quiet">
        The original stays visible under each translated line, and you can export either one or both.
        {translated && current && ` The current ${current} version is replaced, starting again from the original.`}
      </p>
    </Dialog>
  )
}

const FORMATS = {
  srt: ['SRT', 'Works almost everywhere', toSrt],
  vtt: ['WebVTT', 'For web players', toVtt],
  txt: ['Plain text', 'Only the words, no times', toPlainText],
}

export function ExportDialog({ cues, name, target, translated, onClose }) {
  const [format, setFormat] = useStored('format', 'srt')
  const [which, setWhich] = useState('text')
  const empty = cues.filter((c) => !c.text.trim()).length
  const suffix = which === 'text' && translated && target ? `.${target.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-$/, '')}` : ''
  const filename = `${name.trim().replace(/[\\/:*?"<>|]/g, '_') || 'subtitles'}${suffix}.${format}`
  return (
    <Dialog
      title="Export"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            kind="primary"
            data-primary
            onClick={() => {
              download(FORMATS[format][2](cues, which), filename)
              onClose()
            }}
          >
            Save file
          </Button>
        </>
      }
    >
      <fieldset className="choices">
        <legend>Format</legend>
        {Object.entries(FORMATS).map(([id, [label, hint]]) => (
          <label key={id}>
            <input type="radio" name="format" checked={format === id} onChange={() => setFormat(id)} />
            <span>
              <strong>{label}</strong>
              <small>{hint}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {translated && (
        <Field label="Text">
          <select value={which} onChange={(e) => setWhich(e.target.value)}>
            <option value="text">Translation{target ? ` (${target})` : ''}</option>
            <option value="source">Original</option>
            <option value="both">Both, translation first</option>
          </select>
        </Field>
      )}
      <p className="quiet filename">{filename}</p>
      {empty > 0 && <p className="warning">{empty === 1 ? '1 empty subtitle is' : `${empty} empty subtitles are`} left out.</p>}
    </Dialog>
  )
}

export function ShiftDialog({ onClose, onShift }) {
  const [text, setText] = useState('')
  const value = /^[+-]?\d+([.,]\d+)?$/.test(text.trim()) ? Number(text.trim().replace(',', '.')) : null
  return (
    <Dialog
      title="Shift all times"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" data-primary disabled={!value} onClick={() => onShift(value)}>
            {value < 0 ? 'Show earlier' : 'Show later'}
          </Button>
        </>
      }
    >
      <Field label="Seconds" hint="Use a minus to show every subtitle earlier, for example -1.5">
        <input autoFocus inputMode="text" value={text} placeholder="0.0" onChange={(e) => setText(e.target.value)} />
      </Field>
    </Dialog>
  )
}

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const MOD = mac ? '⌘' : 'Ctrl'
const SHORTCUTS = [
  ['Play or pause', 'Space'],
  ['Play or pause while typing', `${MOD} .`],
  ['Back or forward 1 second', '← →'],
  ['Back or forward 0.1 second', 'Shift ← →'],
  ['Previous or next subtitle', '↑ ↓'],
  ['Edit the text', 'Enter'],
  ['Next subtitle while typing', `${MOD} Enter`],
  ['Stop typing', 'Esc'],
  ['Add a subtitle at the playhead', 'N'],
  ['Set the start to the playhead', 'I'],
  ['Set the end to the playhead', 'O'],
  ['Play the selected subtitle', 'P'],
  ['Split at the playhead', 'S'],
  ['Merge with the next', 'M'],
  ['Move by 0.1 second', `${mac ? '⌥' : 'Alt'} ← →`],
  ['Delete', 'Del'],
  ['Undo', `${MOD} Z`],
  ['Redo', `${mac ? '⇧ ⌘' : 'Ctrl Shift'} Z`],
  ['Export', `${MOD} S`],
  ['Zoom the timeline', `${MOD} scroll`],
]

export function ShortcutsDialog({ onClose }) {
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose}>
      <dl className="shortcuts">
        {SHORTCUTS.map(([what, keys]) => (
          <div key={what}>
            <dt>{what}</dt>
            <dd>
              <kbd>{keys}</kbd>
            </dd>
          </div>
        ))}
      </dl>
    </Dialog>
  )
}
