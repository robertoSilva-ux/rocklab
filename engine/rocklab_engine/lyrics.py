"""Etapa `lyrics`: LRCLIB (nível 1) → letra colada + alinhamento forçado MMS_FA (nível 2) → ASR (nível 3, opcional).

Sem rede/letra: a etapa NÃO derruba o pipeline — devolve {"source": "none", "reason": ...}.
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from .contract import EngineError, progress
from .util import read_json, write_json

UA = "RockLab/0.1 (personal study tool; https://github.com/robertoSilva-ux/rocklab)"
LRCLIB = "https://lrclib.net"


def _http_json(url: str, timeout: int = 20):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


# --------------------------------------------------------------------------- LRCLIB (nível 1)

def _clean_track(title: str, channel: str | None) -> tuple[str, str]:
    t = re.sub(r"\((?:official|lyric|live|audio|video|hd|remaster)[^)]*\)", "", title or "", flags=re.I)
    t = re.sub(r"\[[^\]]*\]", "", t)
    t = re.sub(r"\s*[-–]\s*(official.*|lyrics?|audio|video|live.*)$", "", t, flags=re.I).strip()
    artist = channel or ""
    if not artist and ":" in t:
        left, right = t.split(":", 1)
        artist, t = left.strip(), right.strip()
    elif ":" in t and artist and t.lower().startswith(artist.lower()):
        t = t.split(":", 1)[1].strip()
    t = re.sub(r"^[^-–]+\s[-–]\s*", "", t).strip() if not t else t
    return t.strip(), artist.strip()


def _lrclib_candidates(track: str, artist: str) -> list[dict]:
    out: list[dict] = []
    attempts = []
    if track and artist:
        attempts.append({"track_name": track, "artist_name": artist})
        attempts.append({"q": f"{track} {artist}"})
    elif track:
        attempts.append({"q": track})
    for params in attempts:
        url = f"{LRCLIB}/api/search?" + urllib.parse.urlencode(params)
        try:
            data = _http_json(url)
        except (urllib.error.URLError, TimeoutError, ValueError) as e:
            raise EngineError("LRCLIB_UNREACHABLE", f"falha ao consultar LRCLIB: {e}")
        if isinstance(data, list) and data:
            out = data
            break
    return out


def _lrc_to_lines(lrc: str) -> list[dict]:
    entries: list[tuple[float, str]] = []
    for raw in lrc.splitlines():
        for m in re.finditer(r"\[(\d{1,3}):(\d{1,2})(?:\.(\d{1,3}))?\]", raw):
            mm, ss, frac = int(m.group(1)), int(m.group(2)), m.group(3) or "0"
            ts = mm * 60 + ss + int(frac) / (10 ** len(frac))
            text = re.sub(r"\[.*?\]", "", raw).strip()
            entries.append((round(ts, 3), text))
    entries.sort(key=lambda e: e[0])
    lines = []
    for i, (ts, text) in enumerate(entries):
        nxt = entries[i + 1][0] if i + 1 < len(entries) else None
        if text:
            lines.append({"startTime": ts, "endTime": nxt, "text": text, "source": "lrclib"})
    # completa endTime com a próxima linha (mesmo se havia gap instrumental)
    for i, ln in enumerate(lines):
        nxt = lines[i + 1]["startTime"] if i + 1 < len(lines) else None
        if ln["endTime"] is None:
            ln["endTime"] = nxt if nxt is not None else ln["startTime"] + 5.0
    return lines


def _lyricsfile_to_lines(yaml_text: str) -> list[dict] | None:
    # lyricsfile: "lines:\n- text: ...\n  start_ms: 106060\n  end_ms: 110000"
    blocks = re.findall(r"- text: '?(.*?)'?\n\s+start_ms: (\d+)\n\s+end_ms: (\d+)", yaml_text)
    if not blocks:
        # tenta com aspas duplas
        blocks = re.findall(r'- text: "(.*?)"\n\s+start_ms: (\d+)\n\s+end_ms: (\d+)', yaml_text)
    lines = []
    for text, a, b in blocks:
        if text.strip():
            lines.append({"startTime": round(int(a) / 1000, 3), "endTime": round(int(b) / 1000, 3),
                          "text": text.strip(), "source": "lrclib"})
    return lines or None


# --------------------------------------------------------------------------- MMS_FA (nível 2)

def _forced_align(vocals_wav: Path, lines_text: list[str]) -> list[dict]:
    """Alinhamento forçado (CTC) de linhas de letra no stem de voz via torchaudio MMS_FA."""
    import torch
    import torch.nn.functional as F
    import torchaudio

    bundle = torchaudio.pipelines.MMS_FA
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = bundle.get_model(with_star=True).to(device).eval()
    dictionary = bundle.get_dict()
    sep = "*" if "*" in dictionary else None

    # tokeniza: cada letra vira um token; separador opcional entre palavras
    token_ids: list[int] = []
    word_ranges: list[tuple[int, int, int, int]] = []  # (line_idx, word_idx, tok_start, tok_end)
    for li, line in enumerate(lines_text):
        for wi, word in enumerate(re.findall(r"[a-zA-Z']+", line.lower())):
            chars = [c for c in word if c in dictionary]
            if not chars:
                continue
            start = len(token_ids)
            token_ids.extend(dictionary[c] for c in chars)
            word_ranges.append((li, wi, start, len(token_ids) - 1))
            if sep is not None:
                token_ids.append(dictionary[sep])

    # torchaudio 2.11 usa torchcodec para decodificar; para WAV usamos soundfile direto
    import soundfile as sf
    data, sr = sf.read(str(vocals_wav), dtype="float32", always_2d=True)
    wav = torch.from_numpy(data.mean(axis=1)).unsqueeze(0)  # (1, n)
    if sr != bundle.sample_rate:
        wav = torchaudio.functional.resample(wav, sr, bundle.sample_rate)
    progress(35, "alinhamento forçado: inferência do MMS_FA (em blocos de 30 s — 6 GB de VRAM)")
    # áudio longo não cabe inteiro na GPU (24 camadas, 1024 dim): emite em blocos de 30 s (900 × 320 am.)
    chunk = 16000 * 30
    emis = []
    with torch.inference_mode():
        for i in range(0, wav.shape[1], chunk):
            e, _ = model(wav[:, i:i + chunk].to(device))
            emis.append(e.cpu())
            if device == "cuda":
                torch.cuda.empty_cache()
    emission = torch.cat(emis, dim=1)
    log_probs = F.log_softmax(emission, dim=-1)                # (1, T, C)
    T = log_probs.shape[1]
    frame_s = wav.shape[1] / bundle.sample_rate / T            # segundos por frame

    # ---- CTC Viterbi próprio (simples e determinístico): estados = blank, token, blank, ...
    # (o forced_align do torchaudio devolve rótulos por frame e não permite separar tokens repetidos)
    import numpy as np
    lp = log_probs[0].numpy().astype(np.float32)                # (T, C)
    U = len(token_ids)
    S = 2 * U + 1
    state_token = np.zeros(S, dtype=np.int32)                    # rótulo emitido por estado (0 = blank)
    state_token[1::2] = token_ids
    emit = lp[:, state_token]                                   # (T, S)
    NEG = np.float32(-1e30)
    dp = np.full(S, NEG, dtype=np.float32)
    dp[0] = emit[0, 0]
    if S > 1:
        dp[1] = emit[0, 1]
    back = np.zeros((T, S), dtype=np.int8)                      # 0=fique, 1=estado-1, 2=estado-2
    allow2 = np.zeros(S, dtype=bool)
    allow2[3::2] = state_token[3::2] != state_token[1:-2:2]     # repetição exige blank entre tokens
    for t in range(1, T):
        stay = dp
        prev1 = np.empty(S, dtype=np.float32); prev1[0] = NEG; prev1[1:] = dp[:-1]
        prev2 = np.full(S, NEG, dtype=np.float32); prev2[2:] = dp[:-2]
        use2 = allow2 & (prev2 > prev1)
        best = np.where(use2, prev2, np.maximum(stay, prev1))
        choice = np.where(use2, 2, np.where(prev1 > stay, 1, 0)).astype(np.int8)
        dp = best + emit[t]
        back[t] = choice
    s_end = max(S - 1, S - 2) if S > 1 else 0
    if S > 1 and dp[S - 2] > dp[S - 1]:
        s_end = S - 2
    path = np.empty(T, dtype=np.int32)
    st = s_end
    for t in range(T - 1, -1, -1):
        path[t] = st
        if t > 0:
            c = back[t, st]
            st = st - c if c > 0 else st

    # tempos por token (estado 2*i+1)
    tok_time: dict[int, list[int]] = {}
    for t in range(T):
        s = int(path[t])
        if s % 2 == 1:
            j = (s - 1) // 2
            lo_hi = tok_time.get(j)
            if lo_hi is None:
                tok_time[j] = [t, t]
            else:
                lo_hi[1] = t

    # palavras → tempos
    lines = [{"text": txt, "startTime": None, "endTime": None, "source": "aligned"} for txt in lines_text]
    for li, wi, a, b in word_ranges:
        if a not in tok_time or b not in tok_time:
            continue
        s = tok_time[a][0] * frame_s
        e = (tok_time[b][1] + 1) * frame_s
        ln = lines[li]
        ln["startTime"] = round(min(ln["startTime"], s), 3) if ln["startTime"] is not None else round(s, 3)
        ln["endTime"] = round(max(ln["endTime"], e), 3) if ln["endTime"] is not None else round(e, 3)
    out = []
    prev_end = 0.0
    for ln in lines:
        if ln["startTime"] is None:
            continue
        if ln["startTime"] < prev_end:
            ln["startTime"] = round(prev_end + 0.01, 3)
        ln["endTime"] = max(ln["endTime"], ln["startTime"] + 0.2)
        prev_end = ln["endTime"]
        out.append(ln)
    return out


# --------------------------------------------------------------------------- etapa

def lyrics(out: Path, force: bool = False, lrclib_id: int | None = None,
           duration_tolerance: float = 2.0, try_align: bool = True) -> dict:
    out = Path(out)
    target = out / "lyrics.json"
    if target.exists() and not force:
        progress(100, "lyrics em cache — pulando")
        old = read_json(target)
        return {"stage": "lyrics", "cached": True, "source": old.get("source"),
                "lines": len(old.get("lines", []))}

    meta = read_json(out / "meta.json") or {}
    events = read_json(out / "events.json") or {}
    duration = float(meta.get("durationSec") or 0.0)
    if not duration and (out / "mix.wav").exists():
        try:
            from .util import ffprobe_duration
            duration = round(ffprobe_duration(out / "mix.wav"), 3)
        except Exception:
            duration = 0.0
    track, artist = _clean_track(meta.get("title") or "", meta.get("channel"))
    result: dict = {"stage": "lyrics", "source": "none", "reason": None, "matched": None,
                    "lines": [], "lrcPath": None, "track": track, "artist": artist}

    # ----- nível 1: LRCLIB
    try:
        cands = []
        if lrclib_id:
            cands = [_http_json(f"{LRCLIB}/api/get/{lrclib_id}")]
        else:
            cands = _lrclib_candidates(track, artist)
        synced = [c for c in cands if c.get("syncedLyrics") or c.get("lyricsfile")]
        if duration:
            synced.sort(key=lambda c: abs(float(c.get("duration") or 0) - duration))
        best = synced[0] if synced else None
        if best is not None:
            diff = abs(float(best.get("duration") or 0) - duration) if duration else 0.0
            if lrclib_id or diff <= duration_tolerance:
                progress(50, f"LRCLIB: casou '{best.get('trackName')}' ({best.get('duration')}s, Δ={diff:.2f}s)")
                lines = None
                if best.get("lyricsfile"):
                    lines = _lyricsfile_to_lines(best["lyricsfile"])
                if not lines and best.get("syncedLyrics"):
                    lines = _lrc_to_lines(best["syncedLyrics"])
                if lines:
                    result.update({"source": "lrclib", "lines": lines})
                    if best.get("syncedLyrics"):
                        lrc_path = out / "lyrics.lrc"
                        lrc_path.write_text(best["syncedLyrics"], encoding="utf-8")
                        result["lrcPath"] = lrc_path.name
                    result["matched"] = {k: best.get(k) for k in
                                         ("id", "trackName", "artistName", "albumName", "duration",
                                          "hasWordSync")}
                    result["matched"]["durationDiff"] = round(diff, 3)
                    write_json(target, result)
                    progress(100, f"lyrics ok (lrclib, {len(lines)} linhas)")
                    return {"stage": "lyrics", "cached": False, "source": "lrclib", "lines": len(lines)}
            result["reason"] = (f"LRCLIB sem letra sincronizada com duração ±{duration_tolerance}s "
                                f"(melhor Δ={diff:.1f}s, id={best.get('id')}); "
                                f"use --lrclib-id para forçar")
            result["candidates"] = [{"id": c.get("id"), "trackName": c.get("trackName"),
                                     "artistName": c.get("artistName"), "duration": c.get("duration")}
                                    for c in (synced[:5] or cands[:5])]
        else:
            result["reason"] = "LRCLIB não retornou letra sincronizada para a busca"
    except EngineError as e:
        result["reason"] = f"{e.code}: {e.message}"

    # ----- nível 2: letra colada (lyrics.txt) + alinhamento forçado no stem de voz
    txt_file = out / "lyrics.txt"
    if txt_file.exists() and try_align:
        raw = [l.strip() for l in txt_file.read_text(encoding="utf-8").splitlines()]
        text_lines = [l for l in raw if l]
        vocals = out / "stems" / "vocals.wav"
        if not vocals.exists():
            result["reason"] = (result.get("reason") or "") + " | letra colada existe, mas sem vocals.wav"
        else:
            try:
                progress(20, f"alinhamento forçado de {len(text_lines)} linhas no vocals.wav")
                lines = _forced_align(vocals, text_lines)
                result.update({"source": "aligned", "lines": lines})
                write_json(target, result)
                progress(100, f"lyrics ok (aligned, {len(lines)} linhas)")
                return {"stage": "lyrics", "cached": False, "source": "aligned", "lines": len(lines)}
            except Exception as e:  # alinhador é best-effort
                result["reason"] = (result.get("reason") or "") + f" | alinhamento falhou: {type(e).__name__}: {e}"

    # ----- nível 3: ASR (não implementado na F1)
    if not result["reason"]:
        result["reason"] = "sem letra sincronizada; forneça lyrics.txt para alinhamento forçado"
    write_json(target, result)
    progress(100, "lyrics: nenhuma fonte aplicável (etapa não falha)")
    return {"stage": "lyrics", "cached": False, "source": "none", "lines": 0,
            "reason": result.get("reason")}
