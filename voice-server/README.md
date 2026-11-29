# Voice server (Fish Audio S2 Pro)

A small Windows service that narrates books for the Readest app with the
[Fish Audio S2 Pro](https://github.com/fishaudio/fish-speech) text-to-speech model. It speaks
the OpenAI speech API, so the reader adds it as a custom TTS service, and it keeps a set of
**narrators**: saved voices that every sentence and chapter is cloned from, so a book always
sounds like the same person.

`server.py` (FastAPI) starts Fish's own API server (`tools/api_server.py`, from the
fish-speech venv) as a child process on `127.0.0.1:8881` and serves everything else on
`0.0.0.0:8880`. All generations go through one first-come-first-served queue: the GPU does
one at a time, and requests that arrive together wait their turn. A request whose client has
gone away (the reader skipped ahead) is dropped when its turn comes. The Fish process lives
in a Windows job object, so it never outlives the server, however the server exits.

## Setup

Needs: an NVIDIA GPU with ~20 GB free, [uv](https://docs.astral.sh/uv/), `ffmpeg` on PATH,
and a working fish-speech checkout (`uv sync`'d, with CUDA torch) plus the `s2-pro`
checkpoint. By default the server expects this layout:

```
read-together/
  fish/fish-speech/          (VOICE_FISH_DIR)
  fish/checkpoints/s2-pro/   (VOICE_CHECKPOINT, with codec.pth inside)
  readest/voice-server/      (this folder)
```

To use other paths or settings, copy `config.example.cmd` to `config.cmd` and edit it:

| Variable            | Default                               |
| ------------------- | ------------------------------------- |
| `VOICE_FISH_DIR`    | `../../fish/fish-speech`              |
| `VOICE_FISH_PYTHON` | `<fish dir>/.venv/Scripts/python.exe` |
| `VOICE_CHECKPOINT`  | `<fish dir>/../checkpoints/s2-pro`    |
| `VOICE_PORT`        | `8880`                                |
| `VOICE_FISH_PORT`   | `8881` (local only)                   |
| `VOICE_API_KEY`     | unset: no key needed                  |
| `VOICE_DATA_DIR`    | `./data` (git-ignored)                |

## Start

Double-click `start.cmd`, or from a terminal:

```
voice-server\start.cmd
```

The first run creates `.venv` here. The model takes about 40 s to load; requests made before
then simply wait. Ctrl+C (or closing the window) stops the server and Fish with it. Fish's own
log is `data/fish.log`.

Open `http://<pc>:8880/` in a browser (a phone works) to manage narrators.

## Narrators

- **Describe, preview, pick.** Type a description (for example "calm, warm female narrator,
  slow storytelling pace"), generate a few candidates, listen, and save the one you like
  under a name. Each candidate is a different random speaker steered by the description; the
  saved narrator keeps that clip, its exact transcript and the description.
- **From a recording.** Upload a 3 to 40 second clip of one speaker (10 to 20 s works well)
  with its exact transcript.

Narrators live in `data/narrators/<id>/` (`reference.wav` + `narrator.json`) and survive
restarts. Every sentence spoken with a narrator is cloned from its reference clip.

The description is only used to find the voice. It is not sent with each sentence: with a
reference clip, Fish's style tags were measured to change nothing (even a tag contradicting
the reference left pitch and pace the same), while any tag carries some risk of being read
aloud. For the same reason the OpenAI `instructions` field is accepted and ignored.

The seed narrator `violet-default` was made from the first 15.8 s of
`voice-samples/10-fish-audio-s2-pro.wav` (the first three sentences of its transcript),
uploaded through the page's "Add a narrator from a recording" form.

## In the reader

In the reader's TTS settings, under Custom TTS Services, add a service:

- Base URL: `http://<pc-ip-or-tailscale-name>:8880/v1`
- API key: the `VOICE_API_KEY` value, if you set one
- Model: anything (for example `s2-pro`)
- Voices: leave empty; the narrators are listed by the server

### Over Tailscale

Windows Firewall may block the server's Python from other devices (an old "Cancel" on the
firewall prompt leaves a Block rule that needs an administrator to remove). Publishing the
port through Tailscale avoids that and adds HTTPS, with no administrator rights:

```
tailscale serve --bg --https=8880 http://127.0.0.1:8880
```

The Base URL is then `https://<pc-name>.<tailnet>.ts.net:8880/v1`, reachable only from the
tailnet. The setting survives restarts; `tailscale serve --https=8880 off` removes it.

## Endpoints

| Method and path                      | Purpose                                                       |
| ------------------------------------ | ------------------------------------------------------------- |
| `POST /v1/audio/speech`              | `{model, input, voice, response_format}` → audio bytes        |
| `GET /v1/audio/voices`               | `{"voices": [{"id", "name", "lang": "mul"}]}`                 |
| `POST /api/candidates`               | `{description, text?, seed?}` → one candidate clip's metadata |
| `GET /api/candidates/{id}/audio`     | candidate WAV (candidates are cleared on restart)             |
| `GET /api/narrators`                 | all narrators                                                 |
| `POST /api/narrators`                | `{candidate_id, name}`: save a candidate as a narrator        |
| `POST /api/narrators/upload`         | form: `name`, `text`, `audio`, `description?`                 |
| `GET /api/narrators/{id}/audio`      | the narrator's reference WAV                                  |
| `DELETE /api/narrators/{id}`         | delete a narrator                                             |
| `GET /health`                        | `{"status": "ready" or "loading", "waiting": n}`              |

`response_format` is `mp3` (default), `wav` or `opus`. A missing `voice` uses the oldest
narrator; an unknown one is a 400. With `VOICE_API_KEY` set, `/v1/*` and `/api/*` need
`Authorization: Bearer <key>` (the web page asks for it once and remembers it).

Speed: on an RTX A5000 a sentence of about 15 words (5 to 6 s of audio) takes 8 to 11 s, so
generation runs at roughly 1.7× real time. Playback can outrun it in long passages.

## License

Fish Audio S2 Pro's weights are under the Fish Audio Research License: free for research and
non-commercial use only. Commercial use needs a license from Fish Audio. Check the license
shipped with the checkpoint before using generated audio for anything else.
