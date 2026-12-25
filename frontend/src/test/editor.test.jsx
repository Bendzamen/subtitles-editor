import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/media.js', () => ({
  NoAudioError: class extends Error {},
  readAudio: vi.fn(async () => ({ peaks: new Uint8Array(6000).fill(90), duration: 60, sound: null })),
  extractSpeech: vi.fn(async () => ({ blob: new Blob(['sound']), name: 'speech.ogg', offset: 1.5 })),
}))
const { default: Editor } = await import('../components/Editor.jsx')
const { loadProject, saveProject } = await import('../lib/store.js')

const STATUS = {
  stt: {
    enabled: true,
    can_detect_language: true,
    device: { type: 'mps', name: 'Apple GPU' },
    languages: [{ code: 'sk', name: 'Slovak' }, { code: 'en', name: 'English' }],
    models: [
      { id: 'c', label: 'Cohere', blurb: 'x', languages: ['en'] },
      { id: 'p', label: 'Parakeet', blurb: 'y', languages: ['en', 'sk'] },
    ],
  },
  translation: { enabled: true },
}
const CUES = [
  { id: 'a', start: 1, end: 3, text: 'First line' },
  { id: 'b', start: 4, end: 6, text: 'Second line here' },
  { id: 'c', start: 8, end: 10, text: 'Third line' },
]
let count = 0
const project = (over = {}) => ({
  id: `test${++count}`, name: 'Film', file: null, duration: 60, cues: CUES, job: null, target: null, ...over,
})
const open = (over, props = {}) => {
  const p = project(over)
  return { p, ...render(<Editor project={p} initialFile={null} status={STATUS} onClose={() => {}} {...props} />) }
}
const rows = () => [...document.querySelectorAll('.cues ol > .cue')]
const texts = () => rows().map((r) => r.querySelector('textarea')?.value ?? r.querySelector('.text').firstChild.textContent)
const pick = (text) => userEvent.click(screen.getByRole('button', { name: new RegExp(text) }))
const key = (keys) => userEvent.keyboard(keys)
const selected = () => document.querySelector('.cue.selected')
const times = () => [...selected().querySelectorAll('.time-field')].map((i) => i.value)

/** A server that streams what the test pushes. */
function fakeServer() {
  const calls = { urls: [], posts: [], cancelled: [] }
  let push
  const queue = []
  vi.stubGlobal('fetch', async (url, options = {}) => {
    calls.urls.push(url)
    if (options.method === 'DELETE') {
      calls.cancelled.push(url)
      return new Response(null, { status: 204 })
    }
    if (options.method === 'POST') {
      calls.posts.push(JSON.parse(options.body))
      return new Response(JSON.stringify({ id: 'job1' }), { status: 202 })
    }
    const body = new ReadableStream({
      start(controller) {
        push = (e) => controller.enqueue(new TextEncoder().encode(e))
        queue.splice(0).forEach(push)
        options.signal?.addEventListener('abort', () => controller.error(new DOMException('x', 'AbortError')))
      },
    })
    return new Response(body)
  })
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      upload = {}
      open() {}
      abort() {}
      send(form) {
        calls.posts.push(Object.fromEntries(form.entries()))
        this.status = 202
        this.responseText = '{"id":"job1"}'
        setTimeout(() => {
          this.onload()
          this.onloadend()
        })
      }
    },
  )
  let seq = 0
  calls.send = (data, id = ++seq) => act(async () => {
    seq = id
    const text = `id: ${id}\ndata: ${JSON.stringify(data)}\n\n`
    push ? push(text) : queue.push(text)
    await new Promise((r) => setTimeout(r, 5))
  })
  return calls
}

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('editing', () => {
  it('selects without jumping into the text, also after text was edited once', async () => {
    open()
    await pick('First line')
    expect(document.activeElement.tagName).not.toBe('TEXTAREA')
    await key('{Enter}')
    expect(document.activeElement.tagName).toBe('TEXTAREA')
    await key('!{Escape}{ArrowDown}')
    expect(selected().dataset.id).toBe('b')
    expect(document.activeElement.tagName).not.toBe('TEXTAREA')
    await key('{ArrowUp}')
    expect(document.activeElement.tagName).not.toBe('TEXTAREA')
    expect(texts()[0]).toBe('First line!')
  })

  it('undoes typing as one step and shortcuts stay out of the text', async () => {
    open()
    await pick('First line')
    await key('{Enter} sn mio')
    expect(texts()).toEqual(['First line sn mio', 'Second line here', 'Third line'])
    await key('{Control>}z{/Control}')
    expect(texts()[0]).toBe('First line')
    await key('{Control>}{Shift>}z{/Shift}{/Control}')
    expect(texts()[0]).toBe('First line sn mio')
  })

  it('splits, keeps a selection after undo, merges and deletes', async () => {
    open()
    await pick('Second line')
    await key('{ArrowRight}s')
    expect(rows()).toHaveLength(4)
    await key('{Control>}z{/Control}')
    expect(rows()).toHaveLength(3)
    expect(selected().dataset.id).toBe('b')
    await key('m')
    expect(rows()).toHaveLength(2)
    expect(selected().querySelector('textarea').value).toContain('Third line')
    await key('{Delete}')
    expect(texts()).toEqual(['First line'])
    expect(selected().dataset.id).toBe('a')
  })

  it('adds a subtitle in a gap only, ready for typing', async () => {
    open()
    await pick('First line')
    await key('n')
    expect(rows()).toHaveLength(3)
    expect(screen.getByRole('status').textContent).toContain('already a subtitle here')
    await key('{ArrowRight}{ArrowRight}n')
    expect(rows()).toHaveLength(4)
    await key('New one')
    expect(texts()[1]).toBe('New one')
    expect(times()).toEqual(['0:03.00', '0:04.00'])
  })

  it('takes typed times, ignores nonsense', async () => {
    open()
    await pick('First line')
    const end = screen.getByLabelText('End')
    await userEvent.clear(end)
    await userEvent.type(end, '3,5{Enter}')
    expect(times()).toEqual(['0:01.00', '0:03.50'])
    await userEvent.clear(end)
    await userEvent.type(end, 'abc{Enter}')
    expect(times()[1]).toBe('0:03.50')
  })

  it('finds and replaces text literally', async () => {
    open({ cues: [{ ...CUES[0], text: 'a.b $& a.b' }, { ...CUES[1], text: 'axb' }] })
    await userEvent.click(screen.getByLabelText('Find and replace'))
    await userEvent.type(screen.getByLabelText('Find'), 'a.b')
    await userEvent.type(screen.getByLabelText('Replace with'), '$&')
    await userEvent.click(screen.getByText('Replace all'))
    await userEvent.click(screen.getByLabelText('Close search'))
    expect(texts()).toEqual(['$& $& $&', 'axb'])
  })
})

describe('timeline', () => {
  const drag = async (target, dx) => {
    fireEvent.pointerDown(target, { button: 0, clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(target, { clientX: 100 + dx, pointerId: 1 })
    fireEvent.pointerUp(target, { clientX: 100 + dx, pointerId: 1 })
  }
  const block = (id) => document.querySelector(`.block[data-id="${id}"]`)

  it('moves and resizes, and stops at the neighbours', async () => {
    open()
    await drag(block('b').querySelector('.edge.end'), 80) // 80 px is one second
    expect(times()).toEqual(['0:04.00', '0:07.00'])
    await drag(block('b').querySelector('.block-label'), 800)
    expect(times()).toEqual(['0:05.00', '0:08.00'])
    await drag(block('b').querySelector('.edge.start'), -800)
    expect(times()).toEqual(['0:03.00', '0:08.00'])
    await key('{Control>}z{/Control}')
    expect(times()).toEqual(['0:05.00', '0:08.00']) // a drag is one step back
  })

  it('selects on a click without changing anything', async () => {
    open()
    await drag(block('c').querySelector('.block-label'), 1)
    expect(selected().dataset.id).toBe('c')
    expect(screen.getByLabelText('Undo').disabled).toBe(true)
  })
})

describe('saving', () => {
  it('writes edits, and never overwrites newer work when nothing was changed here', async () => {
    const { p, unmount } = open()
    await pick('First line')
    await saveProject({ ...p, name: 'Changed in another tab' })
    unmount()
    expect((await loadProject(p.id)).name).toBe('Changed in another tab')

    const again = open()
    await pick('First line')
    await key('{Enter}!')
    again.unmount()
    await waitFor(async () => expect((await loadProject(again.p.id)).cues[0].text).toBe('First line!'))
  })

  it('starts from the newest saved version when it is started again', async () => {
    const { p, unmount } = open()
    await pick('First line')
    await key('{Enter}!')
    unmount()
    render(<Editor project={p} initialFile={null} status={STATUS} onClose={() => {}} />)
    expect(texts()[0]).toBe('First line!')
  })
})

describe('jobs', () => {
  const film = () => new File(['x'], 'film.mp4', { type: 'video/mp4' })

  it('sends only sound, shows subtitles as they come, and undo brings the old ones back', async () => {
    const server = fakeServer()
    open({ file: { name: 'film.mp4', size: 1 } }, { initialFile: film() })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Transcribe' }).disabled).toBe(false))
    await userEvent.click(screen.getByRole('button', { name: 'Transcribe' }))
    const dialog = document.querySelector('dialog')
    expect(dialog.textContent).toContain('replaces the 3 subtitles')
    await userEvent.selectOptions(within(dialog).getByLabelText(/Spoken language/), 'sk')
    expect(dialog.textContent).toContain('Will use Parakeet')
    await userEvent.click(within(dialog).getByText('Transcribe', { selector: 'button span' }))
    await waitFor(() => expect(server.urls).toContain('/api/jobs/job1/events?after=0'))
    expect(server.posts[0]).toMatchObject({ language: 'sk', model: 'auto' })
    expect(server.posts[0].audio.name).toBe('speech.ogg')

    await server.send({ type: 'stage', stage: 'transcribing' })
    await server.send({ type: 'cues', cues: [{ start: 1, end: 2, text: 'Ahoj' }] })
    await server.send({ type: 'progress', done: 30, total: 60 })
    expect(texts()).toEqual(['Ahoj'])
    expect(document.querySelector('.percent').textContent).toBe('50%')
    await pick('Ahoj')
    expect(times()).toEqual(['0:02.50', '0:03.50']) // the sound started 1.5 s into the film
    await key('{Enter}!') // editing while it runs
    await server.send({ type: 'cues', cues: [{ start: 3, end: 4, text: 'Svet' }] })
    await server.send({ type: 'done' })
    expect(texts()).toEqual(['Ahoj!', 'Svet'])
    expect(screen.getByRole('status').textContent).toContain('Transcript finished')
    await key('{Control>}z{/Control}{Control>}z{/Control}')
    expect(texts()).toEqual(CUES.map((c) => c.text))
  })

  it('keeps the old subtitles when the job fails before any text arrived', async () => {
    const server = fakeServer()
    open({ file: { name: 'film.mp4', size: 1 } }, { initialFile: film() })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Transcribe' }).disabled).toBe(false))
    await userEvent.click(screen.getByRole('button', { name: 'Transcribe' }))
    await userEvent.click(document.querySelector('dialog [data-primary]'))
    await waitFor(() => expect(server.urls).toContain('/api/jobs/job1/events?after=0'))
    await server.send({ type: 'error', message: 'No speech was found in this audio.' })
    expect(screen.getByRole('alert').textContent).toContain('No speech was found')
    expect(texts()).toEqual(CUES.map((c) => c.text))
  })

  it('continues a running job after a reload, from where it was', async () => {
    const server = fakeServer()
    open({ cues: [CUES[0]], job: { id: 'job9', kind: 'transcription', offset: 0 }, seq: 7 })
    await waitFor(() => expect(server.urls).toContain('/api/jobs/job9/events?after=7'))
    await server.send({ type: 'cues', cues: [{ start: 5, end: 6, text: 'Next' }] }, 8)
    await server.send({ type: 'done' }, 9)
    expect(texts()).toEqual(['First line', 'Next'])
  })

  it('cancels on the server too and keeps what arrived', async () => {
    const server = fakeServer()
    open({ cues: [CUES[0]], job: { id: 'job9', kind: 'transcription', offset: 0 }, seq: 7 })
    await waitFor(() => expect(server.urls).toContain('/api/jobs/job9/events?after=7'))
    await userEvent.click(screen.getByText('Cancel'))
    await waitFor(() => expect(document.querySelector('.job')).toBeNull())
    expect(server.cancelled).toEqual(['/api/jobs/job9'])
    expect(texts()).toEqual(['First line'])
  })

  it('translates, keeps the original, and exports either', async () => {
    const server = fakeServer()
    const saved = []
    URL.createObjectURL.mockImplementation((blob) => (saved.push(blob), 'blob:x'))
    open()
    await userEvent.click(screen.getByRole('button', { name: 'Translate' }))
    await userEvent.click(document.querySelector('dialog [data-primary]'))
    await waitFor(() => expect(server.urls).toContain('/api/jobs/job1/events?after=0'))
    expect(server.posts[0].texts).toEqual(CUES.map((c) => c.text))
    await server.send({ type: 'lines', lines: [{ index: 0, text: 'Prvý' }, { index: 2, text: 'Tretí' }] })
    await server.send({ type: 'done', failed: [1] })
    expect(texts()).toEqual(['Prvý', 'Second line here', 'Tretí'])
    expect(screen.getByRole('alert').textContent).toContain('1 subtitle')
    await userEvent.click(screen.getByRole('button', { name: 'Export' }))
    await userEvent.selectOptions(screen.getByLabelText('Text'), 'source')
    await userEvent.click(screen.getByText('Save file'))
    expect(await saved.at(-1).text()).toContain('First line')
  })

  it('says why transcription is not available', () => {
    const off = { ...STATUS, stt: { enabled: false, reason: 'Speech-to-text is turned off on this server.' } }
    open({ cues: [] }, { status: off })
    expect(screen.getByText('Speech-to-text is turned off on this server.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Transcribe the video' }).disabled).toBe(true)

  })
})
