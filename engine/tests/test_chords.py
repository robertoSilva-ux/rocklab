"""Acordes: estimativa de tom (Krumhansl), vocabulário diatônico e sugestão de afinação."""
from rocklab_engine.chords import _diatonic_states, _estimate_key, _suggest_tuning


def _chroma(weights: dict[int, float]) -> list[float]:
    v = [0.0] * 12
    for pc, val in weights.items():
        v[pc] = val
    return v


def test_estimate_key_e_minor():
    root, mode, r = _estimate_key(_chroma({4: 1.0, 7: 0.8, 11: 0.6, 2: 0.5, 6: 0.4, 9: 0.3, 0: 0.2}))
    assert (root, mode) == (4, "minor") and r > 0.8


def test_estimate_key_c_major():
    root, mode, r = _estimate_key(_chroma({0: 1.0, 4: 0.8, 7: 0.7, 5: 0.4, 9: 0.5, 2: 0.4, 11: 0.2}))
    assert (root, mode) == (0, "major") and r > 0.8


def test_diatonic_states_e_minor():
    states = _diatonic_states(4, "minor")
    assert (4, "m") in states and (7, "") in states and (9, "m") in states and (11, "m") in states
    assert (0, "") in states and (2, "") in states
    assert (4, "m7") in states and (11, "7") in states      # i7 e V7 (harmônica)
    assert len(states) == len(set(states)) == 9
    assert all(q in ("", "m", "7", "m7") for _, q in states)


def test_suggest_tuning_half_down_when_eb2_notes():
    notes = [{"midiNote": 39}] * 20 + [{"midiNote": m} for m in range(40, 65)]
    tuning, reason = _suggest_tuning(notes)
    assert tuning == "HALF_DOWN" and "HALF_DOWN" in reason


def test_suggest_tuning_eadgbe_when_standard_range():
    notes = [{"midiNote": m} for m in range(40, 65)]
    tuning, _ = _suggest_tuning(notes)
    assert tuning == "EADGBE"


def test_suggest_tuning_drop_d_when_d2_notes():
    notes = [{"midiNote": 38}] * 12 + [{"midiNote": m} for m in range(40, 60)]
    tuning, _ = _suggest_tuning(notes)
    assert tuning == "DROP_D"
