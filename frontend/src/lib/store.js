import { createStore, del, entries, get, set } from 'idb-keyval'

/**
 * Projects live in this browser. `projects` holds what a person would miss (subtitles, name, running job);
 * `media` holds what can be rebuilt (waveform, a handle to the video file). The video itself is never copied.
 */
const projects = createStore('subtitle-studio', 'projects')
const media = createStore('subtitle-studio-media', 'media')

export const newProjectId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

export async function listProjects() {
  const all = await entries(projects)
  return all
    .map(([id, p]) => ({ id, name: p.name, updated: p.updated, count: p.cues.length, duration: p.duration, file: p.file }))
    .sort((a, b) => b.updated - a.updated)
}

export const loadProject = (id) => get(id, projects)
const newest = new Map()
export function saveProject(project) {
  const saved = { ...project, updated: Date.now() }
  newest.set(project.id, saved)
  return set(project.id, saved, projects)
}
/** The version this page saved last, if that is newer: an editor can be started again from an old one. */
export const newestVersion = (project) => {
  const saved = newest.get(project.id)
  return saved?.updated > (project.updated ?? 0) ? saved : project
}

/** Resolves to false when another tab has this project open. Held until `release` resolves. */
export const claimProject = (id, release) =>
  new Promise((resolve) => {
    if (!navigator.locks) return resolve(true)
    navigator.locks
      .request(`subtitle-studio:${id}`, { ifAvailable: true }, (lock) => {
        resolve(Boolean(lock))
        return lock ? release : undefined
      })
      .catch(() => resolve(true))
  })
export const deleteProject = (id) => Promise.all([del(id, projects), del(id, media)])
export const loadMedia = (id) => get(id, media)
export const saveMedia = async (id, patch) => set(id, { ...(await get(id, media)), ...patch }, media)

/** Same file as last time? Compared by name and size, so a moved file is still recognised. */
export const sameFile = (a, b) => Boolean(a && b) && a.name === b.name && a.size === b.size

/** Gets the video back without asking, or with one click, where the browser remembers file access. */
export async function reopenFile(handle, ask) {
  try {
    if (!handle?.getFile) return null
    let permission = await handle.queryPermission({ mode: 'read' })
    if (permission === 'prompt' && ask) permission = await handle.requestPermission({ mode: 'read' })
    return permission === 'granted' ? await handle.getFile() : null
  } catch {
    return null // moved, renamed or deleted
  }
}
