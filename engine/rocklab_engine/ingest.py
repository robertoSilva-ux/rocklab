"""Etapa `import`: YouTube (yt-dlp) ou arquivo local → video.mp4 + mix.wav + meta.json."""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

from .contract import EngineError, progress
from .util import (ensure_dir, ffprobe_duration, read_json, run, venv_bin, write_json, youtube_id)

# Seleção de formato em cascata (o 403 do YouTube hoje pega os formatos av01/vp9/HLS;
# avc1 (mp4) + m4a por https é o caminho estável — medido em 16/12/2026).
FORMAT_CANDIDATES = [
    "bv*[height<=1080][ext=mp4][vcodec^=avc1][protocol^=http]+ba[ext=m4a][protocol^=http]"
    "/bv*[height<=1080][ext=mp4][protocol^=http]+ba[ext=m4a][protocol^=http]"
    "/b[ext=mp4][height<=1080][protocol^=http]/b[protocol^=http]/b",
    "bv*[height<=1080][protocol^=http]+ba[protocol^=http]/b[protocol^=http]/b",
    "18/b",
]

_ERR_MAP = [
    (r"confirm you.?re not a bot|Sign in to confirm", "BOT_CHECK"),
    (r"Video unavailable", "VIDEO_UNAVAILABLE"),
    (r"Private video", "PRIVATE_VIDEO"),
    (r"members-only|Join this channel", "MEMBERS_ONLY"),
    (r"age.restricted|confirm your age", "AGE_RESTRICTED"),
    (r"HTTP Error 403|403: Forbidden", "BOT_CHECK"),
    (r"Unsupported URL|Invalid URL", "INVALID_URL"),
]


def _map_ytdlp_error(stderr: str) -> EngineError:
    for pat, code in _ERR_MAP:
        if re.search(pat, stderr, re.I):
            msg = re.search(r"ERROR:\s*(.+)", stderr)
            return EngineError(code, msg.group(1).strip() if msg else code, {"raw": stderr[-500:]})
    return EngineError("DOWNLOAD_FAILED", "yt-dlp falhou", {"raw": stderr[-800:]})


def _clean(value) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _ensure_video_mute(out: Path, video: Path) -> Path | None:
    """F3.1: `video_mute.mp4` = vídeo sem faixa de áudio (remux -an, cópia, ~0,1 s) para o player.

    O <video> do player é mudo; manter a faixa de áudio e mexer em playbackRate (correção fina de
    sincronia) faz o Chromium reconfigurar o resampler e o vídeo perder tempo (medido: 0,964× num
    arquivo com áudio vs. 1,045× no mesmo arquivo sem áudio sob oscilação de rate)."""
    mute = out / "video_mute.mp4"
    if mute.exists() and mute.stat().st_size > 0:
        return mute
    if not video.exists():
        return None
    r = run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(video), "-an",
             "-c:v", "copy", "-movflags", "+faststart", str(mute)],
            log_path=out / "logs" / "ffmpeg-mute.log")
    if r.returncode != 0 or not mute.exists():
        mute.unlink(missing_ok=True)
        return None
    return mute


def import_source(source: str, out: Path, force: bool = False) -> dict:
    out = ensure_dir(Path(out))
    meta_path, mix, video = out / "meta.json", out / "mix.wav", out / "video.mp4"
    meta = read_json(meta_path)

    if not force and meta_path.exists() and mix.exists() and video.exists():
        # auto-reparo: dirs antigos sem video_mute.mp4 (F3.1) ganham o remux -an
        _ensure_video_mute(out, video)
        progress(100, "import em cache — pulando")
        return {"stage": "import", "cached": True, "meta": meta, "out": str(out)}

    if re.match(r"https?://", source):
        yid = youtube_id(source)
        if not yid:
            raise EngineError("INVALID_URL", f"não reconheci um vídeo do YouTube em: {source}")

        progress(5, "yt-dlp: baixando vídeo (melhor <= 1080p)")
        ytdlp = venv_bin("yt-dlp")
        last_err: EngineError | None = None
        for attempt, fmt in enumerate(FORMAT_CANDIDATES, 1):
            for f in out.glob("video.*"):  # limpa restos de tentativa anterior
                if f.name not in ("video.info.json", "video.jpg"):
                    f.unlink(missing_ok=True)
            cmd = [ytdlp, "-f", fmt, "--merge-output-format", "mp4", "--no-playlist",
                   "-o", str(out / "video.%(ext)s"), "--write-info-json",
                   "--write-thumbnail", "--convert-thumbnails", "jpg", "--no-progress",
                   "--no-warnings", source]
            r = run(cmd, log_path=out / "logs" / f"yt-dlp-{attempt}.log")
            if r.returncode == 0 and video.exists():
                last_err = None
                break
            last_err = _map_ytdlp_error(r.stderr or "")
            progress(10, f"yt-dlp tentativa {attempt} falhou ({last_err.code}) — tentando formato mais simples")
        if last_err is not None or not video.exists():
            raise (last_err or EngineError("DOWNLOAD_FAILED", "yt-dlp terminou sem video.mp4"))
        info = read_json(out / "video.info.json", {}) or {}
        meta = {
            "id": yid, "sourceType": "youtube", "sourceUrl": source,
            "title": _clean(info.get("title")), "channel": _clean(info.get("channel") or info.get("uploader")),
            "uploadDate": info.get("upload_date"),
            "durationSec": float(info.get("duration") or 0),
            "thumbnail": "video.jpg" if (out / "video.jpg").exists() else None,
            "webpageUrl": info.get("webpage_url"),
        }
        (out / "video.info.json").unlink(missing_ok=True)
    else:
        src = Path(source).expanduser()
        if not src.exists():
            raise EngineError("NOT_FOUND", f"arquivo não encontrado: {source}")
        progress(5, "fonte local: preparando video.mp4")
        if src.suffix.lower() == ".mp4":
            shutil.copy2(src, video)
        else:
            r = run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(src),
                     "-c:v", "copy", "-c:a", "aac", str(video)], log_path=out / "logs" / "ffmpeg-copy.log")
            if r.returncode != 0 or not video.exists():
                r = run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(src),
                         str(video)], log_path=out / "logs" / "ffmpeg-transcode.log")
                if r.returncode != 0:
                    raise EngineError("INGEST_FAILED", "não consegui preparar video.mp4 a partir do arquivo")
        meta = {"id": out.name, "sourceType": "file", "sourceUrl": str(src),
                "title": _clean(src.stem), "channel": None, "uploadDate": None,
                "durationSec": float(ffprobe_duration(video)), "thumbnail": None}

    _ensure_video_mute(out, video)
    write_json(meta_path, meta)
    progress(50, "ffmpeg: extraindo mix.wav (44.1 kHz, estéreo, loudnorm -16 LUFS)")
    r = run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(video), "-vn",
             "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "44100", "-ac", "2",
             "-c:a", "pcm_s16le", str(mix)], log_path=out / "logs" / "ffmpeg-wav.log")
    if r.returncode != 0 or not mix.exists():
        raise EngineError("INGEST_FAILED", f"ffmpeg falhou ao extrair mix.wav: {r.stderr.strip()[:300]}")

    meta["durationSec"] = round(ffprobe_duration(mix), 3)
    meta["files"] = {"video": "video.mp4", "videoMute": ("video_mute.mp4" if (out / "video_mute.mp4").exists() else None),
                     "mix": "mix.wav", "thumbnail": meta.get("thumbnail")}
    write_json(meta_path, meta)
    progress(100, "import ok")
    return {"stage": "import", "cached": False, "meta": meta, "out": str(out)}
