export class ApiError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

const UNREACHABLE = 'The server is not responding. Check that it is running, then try again.'

function messageFrom(status, body) {
  try {
    const { detail } = JSON.parse(body)
    if (typeof detail === 'string') return detail
  } catch {
    // Not JSON: an error page from a proxy in between.
  }
  if (status === 413) return 'The audio is too large for the server.'
  if (status >= 502) return UNREACHABLE
  return `The server answered with an error (${status}).`
}

async function request(path, options) {
  let response
  try {
    response = await fetch(path, options)
  } catch (error) {
    if (error.name === 'AbortError') throw error
    throw new ApiError(UNREACHABLE, 0)
  }
  if (!response.ok) throw new ApiError(messageFrom(response.status, await response.text()), response.status)
  return response
}

export const getStatus = async (signal) => (await request('/api/status', { signal })).json()

export const cancelJob = (id) => request(`/api/jobs/${id}`, { method: 'DELETE' }).catch(() => {})

/** Uploads audio with progress, which fetch cannot report. */
export function createTranscription({ blob, name, language, model }, { signal, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const form = new FormData()
    form.append('language', language)
    form.append('model', model)
    form.append('audio', blob, name)
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    signal?.addEventListener('abort', abort, { once: true })
    xhr.open('POST', '/api/transcriptions')
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total)
    xhr.onerror = () => reject(new ApiError(UNREACHABLE, 0))
    xhr.onabort = () => reject(new DOMException('Cancelled', 'AbortError'))
    xhr.onload = () =>
      xhr.status === 202
        ? resolve(JSON.parse(xhr.responseText))
        : reject(new ApiError(messageFrom(xhr.status, xhr.responseText), xhr.status))
    xhr.onloadend = () => signal?.removeEventListener('abort', abort)
    xhr.send(form)
  })
}

export const createTranslation = async (texts, target, signal) =>
  (
    await request('/api/translations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts, target }),
      signal,
    })
  ).json()

const FINAL = new Set(['done', 'error', 'cancelled'])
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Follows a job until it ends and returns the final event. onEvent(event, sequenceNumber).
 * Drops in the connection are retried from the last event received, so nothing is lost or repeated.
 */
export async function followJob(id, after, onEvent, signal, retryDelay = 1000) {
  let failures = 0
  for (;;) {
    try {
      const response = await request(`/api/jobs/${id}/events?after=${after}`, { signal })
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        failures = 0
        buffer += value
        const blocks = buffer.split('\n\n')
        buffer = blocks.pop()
        for (const block of blocks) {
          const data = block.match(/^data: (.*)$/m)
          if (!data) continue
          after = Number(block.match(/^id: (\d+)$/m)[1])
          const event = JSON.parse(data[1])
          onEvent(event, after)
          if (FINAL.has(event.type)) return event
        }
      }
    } catch (error) {
      if (signal?.aborted || error.name === 'AbortError') throw new DOMException('Cancelled', 'AbortError')
      if (error.status === 404) throw new ApiError('The server no longer has this job. It may have restarted.', 404)
      // Browsers report a dropped connection as a TypeError. Anything else is a bug, not the network.
      if (!(error instanceof TypeError || error instanceof ApiError)) throw error
    }
    if (++failures > 8) throw new ApiError(UNREACHABLE, 0)
    await wait(Math.min(10_000, retryDelay * failures))
    signal?.throwIfAborted()
  }
}
