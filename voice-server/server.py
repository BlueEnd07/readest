"""Narration server for Readest, backed by Fish Audio S2 Pro.

Starts Fish's own API server (tools/api_server.py, in the fish-speech venv) as a child
process on a local port and serves, on 0.0.0.0:8880:
  - an OpenAI-compatible speech API (POST /v1/audio/speech, GET /v1/audio/voices),
  - narrator voices: generate candidates from a description, save one, or upload a clip,
  - a small web page at / for the above.
Every generation goes through one FIFO lock, so the GPU does one request at a time and
concurrent callers wait their turn. Config comes from environment variables (see README).
"""

import asyncio
import ctypes
import io
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import time
import wave
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

import httpx
import ormsgpack
import uvicorn
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel

HERE = Path(__file__).resolve().parent
FISH_DIR = Path(os.environ.get("VOICE_FISH_DIR", HERE.parent.parent / "fish" / "fish-speech"))
FISH_PYTHON = Path(os.environ.get("VOICE_FISH_PYTHON", FISH_DIR / ".venv" / "Scripts" / "python.exe"))
CHECKPOINT = Path(os.environ.get("VOICE_CHECKPOINT", FISH_DIR.parent / "checkpoints" / "s2-pro"))
HOST = os.environ.get("VOICE_HOST", "0.0.0.0")
PORT = int(os.environ.get("VOICE_PORT", "8880"))
FISH_PORT = int(os.environ.get("VOICE_FISH_PORT", "8881"))
API_KEY = os.environ.get("VOICE_API_KEY") or None
DATA = Path(os.environ.get("VOICE_DATA_DIR", HERE / "data"))
NARRATORS = DATA / "narrators"
CANDIDATES = DATA / "candidates"
FISH_URL = f"http://127.0.0.1:{FISH_PORT}"

READY_TIMEOUT = 600  # how long a request waits for the model to (re)load
GENERATE_TIMEOUT = 900  # one generation, after its turn in the queue has come
FORMATS = {"mp3": "audio/mpeg", "wav": "audio/wav", "opus": "audio/ogg"}
REFERENCE_SECONDS = (3, 40)
PREVIEW_TEXT = (
    "The rain had stopped by the time we reached the village. Lanterns glowed in the "
    "windows, and somewhere a dog was barking at nothing in particular. I had walked this "
    "road a hundred times as a child, yet tonight it felt strange, as if the houses were "
    "quietly waiting for something to happen."
)

log = logging.getLogger("voice-server")


# --- Fish child process -------------------------------------------------------------


class _IoCounters(ctypes.Structure):
    _fields_ = [(name, ctypes.c_ulonglong) for name in ("r", "w", "o", "rb", "wb", "ob")]


class _BasicLimits(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_longlong),
        ("PerJobUserTimeLimit", ctypes.c_longlong),
        ("LimitFlags", ctypes.c_uint32),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", ctypes.c_uint32),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", ctypes.c_uint32),
        ("SchedulingClass", ctypes.c_uint32),
    ]


class _ExtendedLimits(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _BasicLimits),
        ("IoInfo", _IoCounters),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


class KillOnExitJob:
    """A Windows job object that kills its processes when this process exits, however
    it exits, so a Fish process never outlives the server holding 15 GB of GPU memory."""

    def __init__(self) -> None:
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.CreateJobObjectW.restype = ctypes.c_void_p
        k32.SetInformationJobObject.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_uint32,
        ]
        k32.AssignProcessToJobObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        k32.TerminateJobObject.argtypes = [ctypes.c_void_p, ctypes.c_uint]
        self.k32 = k32
        self.job = k32.CreateJobObjectW(None, None)
        info = _ExtendedLimits()
        info.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        # 9: JobObjectExtendedLimitInformation
        if not self.job or not k32.SetInformationJobObject(
            self.job, 9, ctypes.byref(info), ctypes.sizeof(info)
        ):
            raise ctypes.WinError(ctypes.get_last_error())

    def add(self, proc: subprocess.Popen) -> None:
        if not self.k32.AssignProcessToJobObject(self.job, int(proc._handle)):
            raise ctypes.WinError(ctypes.get_last_error())

    def kill_all(self) -> None:
        self.k32.TerminateJobObject(self.job, 1)


class Fish:
    """Fish's API server as a child process: started, health-checked, restarted if it dies."""

    def __init__(self) -> None:
        self.ready = asyncio.Event()
        self.proc: subprocess.Popen | None = None
        self.job = KillOnExitJob() if os.name == "nt" else None

    def command(self) -> list[str]:
        return [
            str(FISH_PYTHON),
            "tools/api_server.py",
            "--listen",
            f"127.0.0.1:{FISH_PORT}",
            "--llama-checkpoint-path",
            str(CHECKPOINT),
            "--decoder-checkpoint-path",
            str(CHECKPOINT / "codec.pth"),
            "--decoder-config-name",
            "modded_dac_vq",
        ]

    async def supervise(self) -> None:
        env = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
        async with httpx.AsyncClient() as client:
            while True:
                started = time.monotonic()
                with open(DATA / "fish.log", "wb") as fish_log:
                    self.proc = subprocess.Popen(
                        self.command(),
                        cwd=FISH_DIR,
                        env=env,
                        stdout=fish_log,
                        stderr=subprocess.STDOUT,
                        # Ctrl+C in this console stops the server, which then stops Fish.
                        creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
                    )
                if self.job:
                    self.job.add(self.proc)
                log.info("Loading Fish S2 Pro (pid %s, log: %s)", self.proc.pid, DATA / "fish.log")
                while self.proc.poll() is None:
                    try:
                        if (await client.get(f"{FISH_URL}/v1/health", timeout=2)).is_success:
                            break
                    except httpx.HTTPError:
                        pass
                    await asyncio.sleep(1)
                if self.proc.poll() is None:
                    log.info("Fish ready after %.1f s", time.monotonic() - started)
                    self.ready.set()
                    while self.proc.poll() is None:
                        await asyncio.sleep(2)
                    self.ready.clear()
                log.error("Fish exited (code %s, see data/fish.log); restarting in 10 s", self.proc.returncode)
                await asyncio.sleep(10)

    def stop(self) -> None:
        if self.job:
            self.job.kill_all()
        elif self.proc:
            self.proc.kill()


fish: Fish
http: httpx.AsyncClient
gpu_lock = asyncio.Lock()  # FIFO: waiters get the GPU in arrival order
waiting = 0


def check_setup() -> None:
    for path in (FISH_PYTHON, FISH_DIR / "tools" / "api_server.py", CHECKPOINT / "codec.pth"):
        if not path.exists():
            raise SystemExit(f"Not found: {path} (set VOICE_FISH_DIR / VOICE_CHECKPOINT)")
    if not shutil.which("ffmpeg"):
        raise SystemExit("ffmpeg is not on PATH (needed to read uploaded clips)")
    try:
        httpx.get(f"{FISH_URL}/v1/health", timeout=1)
    except httpx.HTTPError:
        return
    raise SystemExit(f"Port {FISH_PORT} is already in use (a Fish server left running?)")


@asynccontextmanager
async def lifespan(_: FastAPI):
    global fish, http
    shutil.rmtree(CANDIDATES, ignore_errors=True)
    for folder in (NARRATORS, CANDIDATES):
        folder.mkdir(parents=True, exist_ok=True)
    fish = Fish()
    http = httpx.AsyncClient(timeout=GENERATE_TIMEOUT)
    task = asyncio.create_task(fish.supervise())
    try:
        yield
    finally:
        task.cancel()
        fish.stop()
        await http.aclose()


# --- generation ----------------------------------------------------------------------


def clean(text: str) -> str:
    """Book text as Fish should read it: square brackets would be taken as style
    instructions and <|...|> as control tokens, so neither reaches the model."""
    text = re.sub(r"<\|.*?\|>", " ", text).replace("[", "(").replace("]", ")")
    return " ".join(text.split())


async def generate(
    request: Request, text: str, fmt: str, narrator: dict | None, seed: int | None = None
) -> bytes:
    """One Fish generation, after every earlier request. Skipped if the caller has
    gone away by the time its turn comes (the reader cancels when you skip ahead)."""
    global waiting
    body: dict = {"text": text, "format": fmt, "use_memory_cache": "on"}
    if narrator:
        reference = (NARRATORS / narrator["id"] / "reference.wav").read_bytes()
        body["references"] = [{"audio": reference, "text": narrator["text"]}]
    if seed is not None:
        body["seed"] = seed
    waiting += 1
    try:
        try:
            await asyncio.wait_for(fish.ready.wait(), READY_TIMEOUT)
        except TimeoutError:
            raise HTTPException(503, "The voice model is not ready yet") from None
        async with gpu_lock:
            if await request.is_disconnected():
                log.info("Skipped %d chars: the client went away while queued", len(text))
                raise HTTPException(499, "Client closed the request")
            started = time.monotonic()
            try:
                res = await http.post(
                    f"{FISH_URL}/v1/tts",
                    content=ormsgpack.packb(body),
                    headers={"content-type": "application/msgpack"},
                )
            except httpx.HTTPError as e:
                raise HTTPException(503, f"Voice model unavailable: {e!r}") from None
    finally:
        waiting -= 1
    if not res.is_success:
        # Fish's 4xx is about this text; anything else is worth a retry.
        raise HTTPException(400 if res.status_code < 500 else 502, f"Fish: {res.text[:300]}")
    log.info(
        "Generated %d chars (%s, %s) in %.1f s, %d waiting",
        len(text),
        narrator["id"] if narrator else "no reference",
        fmt,
        time.monotonic() - started,
        waiting,
    )
    return res.content


# --- narrators -----------------------------------------------------------------------

ID = re.compile(r"^[a-z0-9-]{1,48}$")


def narrators() -> list[dict]:
    found = [json.loads(p.read_text("utf-8")) for p in NARRATORS.glob("*/narrator.json")]
    return sorted(found, key=lambda n: n["created"])


def narrator_dir(narrator_id: str) -> Path:
    if not ID.match(narrator_id) or not (NARRATORS / narrator_id / "narrator.json").exists():
        raise HTTPException(404, f"No narrator '{narrator_id}'")
    return NARRATORS / narrator_id


def find_narrator(voice: str | None) -> dict:
    found = narrators()
    if not found:
        raise HTTPException(400, "No narrators yet: create one on the voice server's web page")
    if not voice:
        return found[0]
    for narrator in found:
        if narrator["id"] == voice:
            return narrator
    raise HTTPException(400, f"Unknown voice '{voice}'; available: {[n['id'] for n in found]}")


def wav_seconds(wav: bytes) -> float:
    with wave.open(io.BytesIO(wav)) as w:
        return w.getnframes() / w.getframerate()


def create_narrator(name: str, wav: bytes, text: str, description: str) -> dict:
    name = " ".join(name.split())
    text = clean(text)
    if not name or not text:
        raise HTTPException(400, "A narrator needs a name and the clip's exact transcript")
    base = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40] or "narrator"
    narrator_id, n = base, 1
    while (NARRATORS / narrator_id).exists():
        n += 1
        narrator_id = f"{base}-{n}"
    folder = NARRATORS / narrator_id
    folder.mkdir(parents=True)
    (folder / "reference.wav").write_bytes(wav)
    narrator = {
        "id": narrator_id,
        "name": name,
        "description": description.strip(),
        "text": text,
        "seconds": round(wav_seconds(wav), 1),
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    (folder / "narrator.json").write_text(json.dumps(narrator, indent=2, ensure_ascii=False), "utf-8")
    log.info("Saved narrator %s (%.1f s reference)", narrator_id, narrator["seconds"])
    return narrator


def to_reference_wav(audio: bytes) -> bytes:
    """Any audio ffmpeg reads, as the mono 44.1 kHz 16-bit WAV Fish is given."""
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = Path(tmp) / "upload", Path(tmp) / "reference.wav"
        src.write_bytes(audio)
        done = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(src), "-map_metadata", "-1", "-ac", "1"]
            + ["-ar", "44100", "-c:a", "pcm_s16le", "-fflags", "+bitexact", str(dst)],
            capture_output=True,
        )
        if done.returncode != 0:
            raise HTTPException(400, "Could not read that audio file")
        return dst.read_bytes()


# --- HTTP ----------------------------------------------------------------------------

app = FastAPI(title="Fish voice server", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def auth(authorization: str | None = Header(None)) -> None:
    if API_KEY and not secrets.compare_digest(authorization or "", f"Bearer {API_KEY}"):
        raise HTTPException(401, "Invalid or missing API key")


@app.get("/")
def page() -> FileResponse:
    return FileResponse(HERE / "index.html")


@app.get("/health")
def health() -> dict:
    return {"status": "ready" if fish.ready.is_set() else "loading", "waiting": waiting}


class SpeechRequest(BaseModel):
    input: str
    model: str | None = None
    voice: str | None = None
    response_format: str | None = None
    # Accepted and ignored: with a narrator's reference clip, Fish's style tags were
    # measured to change nothing audible, and a tag can risk being read aloud.
    instructions: str | None = None
    speed: float | None = None


@app.post("/v1/audio/speech", dependencies=[Depends(auth)])
async def speech(req: SpeechRequest, request: Request) -> Response:
    fmt = req.response_format or "mp3"
    if fmt not in FORMATS:
        raise HTTPException(400, f"response_format must be one of {list(FORMATS)}")
    narrator = find_narrator(req.voice)
    text = clean(req.input)
    if not re.search(r"\w", text):
        raise HTTPException(400, "Nothing to speak")
    audio = await generate(request, text, fmt, narrator)
    return Response(audio, media_type=FORMATS[fmt])


@app.get("/v1/audio/voices", dependencies=[Depends(auth)])
def voices() -> dict:
    # "mul": S2 Pro speaks any language, so the reader offers narrators for every book.
    return {"voices": [{"id": n["id"], "name": n["name"], "lang": "mul"} for n in narrators()]}


class CandidateRequest(BaseModel):
    description: str
    text: str | None = None
    seed: int | None = None


@app.post("/api/candidates", dependencies=[Depends(auth)])
async def candidate(req: CandidateRequest, request: Request) -> dict:
    """One clip of a new random voice, steered by the description as a leading tag."""
    description = clean(req.description).strip("() ")
    if not description:
        raise HTTPException(400, "Describe the voice")
    text = clean(req.text or "") or PREVIEW_TEXT
    seed = req.seed if req.seed is not None else secrets.randbelow(2**31)
    wav = await generate(request, f"[{description}] {text}", "wav", None, seed)
    candidate_id = secrets.token_hex(6)
    (CANDIDATES / f"{candidate_id}.wav").write_bytes(wav)
    meta = {"id": candidate_id, "description": description, "text": text, "seed": seed}
    (CANDIDATES / f"{candidate_id}.json").write_text(json.dumps(meta), "utf-8")
    return meta


@app.get("/api/candidates/{candidate_id}/audio", dependencies=[Depends(auth)])
def candidate_audio(candidate_id: str) -> FileResponse:
    path = CANDIDATES / f"{candidate_id}.wav"
    if not ID.match(candidate_id) or not path.exists():
        raise HTTPException(404, "No such candidate (candidates are cleared on restart)")
    return FileResponse(path, media_type="audio/wav")


@app.get("/api/narrators", dependencies=[Depends(auth)])
def list_narrators() -> list[dict]:
    return narrators()


class SaveRequest(BaseModel):
    candidate_id: str
    name: str


@app.post("/api/narrators", dependencies=[Depends(auth)])
def save_candidate(req: SaveRequest) -> dict:
    meta_path = CANDIDATES / f"{req.candidate_id}.json"
    if not ID.match(req.candidate_id) or not meta_path.exists():
        raise HTTPException(404, "No such candidate (candidates are cleared on restart)")
    meta = json.loads(meta_path.read_text("utf-8"))
    wav = (CANDIDATES / f"{req.candidate_id}.wav").read_bytes()
    return create_narrator(req.name, wav, meta["text"], meta["description"])


@app.post("/api/narrators/upload", dependencies=[Depends(auth)])
async def upload_narrator(
    name: str = Form(...),
    text: str = Form(...),
    audio: UploadFile = File(...),
    description: str = Form(""),
) -> dict:
    wav = await asyncio.to_thread(to_reference_wav, await audio.read())
    low, high = REFERENCE_SECONDS
    if not low <= wav_seconds(wav) <= high:
        raise HTTPException(400, f"Use a clip of {low} to {high} seconds (10-20 s works well)")
    return create_narrator(name, wav, text, description)


@app.get("/api/narrators/{narrator_id}/audio", dependencies=[Depends(auth)])
def narrator_audio(narrator_id: str) -> FileResponse:
    return FileResponse(narrator_dir(narrator_id) / "reference.wav", media_type="audio/wav")


@app.delete("/api/narrators/{narrator_id}", dependencies=[Depends(auth)])
def delete_narrator(narrator_id: str) -> dict:
    shutil.rmtree(narrator_dir(narrator_id))
    log.info("Deleted narrator %s", narrator_id)
    return {"deleted": narrator_id}


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    check_setup()
    log.info("Voice server on http://%s:%s (API key %s)", HOST, PORT, "on" if API_KEY else "off")
    uvicorn.run(app, host=HOST, port=PORT, timeout_keep_alive=120)
