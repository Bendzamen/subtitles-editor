import { Film, Pause, Play, Plus, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cueAt } from '../lib/cues.js'
import { renderMarkup } from '../lib/markup.jsx'
import { toClock } from '../lib/time.js'
import { Button } from './ui.jsx'

export default function VideoPane({ player, url, cues, fileInfo, hasPicture, onFind, actions, onEditCaption }) {
  const [failed, setFailed] = useState(false)
  const [, redraw] = useState(0)
  const [caption, setCaption] = useState(null)
  const clock = useRef(null)
  const video = useRef(null)

  useEffect(() => {
    player.attachVideo(video.current)
    return () => player.attachVideo(null)
  }, [player])

  useEffect(() => {
    setFailed(false)
    player.setVideoFailed(false)
  }, [url, player])

  useEffect(() => {
    const update = (_, kind) => {
      if (clock.current) clock.current.textContent = toClock(player.time, 1)
      setCaption(cues[cueAt(cues, player.time)] ?? null)
      if (kind === 'state') redraw((n) => n + 1)
    }
    update()
    return player.subscribe(update)
  }, [player, cues])

  return (
    <section className="video" aria-label="Video">
      <div className="stage">
        <video
          ref={video}
          src={url ?? undefined}
          playsInline
          preload="auto"
          hidden={!url || failed || !hasPicture}
          onClick={() => player.toggle()}
          onError={() => {
            if (!url) return
            setFailed(true)
            player.setVideoFailed(true)
          }}
        />
        {!url && (
          <div className="stage-note">
            {fileInfo ? (
              <>
                <p>
                  This project uses <strong>{fileInfo.name}</strong>. Browsers forget local files after a reload, so please
                  point to it again.
                </p>
                <Button icon={Film} onClick={onFind}>
                  Find the video
                </Button>
              </>
            ) : (
              <>
                <p>No video yet. You can edit the subtitles without one.</p>
                <Button icon={Film} onClick={onFind}>
                  Add a video
                </Button>
              </>
            )}
          </div>
        )}
        {url && failed && (
          <div className="stage-note">
            <p>
              This browser cannot show the picture in this file. The sound, waveform and transcript still work. To see the
              picture, convert the file to MP4 (H.264).
            </p>
          </div>
        )}
        {caption?.text && (
          <button type="button" className="caption" title="Edit this subtitle" onClick={() => onEditCaption(caption.id)}>
            {caption.text.split('\n').map((line, i) => (
              <span key={i}>{renderMarkup(line)}</span>
            ))}
          </button>
        )}
      </div>
      <div className="transport">
        <Button icon={SkipBack} label="Previous subtitle (↑)" onClick={actions.previous} />
        <Button kind="play" icon={player.playing ? Pause : Play} label={player.playing ? 'Pause (Space)' : 'Play (Space)'} disabled={!url} onClick={actions.toggle} />
        <Button icon={SkipForward} label="Next subtitle (↓)" onClick={() => actions.next()} />
        <span className="clock" ref={clock} role="timer" aria-label="Current time" />
        <span className="spacer" />
        <Button icon={Plus} title="Add a subtitle at the playhead (N)" onClick={actions.add}>
          Add subtitle
        </Button>
        <select aria-label="Speed" value={player.rate} onChange={(e) => player.setRate(Number(e.target.value))}>
          {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
        <Button icon={player.volume ? Volume2 : VolumeX} label={player.volume ? 'Mute' : 'Unmute'} onClick={() => player.setVolume(player.volume ? 0 : 1)} />
      </div>
    </section>
  )
}
