"""CLI `rocklab-engine`: subcomandos import/separate/transcribe/chords/lyrics/arrange/process.

Contrato: linhas `PROGRESS <0-100> <msg>` em stderr; JSON final em stdout; exit 0/1.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

from . import __version__
from .contract import EngineError, emit, emit_error, progress
from .util import song_id_for

STAGES = ["import", "separate", "transcribe", "chords", "lyrics", "arrange"]
STAGE_WEIGHTS = {"import": 10, "separate": 35, "transcribe": 30, "chords": 8, "lyrics": 7, "arrange": 10}


class _FakeProgress:
    pass


def _cmd_version(_args) -> int:
    from .util import venv_bin  # noqa: F401
    emit({"engine": "rocklab-engine", "version": __version__,
          "python": sys.version.split()[0], "contract": 1})
    return 0


def _cmd_import(args) -> int:
    from .ingest import import_source
    out = Path(args.out) if args.out else Path("data") / song_id_for(args.source)
    res = import_source(args.source, out, force=args.force)
    res["out"] = str(out)
    emit(res)
    return 0


def _cmd_separate(args) -> int:
    from .separate import separate
    song = Path(args.song_dir)
    res = separate(song, model=args.model, skip=args.skip, force=args.force,
                   data_root=song.parent)
    res["out"] = str(song)
    emit(res)
    return 0


def _cmd_transcribe(args) -> int:
    from .transcribe import transcribe
    song = Path(args.song_dir)
    res = transcribe(song, engine=args.engine, model=args.model, instrument=args.instrument,
                     force=args.force)
    res["out"] = str(song)
    emit(res)
    return 0


def _cmd_chords(args) -> int:
    from .chords import chords
    song = Path(args.song_dir)
    res = chords(song, force=args.force)
    res["out"] = str(song)
    emit(res)
    return 0


def _cmd_lyrics(args) -> int:
    from .lyrics import lyrics
    song = Path(args.song_dir)
    res = lyrics(song, force=args.force, lrclib_id=args.lrclib_id,
                 duration_tolerance=args.tolerance, try_align=not args.no_align)
    res["out"] = str(song)
    emit(res)
    return 0


def _cmd_arrange(args) -> int:
    from .arrange import arrange
    song = Path(args.song_dir)
    res = arrange(song, tuning=args.tuning, capo=args.capo, time_signature=args.time_signature,
                  force=args.force, bar_offset_beats=args.bar_offset_beats)
    res["out"] = str(song)
    emit(res)
    return 0


def _cmd_process(args) -> int:
    """Pipeline completo: cada etapa é pulada se já tem artefato (idempotência/retomada)."""
    from .ingest import import_source
    from .separate import separate
    from .transcribe import transcribe
    from .chords import chords
    from .lyrics import lyrics
    from .arrange import arrange

    out = Path(args.out) if args.out else Path("data") / song_id_for(args.source)
    results: dict[str, dict] = {}
    t0 = time.time()

    def step(name, fn):
        progress(0, f"== etapa {name}")
        res = fn()
        results[name] = res
        return res

    step("import", lambda: import_source(args.source, out, force=args.force))
    step("separate", lambda: separate(out, force=args.force, skip=args.no_separate))
    step("transcribe", lambda: transcribe(out, engine=args.engine, model=args.model,
                                          instrument=args.instrument, force=args.force))
    step("chords", lambda: chords(out, force=args.force))
    step("lyrics", lambda: lyrics(out, force=args.force))
    step("arrange", lambda: arrange(out, tuning=args.tuning, capo=args.capo,
                                    time_signature=args.time_signature, force=args.force,
                                    bar_offset_beats=getattr(args, "bar_offset_beats", 0)))
    progress(100, "pipeline completo")
    emit({"stage": "process", "out": str(out), "elapsedSec": round(time.time() - t0, 1),
          "stages": {k: {kk: vv for kk, vv in v.items() if kk != "meta"} for k, v in results.items()}})
    return 0


def _add_common(p: argparse.ArgumentParser) -> None:
    p.add_argument("--json", action="store_true", help="(sempre JSON; mantido por compatibilidade)")


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="rocklab-engine", description="RockLab engine (pipeline local)")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("version", help="versão e contrato")
    p.set_defaults(func=_cmd_version)

    p = sub.add_parser("import", help="YouTube (yt-dlp) ou arquivo local → video.mp4 + mix.wav + meta.json")
    p.add_argument("source")
    p.add_argument("--out", help="diretório da música (padrão: data/<id>)")
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=_cmd_import)

    p = sub.add_parser("separate", help="audio-separator (htdemucs_6s) → stems/*.wav")
    p.add_argument("song_dir")
    p.add_argument("--model", default="htdemucs_6s.yaml")
    p.add_argument("--skip", action="store_true", help="modo só violão/guitarra (não separa)")
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=_cmd_separate)

    p = sub.add_parser("transcribe", help="MuScriptor | Basic Pitch → events.json + beats.json")
    p.add_argument("song_dir")
    p.add_argument("--engine", choices=["muscriptor", "basic_pitch"], default="muscriptor")
    p.add_argument("--model", default="small", help="small | medium (MuScriptor)")
    p.add_argument("--instrument", default="auto",
                   choices=["auto", "distorted_electric_guitar", "clean_electric_guitar", "acoustic_guitar"])
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=_cmd_transcribe)

    p = sub.add_parser("chords", help="acordes por compasso → chords.json")
    p.add_argument("song_dir")
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=_cmd_chords)

    p = sub.add_parser("lyrics", help="letra sincronizada (LRCLIB / alinhamento forçado) → lyrics.json")
    p.add_argument("song_dir")
    p.add_argument("--lrclib-id", type=int, default=None)
    p.add_argument("--tolerance", type=float, default=2.0, help="tolerância de duração (s)")
    p.add_argument("--no-align", action="store_true", help="não tentar alinhamento forçado do lyrics.txt")
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=_cmd_lyrics)

    p = sub.add_parser("arrange", help="quantização + Viterbi de digitação → tab.alphatex + tab.json")
    p.add_argument("song_dir")
    p.add_argument("--tuning", default="auto", choices=["auto", "EADGBE", "HALF_DOWN", "DROP_D"])
    p.add_argument("--capo", type=int, default=0)
    p.add_argument("--bar-offset-beats", type=int, default=0, choices=[0, 1, 2, 3])
    p.add_argument("--time-signature", default="4/4")
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=_cmd_arrange)

    p = sub.add_parser("process", help="pipeline completo (import → separate → transcribe → chords → lyrics → arrange)")
    p.add_argument("source")
    p.add_argument("--out")
    p.add_argument("--engine", choices=["muscriptor", "basic_pitch"], default="muscriptor")
    p.add_argument("--model", default="small")
    p.add_argument("--instrument", default="auto",
                   choices=["auto", "distorted_electric_guitar", "clean_electric_guitar", "acoustic_guitar"])
    p.add_argument("--no-separate", action="store_true")
    p.add_argument("--tuning", default="auto", choices=["auto", "EADGBE", "HALF_DOWN", "DROP_D"])
    p.add_argument("--capo", type=int, default=0)
    p.add_argument("--bar-offset-beats", type=int, default=0, choices=[0, 1, 2, 3])
    p.add_argument("--time-signature", default="4/4")
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=_cmd_process)
    return ap


def main(argv: list[str] | None = None) -> int:
    ap = build_parser()
    args = ap.parse_args(argv)
    try:
        return args.func(args)
    except EngineError as e:
        emit_error(e)
        return 1
    except KeyboardInterrupt:
        emit_error(EngineError("INTERRUPTED", "interrompido pelo usuário"))
        return 130
    except Exception as e:  # noqa: BLE001 — contrato: erro sempre em JSON
        import traceback
        emit_error(EngineError("INTERNAL", f"{type(e).__name__}: {e}",
                               {"trace": traceback.format_exc()[-1200:]}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
