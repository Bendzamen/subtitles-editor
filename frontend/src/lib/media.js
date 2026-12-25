/**
 * Reads audio out of local files. Nothing in here talks to the server.
 *
 * Mediabunny reads the container a piece at a time straight from disk and WebCodecs decodes the audio, so a
 * 20 GB film needs no more memory than a short clip. When the browser has no decoder for the audio (AC3 or DTS
 * in MKV films, AVI files, or a page served without HTTPS), ffmpeg.wasm does the job instead.
 */
import {
  ALL_FORMATS, AudioBufferSink, BlobSource, BufferTarget, canEncodeAudio, Conversion, Input, OggOutputFormat, Output,
} from 'mediabunny'
import { PeakBuilder } from './peaks.js'

const SPEECH_RATE = 16_000
// Codecs every browser can play inside a <video>, even where WebCodecs is missing.
const PLAYABLE = /^(aac|mp3|opus|vorbis|flac|pcm)/

export class NoAudioError extends Error {}

const openInput = (blob) => new Input({ source: new BlobSource(blob), formats: ALL_FORMATS })

/**
 * Builds the waveform. onProgress({peaks, done}) fires about twice a second, so it can be drawn while reading.
 * Resolves to {peaks, duration, sound}: `sound` is a WAV blob when the browser cannot play the file's own audio.
 */
export async function readAudio(file, { signal, onProgress } = {}) {
  let codec = null
  const input = openInput(file)
  try {
    const track = await input.getPrimaryAudioTrack().catch(() => undefined)
    if (track === null) throw new NoAudioError('This file has no sound.')
    if (track) {
      codec = await track.getCodec()
      if (globalThis.AudioDecoder && (await track.canDecode())) {
        const duration = await track.computeDuration()
        const builder = new PeakBuilder(duration)
        let reported = performance.now()
        for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers()) {
          signal?.throwIfAborted()
          const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c))
          builder.add(channels, buffer.sampleRate, timestamp)
          if (performance.now() - reported > 500) {
            reported = performance.now()
            onProgress?.({ peaks: builder.result(), done: Math.min(1, timestamp / duration) })
            await new Promise((resolve) => setTimeout(resolve)) // let the page breathe
          }
        }
        return { peaks: builder.result(), duration, sound: null }
      }
    }
  } catch (error) {
    if (error instanceof NoAudioError || signal?.aborted) throw error
    console.warn('Falling back to ffmpeg.wasm:', error)
  } finally {
    input.dispose?.()
  }

  const wav = await runFfmpeg(file, ['-ac', '1', '-ar', String(SPEECH_RATE), '-c:a', 'pcm_s16le'], 'out.wav', {
    signal,
    onProgress: (done) => onProgress?.({ done }),
  })
  const pcm = new Int16Array(wav.buffer, 44 + wavHeaderExtra(wav), Math.floor((wav.byteLength - 44 - wavHeaderExtra(wav)) / 2))
  const duration = pcm.length / SPEECH_RATE
  const builder = new PeakBuilder(duration)
  const step = SPEECH_RATE * 30
  for (let i = 0; i < pcm.length; i += step) {
    builder.add([Float32Array.from(pcm.subarray(i, i + step), (v) => v / 32768)], SPEECH_RATE, i / SPEECH_RATE)
  }
  const sound = new Blob([wav], { type: 'audio/wav' })
  return { peaks: builder.result(), duration, sound, playSound: !(codec && PLAYABLE.test(codec)) }
}

/** ffmpeg writes a LIST chunk before the samples, so find the "data" chunk rather than assume 44 bytes. */
function wavHeaderExtra(wav) {
  const view = new DataView(wav.buffer, wav.byteOffset, Math.min(wav.byteLength, 4096))
  let at = 12
  while (at + 8 <= view.byteLength) {
    if (view.getUint32(at, false) === 0x64617461) return at + 8 - 44
    at += 8 + view.getUint32(at + 4, true)
  }
  return 0
}

/**
 * Small mono speech track for the server: Opus at 32 kbit/s, about 14 MB an hour, however big the video is.
 * `offset` is where that audio starts on the video's clock; add it to the times that come back.
 */
export async function extractSpeech(file, sound, { signal, onProgress } = {}) {
  const source = sound ?? file
  const settings = { numberOfChannels: 1, sampleRate: 48_000, bitrate: 32_000 }
  if (globalThis.AudioDecoder && globalThis.AudioEncoder && (await canEncodeAudio('opus', settings))) {
    const input = openInput(source)
    try {
      const track = await input.getPrimaryAudioTrack()
      if (!track) throw new NoAudioError('This file has no sound.')
      const offset = Math.max(0, await track.getFirstTimestamp())
      const output = new Output({ format: new OggOutputFormat(), target: new BufferTarget() })
      const conversion = await Conversion.init({
        input,
        output,
        trim: { start: offset },
        video: { discard: true },
        audio: (t) => (t.id === track.id ? { codec: 'opus', forceTranscode: true, ...settings } : { discard: true }),
      })
      if (conversion.isValid) {
        conversion.onProgress = (done) => onProgress?.(done)
        const stop = () => conversion.cancel()
        signal?.addEventListener('abort', stop, { once: true })
        try {
          await conversion.execute()
        } finally {
          signal?.removeEventListener('abort', stop)
        }
        signal?.throwIfAborted()
        return { blob: new Blob([output.target.buffer]), name: 'speech.ogg', offset }
      }
    } catch (error) {
      if (error instanceof NoAudioError || signal?.aborted) throw error
      console.warn('Falling back to ffmpeg.wasm:', error)
    } finally {
      input.dispose?.()
    }
  }
  const data = await runFfmpeg(source, ['-ac', '1', '-c:a', 'libopus', '-b:a', '32k'], 'out.ogg', { signal, onProgress })
  return { blob: new Blob([data]), name: 'speech.ogg', offset: 0 }
}

/** Runs ffmpeg.wasm on a local file. The file is mounted, not copied into memory. */
async function runFfmpeg(file, args, target, { signal, onProgress } = {}) {
  const [{ FFmpeg }, core, wasm] = await Promise.all([
    import('@ffmpeg/ffmpeg'),
    import('@ffmpeg/core?url'),
    import('@ffmpeg/core/wasm?url'),
  ])
  signal?.throwIfAborted()
  const ffmpeg = new FFmpeg()
  const stop = () => ffmpeg.terminate()
  signal?.addEventListener('abort', stop, { once: true })
  const log = []
  ffmpeg.on('log', ({ message }) => {
    log.push(message)
    if (log.length > 40) log.shift()
  })
  ffmpeg.on('progress', ({ progress }) => onProgress?.(Math.min(1, Math.max(0, progress))))
  try {
    await ffmpeg.load({ coreURL: new URL(core.default, location.href).href, wasmURL: new URL(wasm.default, location.href).href })
    await ffmpeg.createDir('/in')
    // Mounting needs a plain name: the original may hold characters ffmpeg would treat specially.
    await ffmpeg.mount('WORKERFS', { blobs: [{ name: 'media', data: file }] }, '/in')
    // aresample fills gaps and a late start with silence, which keeps the audio on the video's clock.
    const code = await ffmpeg.exec(['-i', '/in/media', '-map', '0:a:0', '-vn', '-af', 'aresample=async=1:first_pts=0', ...args, target])
    if (code !== 0) {
      if (log.some((l) => /matches no streams|does not contain any stream/.test(l))) throw new NoAudioError('This file has no sound.')
      throw new Error('The sound in this file could not be read.')
    }
    return await ffmpeg.readFile(target)
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  } finally {
    signal?.removeEventListener('abort', stop)
    ffmpeg.terminate()
  }
}
