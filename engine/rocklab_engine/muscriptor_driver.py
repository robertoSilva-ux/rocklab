"""Driver de passada única do MuScriptor (F2.6): UMA inferência → JSON de eventos + MIDI + grid.

O CLI do muscriptor 0.4 escreve um formato por execução (`-f json` OU `-f midi`), e o transcribe
antigo chamava o CLI duas vezes (2× o modelo). Aqui usamos a API interna (`TranscriptionModel`):

    grid   = model.detect_beat_grid_for(audio, "best-effort")
    events = list(model.transcribe(audio, instruments=[...]))     # ← única passada do modelo
    json   = eventos no MESMO formato do CLI (`type: start/end`)
    midi   = model.events_to_midi_bytes(iter(events), beat_grid=grid, export=ExportOptions())
    grid   = grid.json (bpm, compasso, downbeat, beats, onset_delay, steady, subdivisão)

Importante (visto no fonte `muscriptor/utils/midi.py`): o MIDI desloca as notas em `-onset_delay`
para alinhá-las à grade — por isso as notas continuam vindo do JSON (tempo cru do modelo), e o
MIDI/grid só fornecem mapa de tempo e metadados. Qualquer falha aqui → exit != 0 e o transcribe.py
cai no caminho antigo (CLI em duas passadas).
"""
from __future__ import annotations

import argparse
import dataclasses
import json
import sys
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser(description="MuScriptor passada única (F2.6)")
    ap.add_argument("audio")
    ap.add_argument("--model", default="small")
    ap.add_argument("--instruments", default="")
    ap.add_argument("--json-out", required=True)
    ap.add_argument("--midi-out", required=True)
    ap.add_argument("--grid-out", required=True)
    args = ap.parse_args()

    from muscriptor import NoteEndEvent, NoteStartEvent, TranscriptionModel
    from muscriptor.events import ProgressEvent
    from muscriptor.utils.midi import ExportOptions, resolve_grid

    instruments = [s.strip() for s in args.instruments.split(",") if s.strip()] or None
    print(f"[driver] carregando modelo {args.model}…", file=sys.stderr)
    model = TranscriptionModel.load_model(weights_path=args.model)
    grid = model.detect_beat_grid_for(args.audio, "best-effort")
    print("[driver] transcrevendo (passada única)…", file=sys.stderr)
    events = list(model.transcribe(args.audio, instruments=instruments))
    plain = [e for e in events if not isinstance(e, ProgressEvent)]

    out: list[dict] = []
    for ev in plain:
        if isinstance(ev, NoteStartEvent):
            out.append({"type": "start", **dataclasses.asdict(ev)})
        elif isinstance(ev, NoteEndEvent):
            out.append({"type": "end", "end_time": ev.end_time, "start_event_index": ev.start_event_index})
    Path(args.json_out).write_text(json.dumps(out))

    onsets = [ev.start_time for ev in plain if isinstance(ev, NoteStartEvent)]
    if grid is not None:
        grid = grid.with_onset_delay(onsets)
    export = ExportOptions()
    midi_bytes = model.events_to_midi_bytes(iter(plain), beat_grid=grid, export=export)
    Path(args.midi_out).write_bytes(midi_bytes)

    resolved = resolve_grid(grid, export, onsets) if (grid is not None or export.bpm is not None) else None
    grid_obj = None
    if resolved is not None:
        beats = getattr(resolved, "beats", None)
        grid_obj = {
            "bpm": float(resolved.bpm),
            "beatsPerBar": resolved.beats_per_bar,
            "firstDownbeat": float(resolved.first_downbeat),
            "steady": bool(resolved.steady),
            "onsetDelay": None if resolved.onset_delay is None else round(float(resolved.onset_delay), 4),
            "beatSubdivision": resolved.beat_subdivision,
            "beats": None if beats is None else [round(float(b), 3) for b in beats],
        }
    Path(args.grid_out).write_text(json.dumps(grid_obj))

    print(json.dumps({"ok": True, "events": len(out), "notes": len(onsets), "grid": resolved is not None}), file=sys.stderr)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001 — o chamador faz fallback
        print(f"muscriptor_driver: {type(exc).__name__}: {exc}", file=sys.stderr)
        raise SystemExit(1)
