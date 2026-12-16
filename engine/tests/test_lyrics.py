"""Letra: parsers de LRC e lyricsfile e limpeza de título."""
from rocklab_engine.lyrics import _clean_track, _lrc_to_lines, _lyricsfile_to_lines, _lrc_to_lines


def test_clean_track_metallica():
    assert _clean_track("Metallica: One (Official Music Video)", "Metallica") == ("One", "Metallica")


def test_clean_track_channel_without_prefix():
    t, a = _clean_track("The Jimi Hendrix Experience - Little Wing (Official Audio)", "Jimi Hendrix")
    assert a == "Jimi Hendrix"
    assert "(Official Audio)" not in t and "Little Wing" in t


def test_clean_track_from_title_prefix():
    assert _clean_track("Lynyrd Skynyrd: Simple Man", None) == ("Simple Man", "Lynyrd Skynyrd")


def test_lrc_basic_and_end_time():
    lrc = "[00:10.00] Primeira\n[00:12.50] Segunda\n[00:15.00] Terceira\n"
    lines = _lrc_to_lines(lrc)
    assert [l["text"] for l in lines] == ["Primeira", "Segunda", "Terceira"]
    assert lines[0]["startTime"] == 10.0 and lines[0]["endTime"] == 12.5
    assert lines[1]["endTime"] == 15.0
    assert lines[2]["endTime"] == 20.0  # última linha sem próxima: start + 5 s
    assert all(l["source"] == "lrclib" for l in lines)


def test_lrc_multiple_timestamps_and_fraction_digits():
    lrc = "[00:01.5][00:05.25] Refrão\n[00:09] Fim\n"
    lines = _lrc_to_lines(lrc)
    starts = [l["startTime"] for l in lines]
    assert starts == [1.5, 5.25, 9.0]  # 1 dígito = décimos; 2 = centésimos; sem fração = inteiro
    assert all(l["text"] for l in lines)


def test_lrc_skips_empty_lines_but_keeps_gap_end():
    lrc = "[00:10.00] Voz\n[00:12.00]\n[00:30.00] Depois\n"
    lines = _lrc_to_lines(lrc)
    assert [l["text"] for l in lines] == ["Voz", "Depois"]
    assert lines[0]["endTime"] == 30.0  # a linha vazia era só gap instrumental


def test_lyricsfile_single_and_double_quotes():
    y = """version: '1.0'
lines:
- text: 'Linha com aspas simples'
  start_ms: 106060
  end_ms: 110000
- text: "Linha com aspas duplas"
  start_ms: 110000
  end_ms: 113570
- text: ''
  start_ms: 113570
  end_ms: 117000
"""
    lines = _lyricsfile_to_lines(y)
    assert len(lines) == 2
    assert lines[0]["text"] == "Linha com aspas simples" and lines[0]["startTime"] == 106.06
    assert lines[1]["text"] == "Linha com aspas duplas" and lines[1]["endTime"] == 113.57


def test_lyricsfile_garbage_returns_none():
    assert _lyricsfile_to_lines("nada aqui") is None
