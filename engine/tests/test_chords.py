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


def test_key_speller_e_minor_sharps_natural_letters():
    from rocklab_engine.chords import _key_speller
    n = _key_speller(4, "minor")
    assert (n[4], n[6], n[7], n[9], n[11], n[0], n[2]) == ("E", "F#", "G", "A", "B", "C", "D")
    assert n[3] == "D#" and n[8] == "G#"


def test_key_speller_f_sharp_major_uses_e_sharp():
    from rocklab_engine.chords import _key_speller
    n = _key_speller(6, "major")
    assert n[6] == "F#" and n[8] == "G#" and n[10] == "A#" and n[11] == "B"
    assert n[1] == "C#" and n[3] == "D#" and n[5] == "E#"  # pc 5 é E#, não F


def test_key_speller_eb_minor_flats():
    from rocklab_engine.chords import _key_speller
    n = _key_speller(3, "minor")
    assert (n[3], n[5], n[6], n[8], n[10], n[11], n[1]) == ("Eb", "F", "Gb", "Ab", "Bb", "Cb", "Db")


def test_key_speller_all_keys_have_12_unique_names():
    from rocklab_engine.chords import _key_speller
    for root in range(12):
        for mode in ("major", "minor"):
            names = _key_speller(root, mode)
            assert len(names) == 12 and len(set(names)) == 12, (root, mode, names)
