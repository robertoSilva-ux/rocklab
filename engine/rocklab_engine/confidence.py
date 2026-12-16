"""Confiança heurística por nota (F2.8).

Nem o MuScriptor 0.4 (eventos `start/end` sem probabilidade) nem o Basic Pitch 0.4 (CSV sem coluna
de confidence) expõem a probabilidade da nota. Então derivamos um score barato de plausibilidade
(0,05–0,95) e marcamos a origem em `events.json.confidenceSource`:

  base 0,80
  −0,35  nota “blip” (duração < 50 ms)
  −0,15  nota longa demais (> 6 s — provável vazamento/sustain do stem)
  −0,35  mais de 6 ataques simultâneos (impossível numa guitarra de 6 cordas)
  −0,20  mais de 4 ataques simultâneos (acorde de 5–6 notas é raro)
  −0,25  fora do range MIDI da guitarra (40–86 = E2–D#6 em EADGBE)

É heurística, não probabilidade do modelo — o campo `confidenceSource` diz isso no JSON.
"""
from __future__ import annotations

import bisect

CONFIDENCE_SOURCE = "heuristic-v1 (mu-scriptor/basic-pitch 0.4 não expõem probabilidade por nota)"
SIMUL_WINDOW_S = 0.03
GUITAR_MIDI_MIN = 40
GUITAR_MIDI_MAX = 86


def apply_heuristic_confidence(notes: list[dict]) -> list[dict]:
    """Preenche `confidence` (0,05–0,95) em cada nota; idempotente e O(n log n)."""
    if not notes:
        return notes
    starts = sorted(n["startTime"] for n in notes)
    for n in notes:
        t = n["startTime"]
        lo = bisect.bisect_left(starts, t - SIMUL_WINDOW_S)
        hi = bisect.bisect_right(starts, t + SIMUL_WINDOW_S)
        simul = hi - lo
        dur = n["endTime"] - t
        c = 0.80
        if dur < 0.05:
            c -= 0.35
        elif dur > 6.0:
            c -= 0.15
        if simul > 6:
            c -= 0.35
        elif simul > 4:
            c -= 0.20
        if n["midiNote"] < GUITAR_MIDI_MIN or n["midiNote"] > GUITAR_MIDI_MAX:
            c -= 0.25
        n["confidence"] = round(max(0.05, min(0.95, c)), 2)
    return notes
