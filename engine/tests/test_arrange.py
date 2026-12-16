"""Arrange: grade, quantização, filtro de afinação, Viterbi de digitação e AlphaTex (fixtures do One)."""
import json
import shutil
from pathlib import Path

import pytest

from rocklab_engine.arrange import (
    TUNINGS, _grid, _group_notes, _group_states, _viterbi, arrange,
)
from rocklab_engine.contract import EngineError

FIX = Path(__file__).parent / "fixtures"


def _song_dir(tmp_path: Path) -> Path:
    out = tmp_path / "one8bars"
    out.mkdir()
    shutil.copy(FIX / "events_one_8bars.json", out / "events.json")
    shutil.copy(FIX / "beats_one_8bars.json", out / "beats.json")
    shutil.copy(FIX / "chords_one_8bars.json", out / "chords.json")
    shutil.copy(FIX / "meta_one.json", out / "meta.json")
    return out


def test_grid_from_beats():
    grid, step = _grid([0.0, 1.0, 2.0], None, 2.0)
    assert step == 0.25
    assert len(grid) == 9 and grid[0] == 0.0 and grid[4] == 1.0 and grid[-1] == 2.0


def test_grid_fallback_by_bpm():
    grid, step = _grid(None, 120, 1.0)  # 120 bpm → beat 0.5 s → 16avo 0.125 s
    assert step == pytest.approx(0.125) and grid[0] == 0.0 and grid[1] == pytest.approx(0.125)


def test_group_notes_tolerance():
    g = _group_notes([
        {"startTime": 0.0, "midiNote": 40, "endTime": 0.4},
        {"startTime": 0.03, "midiNote": 47, "endTime": 0.4},
        {"startTime": 0.5, "midiNote": 52, "endTime": 0.9},
    ])
    assert [len(x["notes"]) for x in g] == [2, 1]


def test_viterbi_stays_in_open_position():
    notes = [
        {"startTime": 0.0, "endTime": 0.4, "midiNote": 40},   # E2
        {"startTime": 0.5, "endTime": 0.9, "midiNote": 43},   # G2
        {"startTime": 1.0, "endTime": 1.4, "midiNote": 45},   # A2
        {"startTime": 1.5, "endTime": 1.9, "midiNote": 47},   # B2
        {"startTime": 2.0, "endTime": 2.4, "midiNote": 52},   # E3
    ]
    g = _group_notes(notes)
    states = [_group_states(x["notes"], TUNINGS["EADGBE"], 0) for x in g]
    choice = _viterbi(states)
    frets = [st[0][2] for st in choice]
    assert frets == [0, 3, 5, 7, 7]  # corda 6 solta e subindo; sem saltos para casa alta
    assert all(f <= 12 for f in frets)


def test_range_filter_drops_below_e2_in_eadgbe_but_keeps_in_half_down(tmp_path):
    out = _song_dir(tmp_path)
    ev = json.loads((out / "events.json").read_text())
    ev["notes"].append({"startTime": 1.0, "endTime": 1.3, "midiNote": 39, "velocity": None, "confidence": None})
    (out / "events.json").write_text(json.dumps(ev))

    res = arrange(out, tuning="EADGBE", force=True)
    assert res["droppedOutOfRange"] == 1
    tab = json.loads((out / "tab.json").read_text())
    assert all(n["midiNote"] != 39 for n in tab["notes"])

    res = arrange(out, tuning="HALF_DOWN", force=True)
    assert res["droppedOutOfRange"] == 0
    tab = json.loads((out / "tab.json").read_text())
    n39 = [n for n in tab["notes"] if n["midiNote"] == 39]
    assert n39 and n39[0]["string"] == 6 and n39[0]["fret"] == 0  # Eb2 = corda 6 solta em HALF_DOWN


def test_auto_tuning_reads_chords_json(tmp_path):
    out = _song_dir(tmp_path)
    ch = json.loads((out / "chords.json").read_text())
    ch["suggestedTuning"] = "HALF_DOWN"
    (out / "chords.json").write_text(json.dumps(ch))
    res = arrange(out, tuning="auto", force=True)
    assert res["tuning"] == "HALF_DOWN"


def test_arrange_generates_valid_alphatex_shape(tmp_path):
    out = _song_dir(tmp_path)
    res = arrange(out, force=True)
    assert res["tuning"] == "EADGBE" and res["notes"] > 0
    tex = (out / "tab.alphatex").read_text()
    assert tex.startswith('\\title "')
    assert "\\tuning (E4 B3 G3 D3 A2 E2)" in tex
    assert "\\ts (4 4)" in tex
    bars = [l for l in tex.splitlines() if l.endswith("|")]
    assert len(bars) == res["bars"]
    assert all(l.startswith(":16") for l in bars)
    assert "(0.6" in tex or " 0.6" in tex or ".6 " in tex  # corda 6 aparece
    tab = json.loads((out / "tab.json").read_text())
    assert tab["barOffsetBeats"] == 0
    assert all(1 <= n["string"] <= 6 and 0 <= n["fret"] <= 22 for n in tab["notes"])


def test_bar_offset_shifts_anchor(tmp_path):
    out = _song_dir(tmp_path)
    beats = json.loads((out / "beats.json").read_text())["beats"]
    res = arrange(out, bar_offset_beats=1, force=True)
    tab = json.loads((out / "tab.json").read_text())
    assert res["barOffsetBeats"] == 1 and tab["barOffsetBeats"] == 1
    assert tab["gridAnchor"] == pytest.approx(beats[1])
    assert tab["notes"][0]["startTime"] >= beats[1] - 1e-6


def test_bar_offset_out_of_range(tmp_path):
    out = _song_dir(tmp_path)
    with pytest.raises(EngineError) as e:
        arrange(out, bar_offset_beats=9, force=True)
    assert e.value.code == "BAD_ARGUMENT"
