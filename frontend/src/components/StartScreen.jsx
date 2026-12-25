import { FileText, Film, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ACCEPT_ANY, formatSize, sortFiles } from '../lib/formats.js'
import { deleteProject, listProjects } from '../lib/store.js'
import { toClock } from '../lib/time.js'
import { Button, Dialog } from './ui.jsx'

const ago = (time) => {
  const minutes = Math.round((Date.now() - time) / 60000)
  if (minutes < 1) return 'just now'
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (minutes < 60) return format.format(-minutes, 'minute')
  if (minutes < 60 * 24) return format.format(-Math.round(minutes / 60), 'hour')
  return format.format(-Math.round(minutes / 60 / 24), 'day')
}

export default function StartScreen({ status, error, onError, onCreate, onOpen }) {
  const [projects, setProjects] = useState([])
  const [over, setOver] = useState(false)
  const [deleting, setDeleting] = useState(null)
  const input = useRef(null)
  const refresh = () => listProjects().then(setProjects, () => setProjects([]))
  useEffect(() => {
    refresh()
  }, [])

  const accept = (files, handle) => {
    const { media, subtitles, rejected } = sortFiles(files)
    if (media || subtitles) onCreate({ media, subtitles, handle })
    else if (rejected.length) onError(`${rejected[0].name} is not a video, audio or subtitle file.`)
  }

  const choose = async () => {
    // Where supported, this picker returns a handle that lets the video reopen after a reload.
    if (window.showOpenFilePicker) {
      try {
        const handles = await window.showOpenFilePicker({ multiple: true })
        const files = await Promise.all(handles.map((h) => h.getFile()))
        const { media } = sortFiles(files)
        return accept(files, handles[files.indexOf(media)])
      } catch (e) {
        if (e.name === 'AbortError') return
      }
    }
    input.current.click()
  }

  const drop = async (e) => {
    e.preventDefault()
    setOver(false)
    const files = [...e.dataTransfer.files]
    const items = [...e.dataTransfer.items].filter((i) => i.kind === 'file')
    // Handles must be requested before the first await, while the drop is still being handled.
    const handles = await Promise.all(items.map((i) => i.getAsFileSystemHandle?.().catch(() => null)))
    accept(files, handles[files.indexOf(sortFiles(files).media)])
  }

  return (
    <main
      className={`start${over ? ' over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setOver(false)}
      onDrop={drop}
    >
      <section className="open">
        <div className="monitor" aria-hidden>
          <p>
            <span>Drop a video here</span>
            <br />
            <span>to start its subtitles.</span>
          </p>
        </div>
        <div className="open-text">
          <h1>Subtitle Studio</h1>
          <p>
            Write, fix, transcribe and translate subtitles. The video stays on your computer; only its sound is sent to
            the server, and only when you ask for a transcript.
          </p>
          <div className="row">
            <Button kind="primary" icon={Film} onClick={choose}>
              Open a video or subtitles
            </Button>
          </div>
          <p className="quiet">Video, audio, SRT or VTT. You can pick a video and its subtitles together.</p>
          {error && (
            <p role="alert" className="alert">
              {error}
            </p>
          )}
          {status?.offline && (
            <p role="status" className="alert">
              The server is not responding. You can still edit subtitles; transcribing and translating need it.
            </p>
          )}
          <input
            ref={input}
            type="file"
            aria-label="Video or subtitle files"
            multiple
            hidden
            accept={ACCEPT_ANY}
            onChange={(e) => {
              accept([...e.target.files])
              e.target.value = ''
            }}
          />
        </div>
      </section>

      {projects.length > 0 && (
        <section className="recent">
          <h2>Recent projects</h2>
          <ul>
            {projects.map((p) => (
              <li key={p.id}>
                <button type="button" className="project" onClick={() => onOpen(p.id)}>
                  {p.file ? <Film size={18} aria-hidden /> : <FileText size={18} aria-hidden />}
                  <strong>{p.name}</strong>
                  <span>
                    {p.count} {p.count === 1 ? 'subtitle' : 'subtitles'}
                  </span>
                  <span>{p.duration ? toClock(p.duration, 0) : p.file ? formatSize(p.file.size) : 'No video'}</span>
                  <span>{ago(p.updated)}</span>
                </button>
                <Button
                  icon={Trash2}
                  label={`Delete ${p.name}`}
                  onClick={() => setDeleting(p)}
                />
              </li>
            ))}
          </ul>
          <p className="quiet">Projects are saved in this browser.</p>
        </section>
      )}
      <footer>
        <a href="https://github.com/Bendzamen/subtitles-editor" target="_blank" rel="noopener noreferrer">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
          </svg>
          View on GitHub
        </a>
      </footer>
      {deleting && (
        <Dialog
          title={`Delete “${deleting.name}”?`}
          onClose={() => setDeleting(null)}
          actions={
            <>
              <Button onClick={() => setDeleting(null)}>Cancel</Button>
              <Button
                kind="primary"
                data-primary
                onClick={async () => {
                  await deleteProject(deleting.id)
                  setDeleting(null)
                  refresh()
                }}
              >
                Delete
              </Button>
            </>
          }
        >
          <p>
            {deleting.count
              ? `Its ${deleting.count === 1 ? 'subtitle is' : `${deleting.count} subtitles are`} deleted too, and this cannot be undone.`
              : 'This cannot be undone.'}{' '}
            The video file on your computer is not touched.
          </p>
        </Dialog>
      )}
    </main>
  )
}
