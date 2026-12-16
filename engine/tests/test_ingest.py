"""Ingestão: IDs de música, mapeamento de erros do yt-dlp, cascata de formatos."""
import pytest

from rocklab_engine.contract import EngineError
from rocklab_engine.ingest import FORMAT_CANDIDATES, _map_ytdlp_error
from rocklab_engine.util import song_id_for, youtube_id


@pytest.mark.parametrize(
    "url,yid",
    [
        ("https://youtu.be/WM8bTdBs-cw?si=abc", "WM8bTdBs-cw"),
        ("https://www.youtube.com/watch?v=WM8bTdBs-cw&t=10s", "WM8bTdBs-cw"),
        ("https://youtube.com/shorts/abcdefghijk", "abcdefghijk"),
        ("https://www.youtube.com/live/abcdefghijk", "abcdefghijk"),
    ],
)
def test_youtube_id(url, yid):
    assert youtube_id(url) == yid
    assert song_id_for(url) == yid


def test_song_id_invalid_url():
    with pytest.raises(EngineError) as e:
        song_id_for("https://example.com/video")
    assert e.value.code == "INVALID_URL"


def test_song_id_local(tmp_path):
    f = tmp_path / "riff.wav"
    f.write_bytes(b"RIFF")
    sid = song_id_for(str(f))
    assert sid.startswith("local-riff-") and len(sid.split("-")[-1]) == 8
    assert song_id_for(str(f)) == sid  # determinístico


@pytest.mark.parametrize(
    "stderr,code",
    [
        ("ERROR: [youtube] x: Video unavailable", "VIDEO_UNAVAILABLE"),
        ("ERROR: Private video. Sign in", "PRIVATE_VIDEO"),
        ("ERROR: unable to download video data: HTTP Error 403: Forbidden", "BOT_CHECK"),
        ("ERROR: Sign in to confirm you're not a bot", "BOT_CHECK"),
        ("ERROR: Unsupported URL: https://x", "INVALID_URL"),
        ("ERROR: algo completamente diferente", "DOWNLOAD_FAILED"),
    ],
)
def test_map_ytdlp_error(stderr, code):
    err = _map_ytdlp_error(stderr)
    assert err.code == code


def test_format_cascade_order():
    assert "vcodec^=avc1" in FORMAT_CANDIDATES[0] and "m4a" in FORMAT_CANDIDATES[0]
    assert FORMAT_CANDIDATES[-1] == "18/b"
