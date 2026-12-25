import { useCallback, useEffect, useRef, useState } from 'react'
import { cancelJob, createTranscription, createTranslation, followJob } from './api.js'
import { extractSpeech } from './media.js'

/**
 * Runs one transcription or translation at a time and feeds its results into the document.
 * The job lives on the server, so a reload or a lost connection picks it up again.
 */
export function useJob({ dispatch, onNotice }) {
  const [progress, setProgress] = useState(null) // {kind, text, done, detail}
  const [job, setJob] = useState(null) // {id, kind, offset, target, ids}: saved with the project
  const control = useRef(null)
  const running = useRef(null)

  const follow = useCallback(
    async (current, after, signal) => {
      setJob(current)
      running.current = current
      const { id, kind, offset = 0, ids } = current
      let received = after > 0
      try {
        const last = await followJob(
          id,
          after,
          (event, seq) => {
            switch (event.type) {
              case 'queued':
                setProgress({ kind, text: `Waiting in line (number ${event.position})`, done: null })
                break
              case 'stage':
                setProgress((p) => ({
                  ...p,
                  kind,
                  text: {
                    decoding: 'Preparing the audio',
                    listening: 'Looking for speech',
                    downloading: `The server is downloading ${event.model} (${event.gb} GB). This happens once`,
                    loading: `Loading ${event.model}`,
                    transcribing: 'Transcribing',
                    translating: `Translating to ${current.target}`,
                  }[event.stage],
                  done: event.stage === 'transcribing' || event.stage === 'translating' ? (p?.done ?? 0) : null,
                }))
                break
              case 'language':
                setProgress((p) => ({ ...p, detail: `${event.name}, ${event.model}` }))
                break
              case 'progress':
                setProgress((p) => ({ ...p, kind, done: event.total ? event.done / event.total : null }))
                break
              case 'cues':
                received = true
                dispatch({
                  type: 'job-cues',
                  job: id,
                  seq,
                  cues: event.cues.map((c) => ({ ...c, start: c.start + offset, end: c.end + offset })),
                })
                break
              case 'lines':
                received = true
                dispatch({ type: 'job-lines', job: id, seq, lines: event.lines.map((l) => ({ id: ids[l.index], text: l.text })) })
                break
              default:
            }
          },
          signal,
        )
        if (last.type === 'error') onNotice({ kind: 'error', text: last.message })
        else if (last.type === 'done') {
          if (last.failed?.length) {
            onNotice({ kind: 'error', text: `${last.failed.length} subtitles could not be translated and were left as they are.` })
          } else onNotice({ kind: 'done', text: kind === 'transcription' ? 'Transcript finished' : `Translated to ${current.target}` })
        }
      } catch (error) {
        if (error.name === 'AbortError' && !control.current?.cancelled) return // page closing: resume later
        if (error.name !== 'AbortError') onNotice({ kind: 'error', text: error.message })
      }
      dispatch({ type: 'job-end', job: id, discardIfEmpty: !received && kind === 'transcription' })
      running.current = null
      setJob(null)
      setProgress(null)
    },
    [dispatch, onNotice],
  )

  const begin = useCallback(
    async (prepare) => {
      const controller = new AbortController()
      control.current = { controller, cancelled: false }
      try {
        const current = await prepare(controller.signal)
        await follow(current, 0, controller.signal)
      } catch (error) {
        setProgress(null)
        if (error.name !== 'AbortError') onNotice({ kind: 'error', text: error.message })
      }
    },
    [follow, onNotice],
  )

  const transcribe = ({ file, sound, language, model }) =>
    begin(async (signal) => {
      const kind = 'transcription'
      setProgress({ kind, text: 'Taking the sound out of the video', done: 0 })
      const speech = await extractSpeech(file, sound, {
        signal,
        onProgress: (done) => setProgress({ kind, text: 'Taking the sound out of the video', done }),
      })
      const size = `${Math.max(0.1, speech.blob.size / 1e6).toFixed(1)} MB`
      setProgress({ kind, text: `Sending the sound (${size})`, done: 0 })
      const { id } = await createTranscription(
        { blob: speech.blob, name: speech.name, language, model },
        { signal, onProgress: (done) => setProgress({ kind, text: `Sending the sound (${size})`, done }) },
      )
      dispatch({ type: 'job-start', job: id, clear: true })
      return { id, kind, offset: speech.offset }
    })

  const translate = ({ cues, target }) =>
    begin(async (signal) => {
      setProgress({ kind: 'translation', text: `Translating to ${target}`, done: 0 })
      const { id } = await createTranslation(cues.map((c) => c.source ?? c.text), target, signal)
      dispatch({ type: 'job-start', job: id })
      return { id, kind: 'translation', target, ids: cues.map((c) => c.id) }
    })

  const resume = useCallback(
    (saved, after) => {
      const controller = new AbortController()
      control.current = { controller, cancelled: false }
      setProgress({ kind: saved.kind, text: 'Reconnecting', done: null })
      follow(saved, after, controller.signal)
      return controller
    },
    [follow],
  )

  const cancel = () => {
    if (!control.current) return
    control.current.cancelled = true
    if (running.current) cancelJob(running.current.id)
    control.current.controller.abort()
  }

  useEffect(() => () => control.current?.controller.abort(), [])

  return { job, progress, transcribe, translate, resume, cancel }
}
