import { useCallback, useEffect, useState } from 'react'
import Editor from './components/Editor.jsx'
import StartScreen from './components/StartScreen.jsx'
import { getStatus } from './lib/api.js'
import { withIds } from './lib/cues.js'
import { baseName } from './lib/formats.js'
import { loadProject, newProjectId, saveMedia, saveProject } from './lib/store.js'
import { decodeText, parseSubtitles } from './lib/subtitles.js'

const OFFLINE = {
  stt: { enabled: false, reason: 'The server is not responding, so speech-to-text is unavailable.' },
  translation: { enabled: false },
  offline: true,
}

const idFromHash = () => location.hash.match(/^#\/project\/([\w-]+)$/)?.[1] ?? null

/** What the server can do. Asked again now and then while it is away, so the app recovers by itself. */
function useServerStatus() {
  const [status, setStatus] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    let timer
    const check = async () => {
      try {
        setStatus(await getStatus(controller.signal))
      } catch (error) {
        if (error.name === 'AbortError') return
        setStatus(OFFLINE)
        timer = setTimeout(check, 5000)
      }
    }
    check()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [])
  return status
}

export default function App() {
  const status = useServerStatus()
  const [open, setOpen] = useState(null) // {project, file}
  const [error, setError] = useState(null)

  const openProject = useCallback(async (id, file = null) => {
    const project = await loadProject(id)
    if (!project) {
      history.replaceState(null, '', '#/')
      setOpen(null)
      return
    }
    setOpen({ project, file })
    if (idFromHash() !== id) location.hash = `#/project/${id}`
  }, [])

  // The address holds the open project, so reloading or using Back does what people expect.
  useEffect(() => {
    const sync = () => {
      const id = idFromHash()
      if (!id) setOpen(null)
      else setOpen((current) => (current?.project.id === id ? current : (openProject(id), current)))
    }
    sync()
    addEventListener('hashchange', sync)
    return () => removeEventListener('hashchange', sync)
  }, [openProject])

  const createProject = async ({ media, subtitles, handle }) => {
    setError(null)
    let cues = []
    if (subtitles) {
      cues = withIds(parseSubtitles(decodeText(await subtitles.arrayBuffer())))
      if (!cues.length) {
        setError(`${subtitles.name} does not contain any subtitles this app can read.`)
        return
      }
    }
    const project = {
      id: newProjectId(),
      name: baseName((media ?? subtitles)?.name ?? 'Untitled'),
      file: media ? { name: media.name, size: media.size, type: media.type } : null,
      duration: 0,
      cues,
      job: null,
      target: null,
    }
    await saveProject(project)
    if (handle) await saveMedia(project.id, { handle }).catch(() => {}) // some browsers cannot store handles
    await openProject(project.id, media)
  }

  return open ? (
    <Editor
      key={open.project.id}
      project={open.project}
      initialFile={open.file}
      status={status}
      onClose={() => (location.hash = '#/')}
    />
  ) : (
    <StartScreen status={status} error={error} onError={setError} onCreate={createProject} onOpen={openProject} />
  )
}
