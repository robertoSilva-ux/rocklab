#!/usr/bin/env python3
"""F4.5 (spike) — Perfil de timbre da guitarra a partir do stem isolado.

Ideia futura: sugerir timbre (ex.: alto ganho vs. limpo com reverb) e, quem sabe, orientar
escolha de amp/preset no player. Este spike NÃO entra no produto: só mede, nas 3 músicas
reais, o que é estável o bastante para valer um cartão de verdade.

Uso: engine/.venv/bin/python spike/f4_timbre.py [--json saida.json]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import librosa
import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
SONGS = [
    ("One", "WM8bTdBs-cw", "metal / alto ganho (referência: Metallica - One)"),
    ("Little Wing", "35luFxHO5E0", "limpo com reverb / abafado (Hendrix, HALF_DOWN)"),
    ("Simple Man", "Mqfwbf3X8SA", "limpo/leve em live (acústico de palco)"),
]
SR = 22050


def db(x: float) -> float:
    return float(20.0 * np.log10(max(1e-9, x)))


def analyze(path: Path) -> dict:
    y, sr = librosa.load(path, sr=SR, mono=True)
    dur = len(y) / sr
    hop = 512
    frame = 2048
    rms = librosa.feature.rms(y=y, frame_length=frame, hop_length=hop)[0]
    peak = float(np.max(np.abs(y)))
    rms_max = float(np.max(rms)) or 1e-9
    rel_db = 20 * np.log10(np.maximum(rms, 1e-9) / rms_max)
    active = rms[rel_db > -35]
    dyn = float(np.percentile(rel_db[rel_db > -35], 95) - np.percentile(rel_db[rel_db > -35], 10))

    # timbre espectral (só trechos ativos)
    S = np.abs(librosa.stft(y, n_fft=frame, hop_length=hop)) ** 2
    freqs = librosa.fft_frequencies(sr=sr, n_fft=frame)
    act_mask = rel_db > -35
    m = min(S.shape[1], len(act_mask))
    Sa = S[:, :m][:, act_mask[:m]]
    fa = freqs
    total = Sa.sum() + 1e-12
    centroid = float((Sa.sum(axis=1) * fa).sum() / total)
    high_ratio = float(Sa[fa >= 4000].sum() / total)
    mid_ratio = float(Sa[(fa >= 200) & (fa < 4000)].sum() / total)
    low_ratio = float(Sa[fa < 200].sum() / total)
    flat = float(np.mean(librosa.feature.spectral_flatness(S=np.sqrt(Sa))))  # flatness espera amplitude
    rolloff = float(np.mean(librosa.feature.spectral_rolloff(S=np.sqrt(Sa), sr=sr, roll_percent=0.85)))
    bandwidth = float((Sa.sum(axis=1) * np.abs(fa - centroid)).sum() / total)

    # harmônico vs percussivo / ruidoso
    y_h, y_p = librosa.effects.hpss(y)
    harm_ratio = float(np.sum(y_h**2) / (np.sum(y_h**2) + np.sum(y_p**2) + 1e-12))

    # densidade de ataques
    onset_frames = librosa.onset.onset_detect(y=y, sr=sr, hop_length=hop, backtrack=False)
    onsets = librosa.frames_to_time(onset_frames, sr=sr, hop_length=hop)
    active_dur = float(np.sum(rel_db > -35) / (sr / hop))
    onset_rate = float(len(onsets) / max(1.0, active_dur))

    # decaimento (proxy de reverb/sustain): queda em dB/s nos 50–350 ms após cada ataque
    slopes = []
    for t in onsets:
        i0 = int((t + 0.05) * sr / hop)
        i1 = int((t + 0.35) * sr / hop)
        if i1 >= len(rel_db) or i0 < 0:
            continue
        seg = rel_db[i0:i1]
        if seg.max() < -30:
            continue
        tt = np.arange(len(seg)) * hop / sr
        if len(seg) < 4:
            continue
        a, _ = np.polyfit(tt, seg, 1)  # dB/s
        slopes.append(float(a))
    decay_db_s = float(np.median(slopes)) if slopes else 0.0

    # estéreo (30 s do meio): largura e correlação L/R
    sf_info = sf.info(str(path))
    channels = sf_info.channels
    width_db = corr = None
    if channels >= 2:
        mid_t = min(dur / 2, 60.0)
        ys, _ = librosa.load(path, sr=SR, mono=False, offset=mid_t, duration=30.0)
        if ys.ndim == 2 and ys.shape[0] >= 2:
            L, R = ys[0], ys[1]
            mid = 0.5 * (L + R)
            side = 0.5 * (L - R)
            width_db = float(db(np.sqrt(np.mean(side**2)) / (np.sqrt(np.mean(mid**2)) + 1e-9)))
            corr = float(np.corrcoef(L, R)[0, 1])

    # ruído de fundo relativo (p10 do sinal todo)
    floor_db = float(np.percentile(rel_db, 10))

    return {
        "file": str(path.name),
        "durationSec": round(dur, 2),
        "sampleRateHz": sf_info.samplerate,
        "channels": channels,
        "peakDb": round(db(peak), 2),
        "crestFactorDb": round(db(peak) - db(float(np.sqrt(np.mean(y**2)))), 2),
        "activeRmsDbMax": round(db(rms_max), 2),
        "dynamicRangeDb": round(dyn, 2),
        "crestActiveDb": round(db(peak) - db(float(np.mean(active)) if len(active) else 1e-9), 2),
        "spectralCentroidHz": round(centroid, 1),
        "spectralBandwidthHz": round(bandwidth, 1),
        "spectralRolloff85Hz": round(rolloff, 1),
        "spectralFlatness": round(flat, 5),
        "energyLowPct": round(100 * low_ratio, 2),
        "energyMidPct": round(100 * mid_ratio, 2),
        "energyHighPct": round(100 * high_ratio, 2),
        "harmonicRatio": round(harm_ratio, 4),
        "onsetDensityPerSec": round(onset_rate, 3),
        "decaySlopeDbPerSec": round(decay_db_s, 2),
        "stereoWidthDb": None if width_db is None else round(width_db, 2),
        "stereoCorrelationLR": None if corr is None else round(corr, 4),
        "noiseFloorDb": round(floor_db, 2),
    }


def classify(m: dict) -> str:
    """Regra heurística transparente (documentada no relatório) — só para leitura dos números."""
    # Os números das 3 músicas mostraram que o discriminador robusto é o conteúdo >4 kHz
    # (energia relativa + centróide + rolloff). Decaimento e largura estéreo NÃO separaram
    # LW de SM — ficam fora da regra até ter feature melhor (ver docs/spike-timbre.md).
    if m["energyHighPct"] >= 1.0 or m["spectralCentroidHz"] >= 1100:
        return "provável alto ganho / distorção (rico em >4 kHz)"
    return "provável limpo/leve (pouco conteúdo >4 kHz)"


def main() -> int:
    out = []
    for label, key, note in SONGS:
        p = ROOT / "data" / key / "stems" / "guitar.wav"
        if not p.exists():
            print(f"[aviso] sem stem {p}")
            continue
        m = analyze(p)
        m["song"] = label
        m["reference"] = note
        m["heuristic"] = classify(m)
        out.append(m)
    print(json.dumps(out, ensure_ascii=False, indent=2))
    if "--json" in sys.argv:
        dest = Path(sys.argv[sys.argv.index("--json") + 1])
        dest.write_text(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
