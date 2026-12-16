#!/usr/bin/env python3
"""F0.3 — normaliza a saída do Basic Pitch (+ beat_this) num events.json único.

Uso:
  engine/.venv/bin/python spike/f0_normalize.py data/WM8bTdBs-cw [--engine basic_pitch]

Lê  data/<id>/spike/bp_out/*.csv   (Basic Pitch note events)
    data/<id>/spike/beats.txt      (beat_this: "<tempo_s>\t<beat_number>")
Grava data/<id>/spike/events.json
"""
import argparse, csv, json, pathlib, statistics

p = argparse.ArgumentParser()
p.add_argument("projdir")
a = p.parse_args()
base = pathlib.Path(a.projdir)
spike = base / "spike"

rows = list(csv.DictReader(open(next(spike.glob("bp_out/*.csv")))))
notes = []
for r in rows:
    st, en = float(r["start_time_s"]), float(r["end_time_s"])
    if en <= st:
        continue
    notes.append({
        "startTime": round(st, 4),
        "endTime": round(en, 4),
        "midiNote": int(r["pitch_midi"]),
        "velocity": int(float(r["velocity"])),
        "confidence": None,          # basic-pitch 0.4 CSV não traz confiança por nota
        "pitchBend": r.get("pitch_bend"),
    })
notes.sort(key=lambda n: n["startTime"])

beats = []
bf = spike / "beats_mix.txt"
if bf.exists():
    for line in bf.read_text().splitlines():
        parts = line.split()
        if len(parts) >= 2:
            beats.append(float(parts[0]))
beats.sort()
intervals = [b - a2 for a2, b in zip(beats, beats[1:])]
median_ioi = statistics.median(intervals) if intervals else None
bpm = round(60.0 / median_ioi, 2) if median_ioi else None

ev = {
    "engine": "basic_pitch",
    "engineVersion": "0.4.0",
    "beatTracker": "beat_this-1.1.0" if beats else None,
    "sourceStem": "guitar.wav",
    "bpm": bpm,
    "beats": beats[:8] + ["..."] if len(beats) > 8 else beats,
    "beatCount": len(beats),
    "notes": notes,
}
out = spike / "events.json"
out.write_text(json.dumps(ev, ensure_ascii=False))

durs = [n["endTime"] - n["startTime"] for n in notes]
pcs = [n["midiNote"] for n in notes]
print(f"notas: {len(notes)}  |  duração total da música: {max(n['endTime'] for n in notes):.1f}s")
print(f"nota: duração mediana {statistics.median(durs)*1000:.0f} ms | MIDI min {min(pcs)} max {max(pcs)}")
print(f"beats: {len(beats)} | intervalo mediano {median_ioi:.4f}s | BPM ~ {bpm} | intervalo min {min(intervals):.3f}s max {max(intervals):.3f}s")
print(f"eventos: {out} ({out.stat().st_size/1024:.0f} KB)")
