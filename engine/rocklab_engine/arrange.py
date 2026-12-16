"""Etapa `arrange`: quantização à grade + Viterbi de digitação (corda/casa) → tab.alphatex + tab.json.

Custos (ADR-04): w1·|Δcasa| + w2·Δcorda + w3·corda solta + w4·corda grave; acordes exigem cordas
distintas e abertura de mão (span) limitada.
"""
from __future__ import annotations

import itertools
import statistics
from pathlib import Path

from .contract import EngineError, progress
from .util import read_json, write_json

TUNINGS = {
    "EADGBE": [40, 45, 50, 55, 59, 64],      # E2 A2 D3 G3 B3 E4 (low→high)
    "HALF_DOWN": [39, 44, 49, 54, 58, 63],   # Eb Ab Db Gb Bb Eb
    "DROP_D": [38, 45, 50, 55, 59, 64],      # D2 A2 D3 G3 B3 E4
}
TUNING_ALPHATEX = {
    "EADGBE": "E4 B3 G3 D3 A2 E2",
    "HALF_DOWN": "Eb4 Bb3 Gb3 Db3 Ab2 Eb2",
    "DROP_D": "E4 B3 G3 D3 A2 D2",
}
W1, W2, W3, W4 = 1.0, 0.8, 0.6, 0.4
MAX_FRET = 22
MAX_STATES = 160


def _grid(beats: list[float] | None, bpm: float | None, t_end: float, sub: int = 4,
          beats_per_bar: int = 4) -> tuple[list[float], float]:
    """Grade de subdivisões (16avos) + tamanho do passo; devolve (grid_times, step)."""
    grid: list[float] = []
    steps: list[float] = []
    if beats and len(beats) >= 2:
        for a, b in zip(beats, beats[1:]):
            step = (b - a) / sub
            if step <= 0:
                continue
            for k in range(sub):
                grid.append(round(a + k * step, 4)); steps.append(step)
        grid.append(round(beats[-1], 4)); steps.append(steps[-1] if steps else 0.125)
    else:
        step = (60.0 / (bpm or 110)) / sub
        t = 0.0
        while t < t_end:
            grid.append(round(t, 4)); steps.append(step); t += step
    step_med = statistics.median(steps) if steps else 0.125
    return grid, step_med


def _group_notes(notes: list[dict], tol: float = 0.045) -> list[dict]:
    notes = sorted(notes, key=lambda n: n["startTime"])
    groups: list[dict] = []
    for n in notes:
        if groups and n["startTime"] - groups[-1]["startTime"] <= tol:
            groups[-1]["notes"].append(n)
        else:
            groups.append({"startTime": n["startTime"], "notes": [n]})
    return groups


def _candidates(midi: int, tuning: list[int], capo: int) -> list[tuple[int, int]]:
    out = []
    for s, open_midi in enumerate(tuning):
        fret = midi - (open_midi + capo)
        if 0 <= fret <= MAX_FRET:
            out.append((s, fret))
    return out


def _group_states(gnotes: list[dict], tuning: list[int], capo: int) -> list[tuple]:
    """Estados (tuplas de (midi, string, fret)) coerentes para um ataque; ordenados por menor custo interno."""
    per_note = []
    for n in gnotes:
        cands = _candidates(n["midiNote"], tuning, capo)
        if not cands:
            cands = [(0, 0)]  # nota fora do range da afinação: fallback marcado
        per_note.append(cands)
    states = []
    seen = set()
    for combo in itertools.product(*per_note):
        strings = [c[0] for c in combo]
        if len(set(strings)) != len(strings):
            continue
        frets = [c[1] for c in combo]
        fretted = [f for f in frets if f > 0]
        span = (max(fretted) - min(fretted)) if fretted else 0
        if span > 5:
            continue
        key = tuple(sorted(combo))
        if key in seen:
            continue
        seen.add(key)
        opens = sum(1 for f in frets if f == 0)
        low = sum(max(0, 2 - s) for s in strings)  # cordas graves (índices 0,1) com peso
        internal = 0.4 * max(0, span - 4) + W3 * opens * 0.5 + W4 * low * 0.5
        states.append((internal, tuple((gn["midiNote"], s, f) for gn, (s, f) in zip(gnotes, combo))))
    states.sort(key=lambda x: x[0])
    states = states[:MAX_STATES]
    if not states:
        # sem estado válido: encaixa cada nota na corda mais aguda disponível (tab "suja", mas não quebra)
        fallback = tuple((gn["midiNote"], 0, 0) for gn in gnotes)
        states = [(0.0, fallback)]
    return states


def _trans_cost(a: tuple, b: tuple) -> float:
    fa = statistics.mean(s[2] for s in a)
    fb = statistics.mean(s[2] for s in b)
    sa = statistics.mean(s[1] for s in a)
    sb = statistics.mean(s[1] for s in b)
    cost = W1 * abs(fb - fa) + W2 * abs(sb - sa)
    # penalidades do estado de destino
    opens = sum(1 for s in b if s[2] == 0)
    low = sum(max(0, 2 - s[1]) for s in b)
    return cost + W3 * opens * 0.5 + W4 * low * 0.5


def _viterbi(groups_states: list[list[tuple]]) -> list[tuple]:
    n = len(groups_states)
    dp = [[s[0] for s in groups_states[0]]]
    back: list[list[int]] = [[-1] * len(groups_states[0])]
    for i in range(1, n):
        prev_states, cur_states = groups_states[i - 1], groups_states[i]
        prev_dp = dp[-1]
        cur_dp, cur_back = [], []
        for internal_c, state in cur_states:
            best_j, best_v = 0, float("inf")
            for j, pstate in enumerate(prev_states):
                v = prev_dp[j] + _trans_cost(pstate[1], state)
                if v < best_v:
                    best_j, best_v = j, v
            cur_dp.append(best_v + internal_c)
            cur_back.append(best_j)
        dp.append(cur_dp); back.append(cur_back)
    idx = min(range(len(dp[-1])), key=lambda k: dp[-1][k])
    path = [idx]
    for i in range(n - 1, 0, -1):
        idx = back[i][idx]; path.append(idx)
    path.reverse()
    return [groups_states[i][path[i]][1] for i in range(n)]


def arrange(out: Path, tuning: str = "auto", capo: int = 0, time_signature: str = "4/4",
            force: bool = False, title: str | None = None, artist: str | None = None,
            instrument: str = "Guitar", bar_offset_beats: int = 0) -> dict:
    out = Path(out)
    events = read_json(out / "events.json")
    if not events:
        raise EngineError("MISSING_INPUT", f"sem events.json em {out} — rode transcribe antes")
    tuning_key = str(tuning).upper()
    if tuning_key == "AUTO":
        chords_info = read_json(out / "chords.json") or {}
        tuning_key = str(chords_info.get("suggestedTuning") or "EADGBE").upper()
        if tuning_key not in TUNINGS:
            tuning_key = "EADGBE"
        progress(4, f"afinação sugerida pelo chords.json: {tuning_key}")
    if tuning_key not in TUNINGS:
        raise EngineError("UNKNOWN_TUNING", f"afinação desconhecida: {tuning} (use auto, {', '.join(TUNINGS)})")
    if not 0 <= int(bar_offset_beats) <= 3:
        raise EngineError("BAD_ARGUMENT", "bar_offset_beats deve estar entre 0 e 3")
    open_str = TUNINGS[tuning_key]
    beats_info = read_json(out / "beats.json") or {}
    beats = beats_info.get("beats")
    bpm = events.get("bpm") or beats_info.get("bpmFiltered") or beats_info.get("bpm") or 110
    notes = events["notes"]
    if not notes:
        raise EngineError("MISSING_INPUT", "events.json sem notas")
    t_end = max(n["endTime"] for n in notes)
    num, den = (int(x) for x in time_signature.split("/"))
    beats_per_bar = num
    sub = 4  # 16avos
    progress(5, "arrange: grade rítmica")
    grid, step = _grid(beats, bpm, t_end, sub=sub, beats_per_bar=beats_per_bar)
    if bar_offset_beats:
        skip = int(bar_offset_beats) * sub
        if skip >= len(grid) - 1:
            raise EngineError("BAD_ARGUMENT", f"bar_offset_beats={bar_offset_beats} maior que a grade")
        grid = grid[skip:]
        progress(6, f"compasso 1 deslocado em {bar_offset_beats} tempo(s) (novo âncora {grid[0]:.3f}s)")

    # notas fora do range da afinação (ex.: vazamento do baixo, erro de oitava) são descartadas
    low = min(open_str) + capo
    high = max(open_str) + capo + MAX_FRET
    in_range = [n for n in notes if low <= n["midiNote"] <= high]
    dropped = len(notes) - len(in_range)
    if dropped:
        progress(8, f"arrange: {dropped} notas fora do range da afinação ({low}–{high}) descartadas")
    # ataque → slot na grade
    groups = _group_notes([{"startTime": n["startTime"], "endTime": n["endTime"],
                           "midiNote": n["midiNote"], "confidence": n.get("confidence")}
                          for n in in_range])
    import bisect
    for g in groups:
        i = bisect.bisect_left(grid, g["startTime"])
        cand = [j for j in (i - 1, i) if 0 <= j < len(grid)]
        slot = min(cand, key=lambda j: abs(grid[j] - g["startTime"]))
        g["slot"] = slot
        g["startTimeQ"] = grid[slot]
        g["durSlots"] = max(1, round((g["notes"][0]["endTime"] - g["notes"][0]["startTime"]) / step))
    # junta grupos no mesmo slot
    by_slot: dict[int, dict] = {}
    for g in groups:
        if g["slot"] in by_slot:
            by_slot[g["slot"]]["notes"].extend(g["notes"])
        else:
            by_slot[g["slot"]] = g

    progress(40, f"arrange: Viterbi de digitação ({len(by_slot)} ataques)")
    slots_sorted = sorted(by_slot)
    states_per_group = [_group_states(by_slot[s]["notes"], open_str, capo) for s in slots_sorted]
    if slots_sorted:
        choices = _viterbi(states_per_group)
    else:
        choices = []

    n_strings = len(open_str)
    tab_notes = []
    for slot, choice in zip(slots_sorted, choices):
        g = by_slot[slot]
        for (midi, s, fret) in choice:
            conf = next((n.get("confidence") for n in g["notes"] if n["midiNote"] == midi), None)
            tab_notes.append({
                "startTime": round(g["startTimeQ"], 4), "slot": slot,
                "bar": slot // (beats_per_bar * sub),
                "midiNote": midi,
                "string": n_strings - s,          # alphaTex: 1 = corda mais aguda
                "fret": fret,
                "confidence": conf,
                "technique": None,
            })
    tab_notes.sort(key=lambda n: (n["slot"], n["string"]))

    # --- AlphaTex ------------------------------------------------------------
    meta = read_json(out / "meta.json") or {}
    title = title or meta.get("title") or out.name
    artist = artist or meta.get("channel") or ""
    bpm_i = round(bpm)
    n_slots_bars = beats_per_bar * sub
    total_bars = (max(slots_sorted) // n_slots_bars + 1) if slots_sorted else 0
    notes_at: dict[int, list[dict]] = {}
    for n in tab_notes:
        notes_at.setdefault(n["slot"], []).append(n)

    lines = [
        f'\\title "{title}"',
        f'\\artist "{artist}"' if artist else None,
        f"\\tempo {bpm_i}",
        f'\\track "{instrument}"',
        f"\\tuning ({TUNING_ALPHATEX[tuning_key]})",
        f"\\ts ({num} {den})",
        "",
    ]
    lines = [l for l in lines if l is not None]
    for bar in range(total_bars):
        base = bar * n_slots_bars
        tokens = [f":{sub * 4}"]  # 16 -> :16
        for k in range(n_slots_bars):
            s = base + k
            ns = notes_at.get(s)
            if not ns:
                tokens.append("r")
            elif len(ns) == 1:
                tokens.append(f"{ns[0]['fret']}.{ns[0]['string']}")
            else:
                tokens.append("(" + " ".join(f"{n['fret']}.{n['string']}" for n in ns) + ")")
        tokens.append("|")
        lines.append(" ".join(tokens))
    alphatex = "\n".join(lines) + "\n"
    (out / "tab.alphatex").write_text(alphatex, encoding="utf-8")

    tab = {"stage": "arrange", "tuning": tuning_key, "capo": capo, "tuningMidi": open_str,
           "timeSignature": time_signature, "bpm": bpm_i, "stepSeconds": round(step, 4),
           "gridAnchor": grid[0] if grid else 0.0, "barOffsetBeats": int(bar_offset_beats),
           "beatsPerBar": beats_per_bar, "subdivision": sub,
           "bars": total_bars, "notes": tab_notes, "droppedOutOfRange": dropped}
    write_json(out / "tab.json", tab)
    progress(100, f"arrange ok ({total_bars} compassos, {len(tab_notes)} notas na tab)")
    return {"stage": "arrange", "cached": False, "bars": total_bars, "notes": len(tab_notes),
            "droppedOutOfRange": dropped, "alphatex": str(out / "tab.alphatex"),
            "tuning": tuning_key, "bpm": bpm_i, "barOffsetBeats": int(bar_offset_beats)}
