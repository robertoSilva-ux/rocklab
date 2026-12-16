"""Etapa `chords`: acordes por compasso a partir dos eventos (+ stem de baixo) → chords.json.

Versão 3 (F1.5): estima o tom (perfis de Krumhansl) e restringe o vocabulário aos acordes dia-
tônicos (tríades + m7 nas menores + 7 dominante no V), com bônus/penalidade do baixo e Viterbi.
"""
from __future__ import annotations

import statistics
from pathlib import Path

from .contract import EngineError, progress
from .util import read_json, write_json

PC = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
LETTERS = ["C", "D", "E", "F", "G", "A", "B"]
NATURAL_PC = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
SHARP_NAMES = {1: "C#", 3: "D#", 6: "F#", 8: "G#", 10: "A#"}
FLAT_NAMES = {1: "Db", 3: "Eb", 6: "Gb", 8: "Ab", 10: "Bb"}
INTERVALS_MAJOR = [0, 2, 4, 5, 7, 9, 11]
INTERVALS_MINOR = [0, 2, 3, 5, 7, 8, 10]


def _prefers_flats(root_pc: int, mode: str) -> bool:
    """Bemóis ou sustenidos pela armadura do tom (relativo maior no caso menor)."""
    rel = (root_pc + 3) % 12 if mode == "minor" else root_pc
    if mode == "minor":
        return rel in (5, 10, 3, 8, 1, 6)  # F, Bb, Eb, Ab, Db, Gb (ex.: Eb menor → Gb maior)
    return rel in (5, 10, 3, 8, 1)          # F, Bb, Eb, Ab, Db


def _key_speller(root_pc: int, mode: str) -> list[str]:
    """Nomes das 12 classes de altura grafados conforme o tom (F2.8).

    F# maior → F# G# A# B C# D# E# (pc 5 vira E#, não F); Eb menor → Eb F Gb Ab Bb Cb Db;
    E menor → E F# G A B C D; cromáticos usam a direção acidental do tom.
    """
    flats = _prefers_flats(root_pc, mode)
    if root_pc in NATURAL_PC.values():
        root_letter = next(L for L, pc in NATURAL_PC.items() if pc == root_pc)
    else:
        root_letter = (FLAT_NAMES if flats else SHARP_NAMES)[root_pc][0]
    idx = LETTERS.index(root_letter)
    intervals = INTERVALS_MINOR if mode == "minor" else INTERVALS_MAJOR
    names: list[str | None] = [None] * 12
    for deg, iv in enumerate(intervals):
        pc = (root_pc + iv) % 12
        letter = LETTERS[(idx + deg) % 7]
        diff = (pc - NATURAL_PC[letter] + 6) % 12 - 6  # acidente mais curto (-2..+2)
        names[pc] = letter + ("#" * diff if diff > 0 else "b" * (-diff))
    fallback = FLAT_NAMES if flats else SHARP_NAMES
    naturals = {0: "C", 2: "D", 4: "E", 5: "F", 7: "G", 9: "A", 11: "B"}
    for pc in range(12):
        if names[pc] is None:
            names[pc] = fallback.get(pc) or naturals[pc]
    return [str(n) for n in names]
QUALITIES = {"": [0, 4, 7], "m": [0, 3, 7], "7": [0, 4, 7, 10], "m7": [0, 3, 7, 10]}
MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
SWITCH_PENALTY = 0.16


def _template(root: int, qual: str) -> list[float]:
    v = [0.0] * 12
    for d in QUALITIES[qual]:
        v[(root + d) % 12] = 1.0
    norm = sum(x * x for x in v) ** 0.5
    return [x / norm for x in v]


def _norm(v: list[float]) -> list[float]:
    s = sum(x * x for x in v) ** 0.5
    return [x / s for x in v] if s > 0 else v


def _corr(a: list[float], b: list[float]) -> float:
    import statistics as st
    ma, mb = st.mean(a), st.mean(b)
    num = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    da = sum((x - ma) ** 2 for x in a) ** 0.5
    db = sum((y - mb) ** 2 for y in b) ** 0.5
    return num / (da * db) if da and db else 0.0


def _estimate_key(chroma: list[float]) -> tuple[int, str, float]:
    """Correlação com perfis maior/menor em todas as rotações → (root, mode, r)."""
    best = (-2.0, 0, "major")
    for mode, prof in (("major", MAJOR_PROFILE), ("minor", MINOR_PROFILE)):
        for root in range(12):
            rotated = [chroma[(root + i) % 12] for i in range(12)]
            r = _corr(rotated, prof)
            if r > best[0]:
                best = (r, root, mode)
    return best[1], best[2], round(best[0], 3)


def _diatonic_states(root: int, mode: str) -> list[tuple[int, str]]:
    """Acordes diatônicos do tom estimado (tríades + m7 nas menores + V7)."""
    if mode == "minor":
        triads = [(0, "m"), (3, ""), (5, "m"), (7, "m"), (8, ""), (10, "")]
        out = [((root + d) % 12, q) for d, q in triads]
        out += [(root % 12, "m7"), ((root + 5) % 12, "m7"), ((root + 7) % 12, "7")]
    else:
        triads = [(0, ""), (2, "m"), (4, "m"), (5, ""), (7, ""), (9, "m")]
        out = [((root + d) % 12, q) for d, q in triads]
        out += [((root + 2) % 12, "m7"), ((root + 9) % 12, "m7"), ((root + 7) % 12, "7")]
    seen, clean = set(), []
    for r, q in out:
        if q in QUALITIES and (r, q) not in seen:
            seen.add((r, q)); clean.append((r, q))
    return clean


def _windows(beats: list[float] | None, bpm: float | None, t_end: float) -> list[tuple[float, float]]:
    wins: list[tuple[float, float]] = []
    if beats and len(beats) >= 8:
        i = 0
        while i + 4 < len(beats):
            a, b = beats[i], beats[i + 4]
            if b > t_end:
                break
            wins.append((a, b))
            i += 4
        if wins:
            return wins
    beat = 60.0 / bpm if bpm else 0.52
    bar = 4 * beat
    t = 0.0
    while t < t_end:
        wins.append((t, min(t + bar, t_end)))
        t += bar
    return wins


def _bass_chroma(bass_path: Path, wins: list[tuple[float, float]]) -> list[list[float]] | None:
    if not bass_path.exists():
        return None
    try:
        import numpy as np
        import librosa
    except Exception:
        return None
    try:
        y, sr = librosa.load(str(bass_path), sr=22050, mono=True)
        hop = 2048
        chroma = librosa.feature.chroma_stft(y=y, sr=sr, n_fft=4096, hop_length=hop)
        times = librosa.frames_to_time(range(chroma.shape[1]), sr=sr, hop_length=hop)
        out = []
        for a, b in wins:
            idx = np.where((times >= a) & (times < b))[0]
            row = chroma[:, idx].mean(axis=1) if len(idx) else np.zeros(12)
            out.append(list(map(float, row)))
        return out
    except Exception:
        return None


def _suggest_tuning(notes: list[dict]) -> tuple[str, str]:
    """Sugere a afinação pelo que cabe nela: nota abaixo de E2 só cabe em meio-tom abaixo (F2.5).
    (O tom sozinho não decide — Little Wing e Simple Man dão F# maior; a diferença é que o Little Wing
    tem notas em Eb2/E2-B1 que em EADGBE caem fora, e o Simple Man não.)"""
    from .arrange import MAX_FRET, TUNINGS
    counts = {}
    for name, open_str in TUNINGS.items():
        lo, hi = min(open_str), max(open_str) + MAX_FRET
        counts[name] = sum(1 for n in notes if lo <= n["midiNote"] <= hi)
    total = max(len(notes), 1)
    gain_hd = counts["HALF_DOWN"] - counts["EADGBE"]
    if counts["DROP_D"] - max(counts["EADGBE"], counts["HALF_DOWN"]) >= max(10, 0.01 * total):
        return "DROP_D", f"DROP_D cabe {counts['DROP_D']} notas vs EADGBE {counts['EADGBE']} / HALF_DOWN {counts['HALF_DOWN']}"
    if gain_hd >= max(5, 0.005 * total):
        return "HALF_DOWN", f"HALF_DOWN cabe {counts['HALF_DOWN']} notas vs EADGBE {counts['EADGBE']} (+{gain_hd})"
    return "EADGBE", f"EADGBE cabe {counts['EADGBE']} notas (HALF_DOWN {counts['HALF_DOWN']})"


def chords(out: Path, force: bool = False) -> dict:
    out = Path(out)
    events = read_json(out / "events.json")
    if not events:
        raise EngineError("MISSING_INPUT", f"sem events.json em {out} — rode transcribe antes")
    chords_path = out / "chords.json"
    if chords_path.exists() and not force:
        progress(100, "chords em cache — pulando")
        old = read_json(chords_path)
        return {"stage": "chords", "cached": True, "bars": len(old.get("bars", []))}

    notes = events["notes"]
    if not notes:
        raise EngineError("MISSING_INPUT", "events.json sem notas")
    beats_info = read_json(out / "beats.json") or {}
    beats = beats_info.get("beats")
    bpm = events.get("bpm") or beats_info.get("bpm")
    t_end = max(n["endTime"] for n in notes)
    wins = _windows(beats, bpm, t_end)
    progress(5, f"acordes: {len(wins)} compassos")

    bass = _bass_chroma(out / "stems" / "bass.wav", wins)
    chromas = []
    for a, b in wins:
        c = [0.0] * 12
        for n in notes:
            if n["endTime"] <= a or n["startTime"] >= b:
                continue
            ov = min(b, n["endTime"]) - max(a, n["startTime"])
            c[n["midiNote"] % 12] += ov * max(n.get("velocity") or 80, 1)
        chromas.append(_norm(c))

    key_root, key_mode, key_r = _estimate_key(_norm([sum(w[i] for w in chromas) for i in range(12)]))
    states = _diatonic_states(key_root, key_mode)
    templates = [_template(r, q) for r, q in states]
    names = _key_speller(key_root, key_mode)
    progress(20, f"tom estimado: {names[key_root]} {key_mode} (r={key_r}); {len(states)} acordes no vocabulário")

    emis: list[list[float]] = []
    for k, (a, b) in enumerate(wins):
        c = chromas[k]
        bc = None
        if bass is not None:
            s = sum(bass[k])
            bc = [x / s for x in bass[k]] if s > 0 else None
        row = []
        for i, (r, q) in enumerate(states):
            t = templates[i]
            sc = sum(x * y for x, y in zip(c, t))
            if bc is not None:
                sc += 0.45 * bc[r] - 0.10 * max(0.0, max(bc) - sum(bc[(r + d) % 12] for d in QUALITIES[q]))
            row.append(sc)
        emis.append(row)

    n_states = len(states)
    dp = [[0.0] * n_states for _ in range(len(wins))]
    back = [[0] * n_states for _ in range(len(wins))]
    dp[0] = emis[0][:]
    for t in range(1, len(wins)):
        prev = dp[t - 1]
        best_prev = max(range(n_states), key=lambda s: prev[s])
        for s in range(n_states):
            stay = prev[s]
            switch = prev[best_prev] - SWITCH_PENALTY
            if stay >= switch:
                dp[t][s] = stay + emis[t][s]; back[t][s] = s
            else:
                dp[t][s] = switch + emis[t][s]; back[t][s] = best_prev
    path = [0] * len(wins)
    path[-1] = max(range(n_states), key=lambda s: dp[-1][s])
    for t in range(len(wins) - 1, 0, -1):
        path[t - 1] = back[t][path[t]]

    bars = []
    for k, (a, b) in enumerate(wins):
        r, q = states[path[k]]
        ranked = sorted(((emis[k][i], i) for i in range(n_states)), reverse=True)
        margin = ranked[0][0] - ranked[1][0]
        bars.append({"measure": k + 1, "startTime": round(a, 3), "endTime": round(b, 3),
                     "beat": 4, "chordName": names[r] + q, "confidence": round(min(1.0, max(margin, 0.0) * 3), 3)})
    suggested, reason = _suggest_tuning(notes)
    obj = {"stage": "chords", "bpm": bpm, "window": "bar", "bassUsed": bass is not None,
           "key": {"root": names[key_root], "mode": key_mode, "correlation": key_r},
           "spelling": "flats" if _prefers_flats(key_root, key_mode) else "sharps",
           "suggestedTuning": suggested, "suggestedTuningReason": reason,
           "vocabulary": [names[r] + q for r, q in states],
           "bars": bars, "progression": " ".join(x["chordName"] for x in bars)}
    write_json(chords_path, obj)
    progress(100, f"chords ok ({len(bars)} compassos)")
    return {"stage": "chords", "cached": False, "bars": len(bars), "bassUsed": bass is not None,
            "key": f"{names[key_root]} {key_mode}", "suggestedTuning": suggested,
            "first8": [x["chordName"] for x in bars[:8]]}
