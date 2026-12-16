"""Utilidades compartilhadas do engine (paths, subprocess, json, ffprobe)."""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

from .contract import EngineError, progress

YT_ID_RES = [
    re.compile(r"(?:youtu\.be/)(?P<id>[A-Za-z0-9_-]{11})"),
    re.compile(r"[?&]v=(?P<id>[A-Za-z0-9_-]{11})"),
    re.compile(r"(?:youtube\.com/(?:embed|shorts|live)/)(?P<id>[A-Za-z0-9_-]{11})"),
]


def venv_bin(name: str) -> str:
    """Binário do venv do engine (irmão do python em execução)."""
    cand = Path(sys.executable).parent / name
    if cand.exists():
        return str(cand)
    found = shutil.which(name)
    if not found:
        raise EngineError("MISSING_TOOL", f"binário não encontrado no venv: {name}")
    return found


def youtube_id(url: str) -> str | None:
    for rx in YT_ID_RES:
        m = rx.search(url)
        if m:
            return m.group("id")
    return None


def song_id_for(source: str) -> str:
    """ID natural do projeto: ID do YouTube ou hash de arquivo local."""
    if re.match(r"https?://", source):
        yid = youtube_id(source)
        if not yid:
            raise EngineError("INVALID_URL", f"não reconheci um vídeo do YouTube em: {source}")
        return yid
    p = Path(source).expanduser()
    if not p.exists():
        raise EngineError("NOT_FOUND", f"arquivo não encontrado: {source}")
    h = hashlib.sha1(str(p.resolve()).encode()).hexdigest()[:8]
    return f"local-{p.stem[:24]}-{h}"


def read_json(path: Path, default=None):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")


def run(cmd: list[str], *, log_path: Path | None = None, env: dict | None = None,
        timeout: int | None = None) -> subprocess.CompletedProcess:
    """Executa sem shell; opcionalmente grava stdout+stderr num log."""
    import os
    e = dict(os.environ)
    if env:
        e.update(env)
    r = subprocess.run(cmd, capture_output=True, text=True, env=e, timeout=timeout)
    if log_path is not None:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        log_path.write_text(f"$ {' '.join(cmd)}\n--- exit {r.returncode} ---\n{r.stdout}\n{r.stderr}",
                            encoding="utf-8")
    return r


def ffprobe_duration(path: Path) -> float:
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                        "-of", "default=nw=1:nk=1", str(path)], capture_output=True, text=True)
    if r.returncode != 0:
        raise EngineError("FFPROBE_FAILED", f"ffprobe falhou em {path}: {r.stderr.strip()[:300]}")
    return float(r.stdout.strip())


def ensure_dir(p: Path) -> Path:
    p.mkdir(parents=True, exist_ok=True)
    return p


def step_done(pct: float, msg: str) -> None:
    progress(pct, msg)


class VramMonitor:
    """Amostra `nvidia-smi --query-gpu=memory.used` a cada 1 s em thread (pico em MB)."""
    def __init__(self):
        self.peak = None
        self._stop = False
        self._t = None

    def _loop(self):
        import subprocess, time
        while not self._stop:
            try:
                out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                                     capture_output=True, text=True, timeout=5).stdout.split()
                if out:
                    v = int(float(out[0]))
                    self.peak = v if self.peak is None else max(self.peak, v)
            except Exception:
                pass
            time.sleep(1)

    def __enter__(self):
        import threading
        self._t = threading.Thread(target=self._loop, daemon=True)
        self._t.start()
        return self

    def __exit__(self, *exc):
        self._stop = True
