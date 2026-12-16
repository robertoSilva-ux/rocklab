#!/usr/bin/env python3
"""F0.3 — converte a saída do MuScriptor (array start/end) para o contrato `events.json`
e compara com o Basic Pitch.

Uso: engine/.venv/bin/python spike/f0_compare.py data/<id>
Saída: data/<id>/spike/events_muscriptor_norm.json + métricas no stdout
"""
import json, pathlib, statistics, sys
from collections import Counter

base = pathlib.Path(sys.argv[1])
spike = base / "spike"

raw = json.loads((spike / "events_muscriptor.json").read_text())
starts = {}
notes = []
for e in raw:
    if e["type"] == "start":
        starts[e["index"]] = e
    elif e["type"] == "end":
        s = starts.get(e.get("start_event_index"))
        if not s:
            continue
        st, en = s["start_time"], e["end_time"]
        if en <= st:
            continue
        notes.append({"startTime": round(st, 4), "endTime": round(en, 4),
                      "midiNote": int(s["pitch"]), "velocity": None, "confidence": None})
notes.sort(key=lambda n: n["startTime"])
norm = {"engine": "muscriptor", "engineVersion": "0.4.0", "model": "small",
        "sourceStem": "guitar.wav", "notes": notes}
(spike / "events_muscriptor_norm.json").write_text(json.dumps(norm))
print(f"MuScriptor: {len(notes)} notas | MIDI {min(n['midiNote'] for n in notes)}–{max(n['midiNote'] for n in notes)} | "
      f"duração mediana {statistics.median(n['endTime']-n['startTime'] for n in notes)*1000:.0f} ms")

bp = json.loads((spike / "events.json").read_text())["notes"]
print(f"Basic Pitch: {len(bp)} notas | MIDI {min(n['midiNote'] for n in bp)}–{max(n['midiNote'] for n in bp)} | "
      f"duração mediana {statistics.median(n['endTime']-n['startTime'] for n in bp)*1000:.0f} ms")

def match(a, b, tol=0.05):
    """precision de a contra b: fração de notas de a com nota de b de mesmo pitch em ±tol."""
    idx = {}
    for n in b:
        idx.setdefault(n["midiNote"], []).append(n["startTime"])
    for v in idx.values():
        v.sort()
    import bisect
    ok = 0
    for n in a:
        lst = idx.get(n["midiNote"], [])
        i = bisect.bisect_left(lst, n["startTime"] - tol)
        if i < len(lst) and abs(lst[i] - n["startTime"]) <= tol:
            ok += 1
    return ok / max(len(a), 1)

p_m_bp = match(notes, bp)
p_bp_m = match(bp, notes)
f1 = 2 * p_m_bp * p_bp_m / max(p_m_bp + p_bp_m, 1e-9)
print(f"concordância (pitch + onset ±50 ms): MuScriptor→BP {p_m_bp:.1%} | BP→MuScriptor {p_bp_m:.1%} | F1≈{f1:.1%}")

# distribuição por minuto
for nome, lst in (("MuScriptor", notes), ("BasicPitch", bp)):
    c = Counter(int(n["startTime"] // 60) for n in lst)
    print(f"{nome:10s} notas/min:", " ".join(f"{k}:{c.get(k,0)}" for k in range(8)))

# pitch classes
PC = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
for nome, lst in (("MuScriptor", notes), ("BasicPitch", bp)):
    h = Counter(n["midiNote"] % 12 for n in lst)
    print(f"{nome:10s} top pitch classes:", ", ".join(f"{PC[k]}={v}" for k, v in h.most_common(6)))
