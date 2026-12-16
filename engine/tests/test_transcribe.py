"""Confiança heurística (F2.8) e parser do JSON do MuScriptor."""
import json

from rocklab_engine.confidence import CONFIDENCE_SOURCE, apply_heuristic_confidence
from rocklab_engine.transcribe import _notes_from_muscriptor


def _note(st, en, midi):
    return {"startTime": st, "endTime": en, "midiNote": midi, "velocity": None, "confidence": None}


def test_confidence_base_normal_note():
    notes = apply_heuristic_confidence([_note(1.0, 1.5, 64)])
    assert notes[0]["confidence"] == 0.8
    assert "heur" in CONFIDENCE_SOURCE


def test_confidence_blip_and_long_note():
    notes = apply_heuristic_confidence([_note(1.0, 1.03, 64), _note(3.0, 10.0, 64)])
    assert notes[0]["confidence"] == 0.45   # < 50 ms
    assert notes[1]["confidence"] == 0.65   # > 6 s


def test_confidence_polyphony():
    t = 2.0
    five = [_note(t, t + 0.5, m) for m in (40, 45, 50, 55, 59)]
    seven = [_note(t, t + 0.5, m) for m in (40, 42, 45, 47, 50, 52, 55)]
    assert all(n["confidence"] == 0.6 for n in apply_heuristic_confidence(five))
    assert all(n["confidence"] == 0.45 for n in apply_heuristic_confidence(seven))
    # nota fora da janela de simultaneidade não desconta
    later = _note(t + 1.0, t + 1.5, 64)
    apply_heuristic_confidence([later] + five)
    assert later["confidence"] == 0.8


def test_confidence_out_of_guitar_range_and_floor():
    notes = apply_heuristic_confidence([_note(1.0, 1.5, 39), _note(5.0, 5.01, 20)])
    assert notes[0]["confidence"] == 0.55   # < E2
    assert notes[1]["confidence"] == 0.2    # blip (-0.35) + fora do range (-0.25)


def test_notes_from_muscriptor_parse_and_sort(tmp_path):
    raw = [
        {"type": "start", "pitch": 52, "start_time": 1.0, "index": 1, "instrument": "clean_electric_guitar"},
        {"type": "start", "pitch": 40, "start_time": 0.5, "index": 0, "instrument": "clean_electric_guitar"},
        {"type": "end", "end_time": 0.9, "start_event_index": 0},
        {"type": "end", "end_time": 1.4, "start_event_index": 1},
        {"type": "end", "end_time": 1.5, "start_event_index": 99},   # sem start: ignorado
        {"type": "start", "pitch": 60, "start_time": 2.0, "index": 2},  # sem end: ignorado
    ]
    p = tmp_path / "m.json"
    p.write_text(json.dumps(raw))
    notes = _notes_from_muscriptor(p)
    assert len(notes) == 2
    assert [n["midiNote"] for n in notes] == [40, 52]
    assert notes[0]["startTime"] == 0.5 and notes[0]["endTime"] == 0.9
    assert notes[0]["instrument"] == "clean_electric_guitar" and notes[0]["confidence"] is None
