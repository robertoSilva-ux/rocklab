"""Etapa `transcribe`: MuScriptor (padrão) ou Basic Pitch (fallback) → events.json + beats.json."""
from __future__ import annotations

import csv
import json
import statistics
import sys
import tempfile
from pathlib import Path

from .confidence import CONFIDENCE_SOURCE, apply_heuristic_confidence
from .contract import EngineError, progress, emit
from .util import VramMonitor, ensure_dir, read_json, run, venv_bin, write_json

MUSCRIPTOR_VERSION = "0.4.0"
BASIC_PITCH_VERSION = "0.4.0"
BEAT_THIS_VERSION = "1.1.0"


def _notes_from_muscriptor(path: Path) -> list[dict]:
    raw = json.loads(path.read_text())
    starts: dict[int, dict] = {}
    notes = []
    for e in raw:
        if e.get("type") == "start":
            starts[e["index"]] = e
        elif e.get("type") == "end":
            s = starts.get(e.get("start_event_index"))
            if not s:
                continue
            st, en = float(s["start_time"]), float(e["end_time"])
            if en <= st:
                continue
            notes.append({"startTime": round(st, 4), "endTime": round(en, 4),
                          "midiNote": int(s["pitch"]), "velocity": None, "confidence": None,
                          "instrument": s.get("instrument")})
    notes.sort(key=lambda n: n["startTime"])
    return notes


def _tempo_map_from_midi(path: Path) -> tuple[list[dict], float | None]:
    import mido
    bpm_map: list[dict] = []
    try:
        mf = mido.MidiFile(str(path))
        ticks_per_beat = mf.ticks_per_beat
        t = 0.0
        merged = mido.merge_tracks(mf.tracks)
        for msg in merged:
            t += mido.tick2second(msg.time, ticks_per_beat, 500000)
            if msg.type == "set_tempo":
                bpm = round(mido.tempo2bpm(msg.tempo), 2)
                if not bpm_map or abs(bpm_map[-1]["bpm"] - bpm) > 0.01:
                    bpm_map.append({"time": round(t, 3), "bpm": bpm})
    except Exception as exc:  # midi inválido não derruba a etapa
        return [], None
    bpm = round(statistics.median([m["bpm"] for m in bpm_map]), 2) if bpm_map else None
    return bpm_map, bpm


def _notes_from_basic_pitch_csv(path: Path) -> list[dict]:
    notes = []
    with open(path, newline="") as fh:
        for r in csv.DictReader(fh):
            try:
                st, en = float(r["start_time_s"]), float(r["end_time_s"])
                midi = int(r["pitch_midi"])
            except (KeyError, ValueError):
                continue
            if en <= st:
                continue
            notes.append({"startTime": round(st, 4), "endTime": round(en, 4), "midiNote": midi,
                          "velocity": int(float(r.get("velocity") or 0)), "confidence": None,
                          "pitchBend": r.get("pitch_bend")})
    notes.sort(key=lambda n: n["startTime"])
    return notes


def _beats(mix: Path, out: Path) -> dict | None:
    """beat_this no MIX (nunca no stem de guitarra)."""
    target = out / "beats.json"
    if target.exists():
        return read_json(target)
    try:
        bt = venv_bin("beat_this")
    except EngineError:
        return None
    txt = out / "work" / "beats_mix.txt"
    ensure_dir(txt.parent)
    r = run([bt, str(mix), "-o", str(txt), "--gpu", "0"], log_path=out / "logs" / "beat_this.log")
    if r.returncode != 0 or not txt.exists():
        return None
    beats = []
    for line in txt.read_text().splitlines():
        parts = line.split()
        if parts:
            try:
                beats.append(round(float(parts[0]), 3))
            except ValueError:
                pass
    if len(beats) < 2:
        return None
    ioi = [b - a for a, b in zip(beats, beats[1:])]
    med = statistics.median(ioi)
    filt = [x for x in ioi if 0.2 <= x <= 1.2]
    med_f = statistics.median(filt) if filt else med
    obj = {"bpm": round(60 / med, 2), "bpmFiltered": round(60 / med_f, 2),
           "medianIoi": round(med, 4), "medianIoiFiltered": round(med_f, 4),
           "beats": beats}
    write_json(target, obj)
    return obj


def _detect_instrument(stem: Path, out: Path) -> tuple[str, dict]:
    """Heurística barata de timbre (F2.5): centroide espectral, agudos (>3 kHz) e dinâmica do RMS.
    Calibrada nos stems das 3 músicas de teste (16/12):
      One (distorcida): centroid 2194 Hz, hi 0.279 | LW (clean): 1040 Hz, hi 0.117 | SM (live): 1465 Hz, hi 0.113.
    Regra: distorted se centroid >= 1400 Hz ou hi >= 0.19; acoustic se centroid <= 900 Hz e hi < 0.12;
    senão clean. (O caso acoustic não tem exemplo no conjunto de teste — limiar provisório.)
    """
    import numpy as np
    import librosa
    y, sr = librosa.load(str(stem), sr=22050, mono=True)
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=512))
    rms = librosa.feature.rms(S=S)[0]
    act = rms > (np.percentile(rms, 90) * 0.05)
    cent = float(np.median(librosa.feature.spectral_centroid(S=S, sr=sr)[0][act]))
    freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
    hi = float(S[freqs >= 3000].sum() / max(S.sum(), 1e-9))
    rms_dyn = float(np.std(rms) / max(np.mean(rms), 1e-9))
    if cent >= 1400 or hi >= 0.19:
        inst = "distorted_electric_guitar"
    elif cent <= 900 and hi < 0.12:
        inst = "acoustic_guitar"
    else:
        inst = "clean_electric_guitar"
    return inst, {"centroidHz": round(cent, 1), "hiRatio3k": round(hi, 3), "rmsDyn": round(rms_dyn, 3)}


def transcribe(out: Path, engine: str = "muscriptor", model: str = "small",
               instrument: str = "auto", force: bool = False) -> dict:
    out = Path(out)
    events_path = out / "events.json"
    stem = out / "stems" / "guitar.wav"
    if not stem.exists():
        stem = out / "mix.wav"
    if not stem.exists():
        raise EngineError("MISSING_INPUT", f"sem guitar.wav/mix.wav em {out} — rode import/separate antes")

    existing = read_json(events_path)
    if (not force and existing and existing.get("engine") == engine
            and (engine != "muscriptor" or existing.get("model") == model)):
        progress(100, "transcribe em cache — pulando")
        return {"stage": "transcribe", "cached": True, "engine": engine, "model": model,
                "events": str(events_path), "notes": len(existing.get("notes", []))}

    work = ensure_dir(out / "work")
    (out / "logs").mkdir(parents=True, exist_ok=True)
    inst_features = None
    if instrument == "auto":
        progress(3, "instrumento: detectando timbre do stem (heurística F2.5)")
        try:
            instrument, inst_features = _detect_instrument(stem, out)
            progress(3, f"instrumento detectado: {instrument} {inst_features}")
        except Exception as e:  # heurística é best-effort
            instrument = "distorted_electric_guitar"
            inst_features = {"error": f"{type(e).__name__}: {e}"}
    params = {"instrument": instrument, "instrumentRequested": "auto" if inst_features is not None else "manual",
              "model": model}
    if inst_features is not None:
        params["instrumentFeatures"] = inst_features
    bpm_map: list[dict] = []
    bpm: float | None = None
    notes: list[dict] = []
    src_info: dict = {}
    vram_peak = None

    run_mode = "n/a"
    muscriptor_grid = None
    if engine == "muscriptor":
        exe = venv_bin("muscriptor")
        json_path = work / f"muscriptor_{model}.json"
        midi_path = work / f"muscriptor_{model}.mid"
        grid_path = work / f"muscriptor_{model}.grid.json"
        run_mode = "cache"
        with VramMonitor() as mon:
            if force or not json_path.exists() or not midi_path.exists():
                # F2.6: passada única (driver interno grava json + midi + grid.json de uma só inferência)
                progress(5, f"MuScriptor ({model}, {instrument}): transcrevendo (passada única)")
                r = run([sys.executable, "-m", "rocklab_engine.muscriptor_driver", str(stem),
                         "--model", model, "--instruments", instrument,
                         "--json-out", str(json_path), "--midi-out", str(midi_path),
                         "--grid-out", str(grid_path)],
                        log_path=out / "logs" / "muscriptor.log")
                if r.returncode == 0 and json_path.exists() and midi_path.exists():
                    run_mode = "single"
                else:
                    # fallback (comportamento F1): CLI em duas passadas
                    run_mode = "double-fallback"
                    progress(10, "MuScriptor: driver único falhou — tentando CLI em duas passadas")
                    for p in (json_path, midi_path, grid_path):
                        p.unlink(missing_ok=True)
                    progress(12, f"MuScriptor ({model}, {instrument}): transcrevendo (json)")
                    r = run([exe, "transcribe", str(stem), "-f", "json", "-o", str(json_path),
                             "--model", model, "--instruments", instrument],
                            log_path=out / "logs" / "muscriptor_json.log")
                    if r.returncode != 0 or not json_path.exists():
                        raise EngineError("TRANSCRIBE_FAILED", "MuScriptor falhou no json",
                                          {"raw": (r.stderr or r.stdout or "")[-500:]})
                    progress(70, "MuScriptor: transcrevendo (midi — mapa de tempo)")
                    r = run([exe, "transcribe", str(stem), "-f", "midi", "-o", str(midi_path),
                             "--model", model, "--instruments", instrument],
                            log_path=out / "logs" / "muscriptor_midi.log")
                    if r.returncode != 0:
                        midi_path.unlink(missing_ok=True)
            else:
                progress(5, "MuScriptor: reaproveitando json/midi existentes em work/")
            notes = _notes_from_muscriptor(json_path)
        vram_peak = mon.peak
        if midi_path.exists():
            bpm_map, bpm = _tempo_map_from_midi(midi_path)
        muscriptor_grid = read_json(grid_path) if grid_path.exists() else None
        src_info = {"engineVersion": MUSCRIPTOR_VERSION, "model": model,
                    "json": str(json_path), "midi": str(midi_path), "runMode": run_mode}
    elif engine == "basic_pitch":
        bp = venv_bin("basic-pitch")
        bp_dir = work / "bp_out"
        ensure_dir(bp_dir)
        stem_copy = ensure_dir(work / "bp_in") / "guitar.wav"
        if not stem_copy.exists():
            import shutil
            shutil.copy2(stem, stem_copy)
        progress(5, "Basic Pitch: transcrevendo (CPU)")
        r = run([bp, str(bp_dir), str(stem_copy), "--save-midi", "--save-note-events"],
                log_path=out / "logs" / "basic_pitch.log")
        csvs = sorted(bp_dir.glob("*.csv")) if bp_dir.exists() else []
        if r.returncode != 0 or not csvs:
            raise EngineError("TRANSCRIBE_FAILED", "Basic Pitch falhou",
                              {"raw": (r.stderr or r.stdout or "")[-500:]})
        notes = _notes_from_basic_pitch_csv(csvs[0])
        b = _beats(out / "mix.wav", out)
        if b:
            bpm = b.get("bpm")
        src_info = {"engineVersion": BASIC_PITCH_VERSION, "csv": str(csvs[0])}
    else:
        raise EngineError("UNKNOWN_ENGINE", f"mecanismo desconhecido: {engine} (use muscriptor|basic_pitch)")

    if not notes:
        raise EngineError("TRANSCRIBE_FAILED", "transcrição vazia")

    # F2.8: confidence heurística (os dois motores não expõem probabilidade)
    notes = apply_heuristic_confidence(notes)
    if engine == "muscriptor":
        params["muscriptorRun"] = run_mode

    # batidas no mix (para grade de compassos/acordes) — em cache
    b = _beats(out / "mix.wav", out)

    events = {
        "stage": "transcribe", "engine": engine, "engineVersion": src_info.get("engineVersion"),
        "model": model if engine == "muscriptor" else None,
        "instrument": instrument, "sourceStem": stem.name,
        "params": params, "instrumentFeatures": inst_features, "bpm": bpm, "bpmMap": bpm_map,
        "muscriptorGrid": muscriptor_grid, "confidenceSource": CONFIDENCE_SOURCE,
        "beatGrid": ("beats.json" if b else None),
        "notes": notes,
        "noteCount": len(notes),
        "source": src_info,
    }
    write_json(events_path, events)
    progress(100, f"transcribe ok ({len(notes)} notas)")
    return {"stage": "transcribe", "cached": False, "engine": engine, "model": model,
            "events": str(events_path), "noteCount": len(notes), "bpm": bpm,
            "bpmMapSize": len(bpm_map), "beatsBpm": b.get("bpm") if b else None,
            "runMode": run_mode, "gridBpm": (muscriptor_grid or {}).get("bpm"),
            "vramPeakMB": vram_peak if engine == "muscriptor" else None}
