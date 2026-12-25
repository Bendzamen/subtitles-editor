/**
 * One clock for the whole editor.
 *
 * Usually that is the <video>. When the browser cannot play the file's sound, a separate <audio> follows the
 * video. When it cannot show the picture, the <audio> is the clock. With no media at all (a project opened
 * before its video is found again), the playhead still moves, so the subtitles stay editable.
 */
export class Player {
  time = 0
  playing = false
  rate = 1
  volume = 1
  mediaDuration = 0
  #video = null
  #audio = null
  #videoFailed = false
  #listeners = new Set()
  #frame = 0
  #stopAt = null
  #controller = null

  subscribe = (listener) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #emit(kind) {
    for (const listener of this.#listeners) listener(this, kind)
  }

  get #clock() {
    if (this.#video?.src && !this.#videoFailed) return this.#video
    return this.#audio
  }

  attachVideo(video) {
    this.#controller?.abort()
    this.#controller = new AbortController()
    this.#video = video
    if (video) this.#listen(video, this.#controller.signal)
  }

  /** separate: play this instead of the video's own sound. */
  setSound(url) {
    this.#audio?.pause()
    this.#audio = null
    if (this.#video) this.#video.muted = Boolean(url)
    if (!url) return
    this.#audio = new Audio(url)
    this.#audio.preload = 'auto'
    this.#audio.volume = this.volume
    this.#audio.playbackRate = this.rate
    this.#listen(this.#audio, this.#controller?.signal)
    this.#audio.currentTime = this.time
  }

  setVideoFailed(failed) {
    this.#videoFailed = failed
  }

  #listen(element, signal) {
    const on = (type, handler) => element.addEventListener(type, (e) => element === this.#clock && handler(e), { signal })
    on('play', () => {
      this.playing = true
      this.#follow(true)
      this.#tick()
      this.#emit('state')
    })
    on('pause', () => {
      this.playing = false
      cancelAnimationFrame(this.#frame)
      this.time = element.currentTime
      this.#follow(false)
      this.#emit('state')
      this.#emit('time')
    })
    on('seeked', () => {
      if (!this.playing) this.time = element.currentTime
      this.#emit('time')
    })
    on('loadedmetadata', () => {
      this.mediaDuration = Number.isFinite(element.duration) ? element.duration : 0
      element.playbackRate = this.rate
      element.volume = this.volume
      if (this.time) element.currentTime = this.time
      this.#emit('state')
    })
  }

  /** Keeps the separate sound in step with the picture. */
  #follow(start) {
    if (!this.#audio || this.#clock === this.#audio) return
    if (!start) return this.#audio.pause()
    this.#audio.currentTime = this.#video.currentTime
    this.#audio.play().catch(() => {})
  }

  #tick = () => {
    const clock = this.#clock
    if (!clock || !this.playing) return
    this.time = clock.currentTime
    if (this.#audio && clock !== this.#audio && Math.abs(this.#audio.currentTime - this.time) > 0.12) {
      this.#audio.currentTime = this.time
    }
    if (this.#stopAt !== null && this.time >= this.#stopAt) {
      const end = this.#stopAt
      this.pause()
      this.seek(end - 0.01)
      return
    }
    this.#emit('time')
    this.#frame = requestAnimationFrame(this.#tick)
  }

  play() {
    this.#stopAt = null
    this.#clock?.play()?.catch(() => {})
  }

  pause() {
    this.#stopAt = null
    this.#clock?.pause()
  }

  toggle() {
    if (this.playing) this.pause()
    else this.play()
  }

  playRange(start, end) {
    this.seek(start)
    this.play()
    this.#stopAt = end
  }

  seek(time, kind = 'seek') {
    const limit = this.mediaDuration || Infinity
    this.time = Math.min(limit, Math.max(0, time))
    this.#stopAt = null
    if (this.#clock) this.#clock.currentTime = this.time
    if (this.#audio && this.#clock !== this.#audio) this.#audio.currentTime = this.time
    this.#emit(kind)
  }

  setRate(rate) {
    this.rate = rate
    for (const element of [this.#video, this.#audio]) if (element) element.playbackRate = rate
    this.#emit('state')
  }

  setVolume(volume) {
    this.volume = volume
    for (const element of [this.#video, this.#audio]) if (element) element.volume = volume
    this.#emit('state')
  }

  dispose() {
    this.#controller?.abort()
    cancelAnimationFrame(this.#frame)
    this.#audio?.pause()
    this.#audio = null
    this.#video = null
    this.#listeners.clear()
  }
}
