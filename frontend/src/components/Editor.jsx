import {
  ArrowLeft, AudioLines, Download, FolderOpen, Languages, MoreHorizontal, Redo2, Undo2, X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import * as C from '../lib/cues.js'
import { ACCEPT_MEDIA, ACCEPT_SUBTITLES } from '../lib/formats.js'
import { historyReducer, initialHistory } from '../lib/history.js'
import { NoAudioError, readAudio } from '../lib/media.js'
import { buildLevels, normalisation } from '../lib/peaks.js'
import { Player } from '../lib/player.js'
import { claimProject, loadMedia, newestVersion, reopenFile, sameFile, saveMedia, saveProject } from '../lib/store.js'
import { decodeText, parseSubtitles } from '../lib/subtitles.js'
import { useJob } from '../lib/useJob.js'
import CueList from './CueList.jsx'
import { ExportDialog, ShiftDialog, ShortcutsDialog, TranscribeDialog, TranslateDialog } from './Dialogs.jsx'
import Timeline from './Timeline.jsx'
import { Button, Menu, MenuItem, useStored } from './ui.jsx'
import VideoPane from './VideoPane.jsx'

const typing = (e) => e.target.closest?.('input:not([type=range]):not([type=checkbox]), textarea, select, [contenteditable]')

export default function Editor({ project: opened, initialFile, status, onClose }) {
  const [project] = useState(() => newestVersion(opened))
  const [history, dispatch] = useReducer(historyReducer, project, (p) => initialHistory(p.cues, p.job?.id, p.seq))
  const cues = history.present.cues
  const [name, setName] = useState(project.name)
  const [target, setTarget] = useState(project.target)
  const [selectedId, setSelectedId] = useState(null)
  const [focusId, setFocusId] = useState(null) // subtitle whose text field should take the cursor, once
  const [dialog, setDialog] = useState(null)
  const [notice, setNotice] = useState(null)
  const [split, setSplit] = useStored('split', 44)
  const [timelineHeight, setTimelineHeight] = useStored('timeline', 230)

  const [player] = useState(() => new Player())
  const [file, setFile] = useState(initialFile)
  const [handle, setHandle] = useState(null)
  const [fileInfo, setFileInfo] = useState(project.file)
  const [duration, setDuration] = useState(project.duration)
  const [audio, setAudio] = useState({ peaks: null, sound: null, reading: null, error: null })

  const cuesRef = useRef(cues)
  cuesRef.current = cues
  const selectedRef = useRef(selectedId)
  selectedRef.current = selectedId

  const notify = useCallback((n) => setNotice(n), [])
  const job = useJob({ dispatch, onNotice: notify })

  // -- media ---------------------------------------------------------------------------------------
  useEffect(() => {
    let live = true
    loadMedia(project.id)
      .then(async (saved) => {
        if (!live || !saved) return
        if (saved.peaks) setAudio((a) => (a.peaks ? a : { ...a, peaks: saved.peaks }))
        if (saved.handle && !initialFile) {
          setHandle(saved.handle)
          const reopened = await reopenFile(saved.handle, false)
          if (live && reopened && sameFile(reopened, project.file)) setFile((f) => f ?? reopened)
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [project, initialFile])

  const [url, setUrl] = useState(null)
  useEffect(() => {
    if (!file) return
    const created = URL.createObjectURL(file)
    setUrl(created)
    return () => {
      setUrl(null)
      URL.revokeObjectURL(created)
    }
  }, [file])

  useEffect(() => {
    if (!file) return
    const controller = new AbortController()
    let soundUrl = null
    setAudio((a) => ({ ...a, reading: 0, error: null }))
    readAudio(file, {
      signal: controller.signal,
      onProgress: ({ peaks, done }) => setAudio((a) => ({ ...a, reading: done, peaks: peaks ?? a.peaks })),
    })
      .then((result) => {
        setAudio({ peaks: result.peaks, sound: result.sound, reading: null, error: null })
        setDuration((d) => Math.max(d, result.duration))
        if (result.sound && result.playSound) player.setSound((soundUrl = URL.createObjectURL(result.sound)))
        saveMedia(project.id, { peaks: result.peaks }).catch(() => {})
      })
      .catch((error) => {
        if (controller.signal.aborted) return
        const text = error instanceof NoAudioError ? error.message : 'The sound in this file could not be read.'
        setAudio({ peaks: null, sound: null, reading: null, error: text })
      })
    return () => {
      controller.abort()
      player.setSound(null)
      if (soundUrl) URL.revokeObjectURL(soundUrl)
    }
  }, [file, player, project.id])

  useEffect(() => {
    const update = () => player.mediaDuration && setDuration((d) => Math.max(d, player.mediaDuration))
    return player.subscribe((_, kind) => kind === 'state' && update())
  }, [player])

  const useFile = (next) => {
    setFile(next)
    setFileInfo({ name: next.name, size: next.size, type: next.type })
    if (!sameFile(next, fileInfo)) {
      setDuration(0)
      setAudio({ peaks: null, sound: null, reading: null, error: null })
    }
  }

  const findVideo = async () => {
    const reopened = await reopenFile(handle, true)
    if (reopened && sameFile(reopened, fileInfo)) return useFile(reopened)
    if (window.showOpenFilePicker) {
      try {
        const [picked] = await window.showOpenFilePicker()
        setHandle(picked)
        saveMedia(project.id, { handle: picked }).catch(() => {})
        return useFile(await picked.getFile())
      } catch (e) {
        if (e.name === 'AbortError') return
      }
    }
    mediaInput.current.click()
  }
  const mediaInput = useRef(null)
  const subtitleInput = useRef(null)

  // -- saving --------------------------------------------------------------------------------------
  const state = [cues, name, target, fileInfo, duration, job.job, history.seq]
  const latest = useRef(null)
  latest.current = {
    state,
    project: { ...project, name, target, file: fileInfo, duration, cues, job: job.job, seq: history.seq },
  }
  const savedState = useRef(state)
  // Only real changes are written, so a tab that was merely open never overwrites newer work.
  const save = useCallback(() => {
    if (latest.current.state.every((value, i) => value === savedState.current[i])) return
    savedState.current = latest.current.state
    saveProject(latest.current.project).catch(() => {
      savedState.current = []
      notify({ kind: 'error', text: 'This browser refused to save the project. Export your subtitles to keep them.' })
    })
  }, [notify])
  useEffect(() => {
    const timer = setTimeout(save, 400)
    return () => clearTimeout(timer)
  }, [cues, name, target, fileInfo, duration, job.job, history.seq, save])
  useEffect(() => {
    const flush = () => document.visibilityState === 'hidden' && save()
    document.addEventListener('visibilitychange', flush)
    addEventListener('pagehide', save)
    return () => {
      document.removeEventListener('visibilitychange', flush)
      removeEventListener('pagehide', save)
      save()
    }
  }, [save])
  useEffect(() => {
    let release = () => {}
    // The short wait lets a previous editor for the same project let go first.
    const timer = setTimeout(async () => {
      if (await claimProject(project.id, new Promise((r) => (release = r)))) return
      notify({ kind: 'error', text: 'This project is open in another tab too. Edit it in one of them, or the last change wins.' })
    }, 200)
    return () => {
      clearTimeout(timer)
      release()
    }
  }, [project.id, notify])

  const { resume } = job
  useEffect(() => {
    if (!project.job) return
    const controller = resume(project.job, project.seq ?? 0)
    return () => controller.abort()
  }, [project, resume])

  useEffect(() => {
    if (notice?.kind !== 'done') return
    const timer = setTimeout(() => setNotice(null), 4000)
    return () => clearTimeout(timer)
  }, [notice])

  // Undo can take the selected subtitle away. Fall back to the one under the playhead.
  useEffect(() => {
    if (selectedId && C.indexOf(cues, selectedId) < 0) setSelectedId(cues[C.cueAt(cues, player.time)]?.id ?? null)
  }, [cues, selectedId, player])
  const clearFocus = useCallback(() => setFocusId(null), [])

  // -- editing -------------------------------------------------------------------------------------
  const edit = useCallback((next, tag) => next && dispatch({ type: 'edit', cues: next, tag }), [])

  const select = useCallback(
    (id, { seek = true, focus = false } = {}) => {
      setSelectedId(id)
      dispatch({ type: 'settle' })
      const cue = cuesRef.current.find((c) => c.id === id)
      if (seek && cue) player.seek(cue.start + 0.001)
      if (focus) setFocusId(id)
    },
    [player],
  )

  const change = useCallback(
    (id, patch, tag) => {
      const cue = cuesRef.current.find((c) => c.id === id)
      if (cue && Object.keys(patch).some((k) => cue[k] !== patch[k])) edit(C.updateCue(cuesRef.current, id, patch), tag)
    },
    [edit],
  )

  const addAt = useCallback(
    (time) => {
      const added = C.insertCue(cuesRef.current, time, 2, duration || undefined)
      if (!added) return notify({ kind: 'info', text: 'There is already a subtitle here. Move the playhead to a gap, or split this one.' })
      edit(added.cues)
      setSelectedId(added.id)
      setFocusId(added.id)
    },
    [duration, edit, notify],
  )

  const actions = useMemo(() => {
    const current = () => cuesRef.current.find((c) => c.id === selectedRef.current)
    const step = (by) => {
      const list = cuesRef.current
      if (!list.length) return
      const at = C.indexOf(list, selectedRef.current)
      const from = at >= 0 ? at : C.lastStartingBefore(list, player.time) + (by > 0 ? 0 : 1)
      const next = list[Math.min(list.length - 1, Math.max(0, from + by))]
      select(next.id)
      return next
    }
    return {
      next: (focus) => {
        const cue = step(1)
        if (focus && cue) setFocusId(cue.id)
      },
      previous: () => step(-1),
      add: () => addAt(player.time),
      remove: (id = selectedRef.current) => {
        const at = C.indexOf(cuesRef.current, id)
        if (at < 0) return
        const next = C.removeCues(cuesRef.current, [id])
        edit(next)
        setSelectedId(next[Math.min(at, next.length - 1)]?.id ?? null)
      },
      split: (id = selectedRef.current ?? cuesRef.current[C.cueAt(cuesRef.current, player.time)]?.id) => {
        const cue = cuesRef.current.find((c) => c.id === id)
        if (!cue) return
        // Split at the playhead when it is inside the subtitle, otherwise in the middle.
        const inside = player.time - cue.start >= C.MIN_DURATION && cue.end - player.time >= C.MIN_DURATION
        const done = C.splitCue(cuesRef.current, id, inside ? player.time : (cue.start + cue.end) / 2)
        if (!done) return notify({ kind: 'info', text: 'This subtitle is too short to split.' })
        edit(done.cues)
        setSelectedId(done.id)
        if (inside) player.seek(player.time + 0.002) // onto the second half, which is the selected one
      },
      merge: (id = selectedRef.current) => edit(C.mergeWithNext(cuesRef.current, id)),
      wrap: (id = selectedRef.current) => {
        const cue = cuesRef.current.find((c) => c.id === id)
        if (cue) change(id, { text: C.wrap(cue.text) })
      },
      setStart: () => {
        const cue = current()
        if (cue && player.time < cue.end - C.MIN_DURATION) change(cue.id, { start: player.time })
      },
      setEnd: () => {
        const cue = current()
        if (cue && player.time > cue.start + C.MIN_DURATION) change(cue.id, { end: player.time })
      },
      nudge: (by) => {
        const cue = current()
        if (cue) change(cue.id, { start: cue.start + by, end: cue.end + by }, `nudge:${cue.id}`)
      },
      playCue: (id = selectedRef.current) => {
        const cue = cuesRef.current.find((c) => c.id === id)
        if (cue) player.playRange(cue.start, cue.end)
      },
      toggle: () => player.toggle(),
      seekBy: (by) => player.seek(player.time + by),
      undo: () => dispatch({ type: 'undo' }),
      redo: () => dispatch({ type: 'redo' }),
      editText: () => setFocusId(selectedRef.current),
    }
  }, [addAt, change, edit, notify, player, select])

  useEffect(() => {
    const onKey = (e) => {
      if (document.querySelector('dialog[open], [role=menu]')) return
      const mod = e.metaKey || e.ctrlKey
      const key = e.key.toLowerCase()
      const run = (action) => {
        e.preventDefault()
        action()
      }
      if (mod && key === 'z') return run(e.shiftKey ? actions.redo : actions.undo)
      if (mod && key === 'y') return run(actions.redo)
      if (mod && key === 's') return run(() => setDialog('export'))
      if (mod && key === 'enter') return run(() => actions.next(true))
      if (mod && key === '.') return run(actions.toggle)
      if (typing(e)) {
        if (key === 'escape') e.target.blur()
        return
      }
      if (e.altKey && key === 'arrowleft') return run(() => actions.nudge(-0.1))
      if (e.altKey && key === 'arrowright') return run(() => actions.nudge(0.1))
      if (mod || e.altKey) return
      const onControl = e.target.closest?.('button, input, a')
      const keys = {
        arrowleft: () => actions.seekBy(e.shiftKey ? -0.1 : -1),
        arrowright: () => actions.seekBy(e.shiftKey ? 0.1 : 1),
        arrowup: actions.previous,
        arrowdown: () => actions.next(),
        n: actions.add,
        i: actions.setStart,
        o: actions.setEnd,
        s: () => actions.split(),
        m: () => actions.merge(),
        p: () => actions.playCue(),
        delete: () => actions.remove(),
        backspace: () => actions.remove(),
        '?': () => setDialog('shortcuts'),
        // On a focused button these keys press it, which is what people expect.
        ...(onControl ? {} : { ' ': actions.toggle, enter: actions.editText }),
      }
      if (e.target.matches?.('input[type=range]') && key.startsWith('arrow')) return
      if (keys[key]) run(keys[key])
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [actions])

  const importSubtitles = async (chosen) => {
    const parsed = parseSubtitles(decodeText(await chosen.arrayBuffer()))
    if (!parsed.length) return notify({ kind: 'error', text: `${chosen.name} does not contain any subtitles this app can read.` })
    edit(C.withIds(parsed))
    setSelectedId(null)
    setTarget(null)
    notify({ kind: 'done', text: `Imported ${parsed.length} subtitles` })
  }

  const levels = useMemo(() => (audio.peaks ? buildLevels(audio.peaks) : null), [audio.peaks])
  const gain = useMemo(() => (audio.peaks ? normalisation(audio.peaks) : 1), [audio.peaks])
  const length = Math.max(duration, cues.length ? cues.at(-1).end + 2 : 0, 10)
  const translated = useMemo(() => cues.some((c) => c.source), [cues])
  const busy = Boolean(job.progress)
  const canTranscribe = status?.stt.enabled && file && !audio.error && audio.reading === null
  const whyNot = !status
    ? 'Checking what the server can do'
    : !status.stt.enabled
      ? status.stt.reason
      : !file
        ? 'Open the video first'
        : (audio.error ?? 'The sound is still being read')

  return (
    <div className="editor" style={{ '--split': `${split}%`, '--timeline': `${timelineHeight}px` }}>
      <header className="topbar">
        <Button icon={ArrowLeft} label="All projects" onClick={onClose} />
        <input className="project-name" aria-label="Project name" value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} />
        <div className="group">
          <Button icon={Undo2} label="Undo" disabled={!history.past.length} onClick={actions.undo} />
          <Button icon={Redo2} label="Redo" disabled={!history.future.length} onClick={actions.redo} />
        </div>
        <span className="spacer" />
        <Button icon={AudioLines} disabled={!canTranscribe || busy} title={canTranscribe ? undefined : whyNot} onClick={() => setDialog('transcribe')}>
          Transcribe
        </Button>
        <Button
          icon={Languages}
          disabled={!status?.translation.enabled || !cues.length || busy}
          title={status && !status.translation.enabled ? 'Translation is not set up on this server' : undefined}
          onClick={() => setDialog('translate')}
        >
          Translate
        </Button>
        <Menu icon={MoreHorizontal} label="More">
          <MenuItem onClick={() => subtitleInput.current.click()}>Import subtitles…</MenuItem>
          <MenuItem onClick={() => mediaInput.current.click()}>{fileInfo ? 'Change the video…' : 'Add a video…'}</MenuItem>
          <MenuItem disabled={!cues.length} onClick={() => setDialog('shift')}>
            Shift all times…
          </MenuItem>
          <MenuItem hint="?" onClick={() => setDialog('shortcuts')}>
            Keyboard shortcuts
          </MenuItem>
        </Menu>
        <Button kind="primary" icon={Download} disabled={!cues.some((c) => c.text.trim())} onClick={() => setDialog('export')}>
          Export
        </Button>
      </header>

      <CueList
        cues={cues}
        selectedId={selectedId}
        focusId={focusId}
        onFocused={clearFocus}
        player={player}
        actions={actions}
        onSelect={select}
        onChange={change}
        onReplaceAll={edit}
        translated={translated}
        busy={busy}
        progress={job.progress}
        onCancelJob={job.cancel}
        empty={
          <div className="empty">
            <h2>No subtitles yet</h2>
            <div className="empty-actions">
              <Button kind="primary" icon={AudioLines} disabled={!canTranscribe || busy} onClick={() => setDialog('transcribe')}>
                Transcribe the video
              </Button>
              <Button icon={FolderOpen} onClick={() => subtitleInput.current.click()}>
                Import an SRT or VTT file
              </Button>
            </div>
            {!canTranscribe && <p className="quiet">{whyNot}</p>}
            <p className="quiet">
              To write them yourself, press <kbd>N</kbd> or double-click the timeline where the first line should appear.
            </p>
          </div>
        }
      />
      <Splitter axis="x" value={split} min={28} max={68} onChange={setSplit} label="Width of the subtitle list" />
      <VideoPane
        player={player}
        url={url}
        cues={cues}
        fileInfo={fileInfo}
        hasPicture={!file?.type.startsWith('audio/')}
        onFind={findVideo}
        actions={actions}
        selected={cues.find((c) => c.id === selectedId)}
        onEditCaption={(id) => select(id, { seek: false, focus: true })}
      />
      <Splitter axis="y" value={timelineHeight} min={130} max={420} onChange={setTimelineHeight} label="Height of the timeline" />
      <Timeline
        player={player}
        cues={cues}
        selectedId={selectedId}
        levels={levels}
        gain={gain}
        duration={length}
        reading={audio.reading}
        error={audio.error}
        onSelect={select}
        onChange={change}
        onCreate={addAt}
      />

      {notice && (
        <div className={`notice ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          <span>{notice.text}</span>
          <Button icon={X} label="Dismiss" onClick={() => setNotice(null)} />
        </div>
      )}

      <input ref={mediaInput} type="file" hidden aria-label="Video file" accept={ACCEPT_MEDIA} onChange={(e) => { if (e.target.files[0]) useFile(e.target.files[0]); e.target.value = '' }} />
      <input ref={subtitleInput} type="file" hidden aria-label="Subtitle file" accept={ACCEPT_SUBTITLES} onChange={(e) => { if (e.target.files[0]) importSubtitles(e.target.files[0]); e.target.value = '' }} />

      {dialog === 'transcribe' && (
        <TranscribeDialog
          stt={status.stt}
          count={cues.length}
          onClose={() => setDialog(null)}
          onStart={(options) => {
            setDialog(null)
            setSelectedId(null)
            setNotice(null)
            setTarget(null)
            job.transcribe({ file, sound: audio.sound, ...options })
          }}
        />
      )}
      {dialog === 'translate' && (
        <TranslateDialog
          current={target}
          translated={translated}
          onClose={() => setDialog(null)}
          onStart={(language) => {
            setDialog(null)
            setNotice(null)
            setTarget(language)
            job.translate({ cues, target: language })
          }}
        />
      )}
      {dialog === 'export' && <ExportDialog cues={cues} name={name} target={target} translated={translated} onClose={() => setDialog(null)} />}
      {dialog === 'shift' && (
        <ShiftDialog
          onClose={() => setDialog(null)}
          onShift={(offset) => {
            edit(C.shiftAll(cues, offset))
            setDialog(null)
          }}
        />
      )}
      {dialog === 'shortcuts' && <ShortcutsDialog onClose={() => setDialog(null)} />}
    </div>
  )
}

function Splitter({ axis, value, min, max, onChange, label }) {
  const clamp = (v) => Math.min(max, Math.max(min, v))
  const onPointerDown = (e) => {
    e.preventDefault()
    const element = e.currentTarget
    element.setPointerCapture(e.pointerId)
    const move = (m) => onChange(clamp(axis === 'x' ? (m.clientX / innerWidth) * 100 : innerHeight - m.clientY))
    element.addEventListener('pointermove', move)
    element.addEventListener('pointerup', () => element.removeEventListener('pointermove', move), { once: true })
  }
  const onKeyDown = (e) => {
    const step = { ArrowLeft: -2, ArrowRight: 2, ArrowUp: 12, ArrowDown: -12 }[e.key]
    if (!step || (axis === 'x') !== (Math.abs(step) === 2)) return
    e.preventDefault()
    e.stopPropagation()
    onChange(clamp(value + step))
  }
  return (
    <div
      className={`splitter ${axis}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  )
}
