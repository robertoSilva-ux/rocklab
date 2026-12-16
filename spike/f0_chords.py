#!/usr/bin/env python3
"""F0.4 — protótipo de reconhecimento de acordes a partir dos eventos (Basic Pitch)
e verificação de tom/afinação.

Uso: engine/.venv/bin/python spike/f0_chords.py data/<id>
Saída: data/<id>/spike/chords.json + resumo no stdout
"""
import json, pathlib, statistics, sys
from collections import defaultdict

base = pathlib.Path(sys.argv[1])
spike = base / "spike"
ev = json.loads((spike / "events.json").read_text())
notes = ev["notes"]

PC = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
TEMPLATES = {
    "": [0, 4, 7], "m": [0, 3, 7], "7": [0, 4, 7, 10], "m7": [0, 3, 7, 10],
    "maj7": [0, 4, 7, 11], "sus4": [0, 5, 7], "sus2": [0, 2, 7], "dim": [0, 3, 6],
}

# --- 1) histograma de classes de altura (para inferir tom/afinação) --------------
hist = defaultdict(float)
for n in notes:
    hist[n["midiNote"] % 12] += (n["endTime"] - n["startTime"]) * max(n["velocity"], 1)
tot = sum(hist.values())
ranked = sorted(hist.items(), key=lambda kv: -kv[1])
print("Pitch classes (peso):", ", ".join(f"{PC[k]}={v/tot*100:.1f}%" for k, v in ranked[:7]))

# --- 2) grade de compassos a partir do beat_this (no mix) ------------------------
beats = [float(l.split()[0]) for l in (spike / "beats_mix.txt").read_text().splitlines() if l.strip()]
ioi = statistics.median([b - a for a, b in zip(beats, beats[1:])])
beat, bar = ioi, 4 * ioi
t_end = max(n["endTime"] for n in notes)
bars = []
t = beats[0]
while t < t_end:
    bars.append((t, min(t + bar, t_end)))
    t += bar

# --- 3) score por compasso -------------------------------------------------------
def chroma(a, b):
    c = [0.0] * 12
    for n in notes:
        if n["endTime"] <= a or n["startTime"] >= b:
            continue
        ov = min(b, n["endTime"]) - max(a, n["startTime"])
        c[n["midiNote"] % 12] += ov * max(n["velocity"], 1)
    s = sum(c) or 1
    return [v / s for v in c]

def score(c, root, qual):
    t = TEMPLATES[qual]
    tv = [0.0] * 12
    for d in t:
        tv[(root + d) % 12] = 1.0
    dot = sum(x * y for x, y in zip(c, tv))
    # penaliza classes fortes fora do acorde (ruído) e normaliza
    return dot / (len(t) ** 0.35)

out = []
prev = None
for a, b in bars:
    c = chroma(a, b)
    cand = sorted(((score(c, r, q), r, q) for r in range(12) for q in TEMPLATES), reverse=True)
    best = cand[0]
    if prev and best[0] - cand[0][0] < 0.06 and cand[0][2] is not None:
        pass
    # suavização: fica no acorde anterior se a diferença for pequena
    if prev:
        prev_sc = next(s for s, r, q in cand if r == prev[0] and q == prev[1])
        if best[0] - prev_sc < 0.10:
            best = (prev_sc, prev[0], prev[1])
    margin = best[0] - max(s for s, r, q in cand if (r, q) != (best[1], best[2]))
    name = PC[best[1]] + best[2]
    out.append({"startTime": round(a, 2), "endTime": round(b, 2), "beat": 4, "chordName": name,
                "score": round(best[0], 3), "confidence": round(min(1.0, margin * 5), 2)})
    prev = (best[1], best[2])

(spike / "chords.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
# resumo em blocos
segs = []
for c in out:
    if segs and segs[-1][0] == c["chordName"]:
        segs[-1][2] = c["endTime"]; segs[-1][1] += 1
    else:
        segs.append([c["chordName"], 1, c["endTime"], c["startTime"]])
print(f"compassos: {len(out)} | beat={beat:.3f}s bar={bar:.3f}s | BPM≈{60/beat:.1f}")
print("sequência (acorde x compassos):", " ".join(f"{s[0]}×{s[1]}" for s in segs))
print("primeiros 12 compassos:", " ".join(c["chordName"] for c in out[:12]))
print("confiança média:", round(statistics.mean(c["confidence"] for c in out), 2))
