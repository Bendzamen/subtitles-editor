# Subtitle Studio

Write, fix, transcribe and translate subtitles in the browser.

![The editor: subtitles on the left, the video on the right, the timeline below](images/editpage.jpg)

- **The video never leaves your computer.** The browser opens it from disk, whatever its size. Only the sound is sent, only when you ask for a transcript, as a small file (about 14 MB an hour).
- **Many people can use it at once.** Everyone gets their own session, nobody can see or cancel someone else's job, and the server takes turns between users.
- **Speech-to-text is optional.** It runs on an NVIDIA card, an Apple GPU or the CPU. With it turned off, everything else still works.
- **Nothing gets lost.** Projects are saved in the browser as you type. Reload the page in the middle of a transcription and it carries on.

## Use it

![The start page](images/startpage.jpg)

- **From scratch:** open a video and add subtitles by hand.
- **Edit a file:** open an SRT or VTT file, together with its video if you have it.
- **Transcribe:** open a video, choose **Transcribe**, and pick the language. Letting it detect the language also works, but picking it is safer.
- **Translate:** choose **Translate** in the editor. The original text is kept.

Then **Export** as SRT, VTT or plain text. Speech-to-text and translation both make mistakes, so read the result before you publish it.

## Run it

### On a Mac

```bash
./scripts/dev.sh
```

Then open <http://localhost:5180>. This runs directly on the machine, because Docker on a Mac cannot use the Apple GPU. It needs `ffmpeg`, Node and Python 3.12 (or `uv`).

### On a server, with Docker

```bash
docker compose up -d --build
```

Then open <http://localhost:3001> (`WEB_PORT` in `.env` changes the port). This uses the CPU. **With an NVIDIA card**, put this line in `.env` first:

```
COMPOSE_FILE=docker-compose.yml:docker-compose.gpu.yml
```

Or name both files yourself: `docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build`.

The card must be an RTX 20 or GTX 16 series or newer, with driver 580 or newer and the NVIDIA Container Toolkit.

Models download on first use and are kept. To fetch them ahead of time:

```bash
docker compose exec backend python scripts/download_models.py
```

### On your own domain, through Cloudflare

Create a tunnel in Cloudflare that points to `http://frontend:80`, then add this to `.env`:

```
COMPOSE_PROFILES=tunnel
TUNNEL_TOKEN=your-cloudflare-tunnel-token
CLIENT_IP_HEADER=CF-Connecting-IP
COOKIE_SECURE=true
WEB_PORT=127.0.0.1:3001
```

`CLIENT_IP_HEADER` makes the limits count each visitor instead of the tunnel. `WEB_PORT` closes the direct way in, where that header could be faked.

### HTTPS

**Serve it over HTTPS if you can**, and set `COOKIE_SECURE=true`. Over plain `http://` on any address except localhost, browsers turn off their fast audio functions. The app then falls back to a slower converter.

## Settings

Copy `.env.example` to `.env`. All of it is optional.

| Setting | Default | What it does |
|---|---|---|
| `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL` | none | Translation through any OpenAI-compatible server, such as Open WebUI |
| `STT_ENABLED` | `true` | Turns speech-to-text on or off |
| `STT_DEVICE` | `auto` | `cuda`, `mps` or `cpu`. Auto takes the best one present |
| `STT_MODELS` | `auto` | Which models to offer, separated by commas |
| `STT_MAX_LOADED` | `1` on a CPU, else `2` | Models kept in memory at once. Use `1` on a small card |
| `STT_IDLE_UNLOAD_SECONDS` | `900` | Frees the memory after this long without a job |
| `STT_BATCH_SIZE` | by device | Lower it if the log mentions running out of memory |
| `MAX_AUDIO_MB`, `MAX_AUDIO_HOURS` | `300`, `6` | Upload limits |
| `JOBS_PER_MINUTE` | `5` | Transcriptions, and separately translations, that one network address can start. `0` turns the limit off |
| `CLIENT_IP_HEADER` | `X-Real-IP` | Where the visitor's address is read from. Set by the included nginx |
| `TRANSLATE_BATCH_SIZE` | `25` | Subtitles per request to the translation server |
| `COOKIE_SECURE` | `false` | Set to `true` when the site is only reached over HTTPS |
| `WEB_PORT` | `3001` | Docker: the site's port |
| `BACKEND_CPUS`, `BACKEND_MEMORY` | `4`, `12G` | Docker: the most the backend may use. `BACKEND_CPUS` must be a whole number, no higher than the machine has |
| `TZ` | UTC | Docker: time zone of the logs, such as `Europe/Bratislava` |

For a server without speech-to-text, set `STT_BUILD=none`. The image is then much smaller.

## Speech models

"Best for the language" picks the first of these that covers it:

| Model | Languages | Download |
|---|---|---|
| Cohere Transcribe 2 | English, German, French, Spanish, Polish and 9 more | 4.1 GB |
| Parakeet Ultra | Slovak, Czech and 23 other European languages | 1.3 GB |
| Whisper large-v3 turbo | Everything else; also detects the language | 1.6 GB |

How they were chosen, with measurements: [docs/stt-research.md](docs/stt-research.md).

## Development

```
frontend/   React and Vite. src/lib is logic, src/components is the interface
backend/    FastAPI. app/stt holds the speech pipeline
```

```bash
npm --prefix frontend test
```

```bash
cd backend && .venv/bin/python -m pytest
```

The tests with real models are separate. They check words, timing and silence on real speech, and the same command checks a CUDA server:

```bash
cd backend && .venv/bin/python scripts/fetch_fleurs.py --out /tmp/fleurs && FLEURS_DIR=/tmp/fleurs .venv/bin/python -m pytest -m model -s
```

To develop in Docker with live reload:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
```

The backend must run as **one** process, because jobs and loaded models live in its memory. A restart ends running jobs; finished subtitles are safe in the browser.
