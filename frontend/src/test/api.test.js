import { afterEach, describe, expect, it, vi } from 'vitest'
import { followJob, getStatus } from '../lib/api.js'

const event = (id, data) => `id: ${id}\nevent: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`

/** Each entry is one connection: an array of raw pieces, optionally ending in a dropped connection. */
function server(...connections) {
  const urls = []
  vi.stubGlobal('fetch', async (url) => {
    urls.push(url)
    const next = connections.shift()
    if (next instanceof Error) throw next
    if (typeof next === 'number') return new Response(JSON.stringify({ detail: 'gone' }), { status: next })
    const pieces = [...next]
    return new Response(
      new ReadableStream({
        pull(controller) {
          const piece = pieces.shift()
          if (piece === undefined) controller.close()
          else if (piece instanceof Error) controller.error(piece)
          else controller.enqueue(new TextEncoder().encode(piece))
        },
      }),
    )
  })
  return urls
}

afterEach(() => vi.unstubAllGlobals())

const follow = async (after = 0, signal) => {
  const seen = []
  const last = await followJob('j', after, (e, seq) => seen.push([seq, e.type]), signal, 1)
  return { seen, last }
}

describe('following a job', () => {
  it('puts events together however the network cuts them, including inside a letter', async () => {
    const text = event(1, { type: 'cues', cues: [{ text: 'žltý kôň' }] }) + ': ping\n\n' + event(2, { type: 'done' })
    const bytes = new TextEncoder().encode(text)
    vi.stubGlobal('fetch', async () => {
      let at = 0
      return new Response(
        new ReadableStream({
          pull: (c) => (at < bytes.length ? c.enqueue(bytes.slice(at, (at += 7))) : c.close()),
        }),
      )
    })
    const got = []
    await followJob('j', 0, (e) => got.push(e), undefined, 1)
    expect(got[0].cues[0].text).toBe('žltý kôň')
    expect(got[1].type).toBe('done')
  })

  it('continues after the last event it received when the connection drops', async () => {
    const urls = server(
      [event(1, { type: 'stage' }), event(2, { type: 'cues', cues: [] }), new TypeError('network')],
      new TypeError('still away'),
      [event(3, { type: 'cues', cues: [] }), event(4, { type: 'done' })],
    )
    const { seen, last } = await follow()
    expect(seen.map(([seq]) => seq)).toEqual([1, 2, 3, 4])
    expect(urls.map((u) => u.split('after=')[1])).toEqual(['0', '2', '2'])
    expect(last.type).toBe('done')
  })

  it('says so when the server no longer knows the job, without retrying', async () => {
    const urls = server(404)
    await expect(follow(5)).rejects.toThrow('no longer has this job')
    expect(urls).toHaveLength(1)
  })

  it('gives up after repeated failures', async () => {
    server(...Array.from({ length: 12 }, () => new TypeError('down')))
    await expect(follow()).rejects.toThrow('not responding')
  })

  it('stops at once when cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    vi.stubGlobal('fetch', async () => {
      throw new DOMException('x', 'AbortError')
    })
    await expect(follow(0, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})

it('explains a proxy error page in plain words', async () => {
  vi.stubGlobal('fetch', async () => new Response('<html>502 Bad Gateway</html>', { status: 502 }))
  await expect(getStatus()).rejects.toThrow('The server is not responding')
})
