"""Etapa `separate`: audio-separator (Demucs htdemucs_6s) → stems/*.wav."""
from __future__ import annotations

import re
import shutil
from pathlib import Path

import time

from .contract import EngineError, progress
from .util import VramMonitor, ensure_dir, run, venv_bin

STEM_NAMES = ("guitar", "vocals", "drums", "bass", "piano", "other")
_RENAME_RE = re.compile(r"^mix_\((?P<name>[^)]+)\)_.*\.wav$", re.I)


def separate(out: Path, model: str = "htdemucs_6s.yaml", skip: bool = False,
             force: bool = False, data_root: Path | None = None) -> dict:
    out = Path(out)
    mix = out / "mix.wav"
    if not mix.exists():
        raise EngineError("MISSING_INPUT", f"sem mix.wav em {out} — rode `import` antes")
    stems = ensure_dir(out / "stems")
    guitar = stems / "guitar.wav"

    if not force and guitar.exists():
        progress(100, "separate em cache — pulando")
        return {"stage": "separate", "cached": True, "stems": sorted(p.name for p in stems.glob("*.wav"))}

    if skip:
        progress(20, "modo só violão/guitarra: pulando separação")
        shutil.copy2(mix, guitar)
        progress(100, "separate ok (sem separação)")
        return {"stage": "separate", "cached": False, "mode": "skip",
                "stems": sorted(p.name for p in stems.glob("*.wav"))}

    model_dir = ensure_dir((data_root or out.parent) / "models")
    progress(5, f"audio-separator ({model}): iniciando (GPU se disponível)")
    sep = venv_bin("audio-separator")
    t0 = time.time()
    with VramMonitor() as mon:
        r = run([sep, str(mix), "-m", model, "--output_dir", str(stems), "--output_format", "WAV",
                 "--log_level", "info"],
                log_path=out / "logs" / "separate.log",
                env={"AUDIO_SEPARATOR_MODEL_DIR": str(model_dir)})
    sep_seconds, vram = round(time.time() - t0, 1), mon.peak
    if r.returncode != 0 or not guitar.exists():
        # tenta renomear antes de acusar erro
        pass
    renamed = []
    for f in stems.glob("mix_(*)_*.wav"):
        pass
    for f in stems.glob("*.wav"):
        m = _RENAME_RE.match(f.name)
        if m:
            target = stems / (m.group("name").lower() + ".wav")
            f.replace(target)
            renamed.append(target.name)
    if r.returncode != 0 or not guitar.exists():
        raise EngineError("SEPARATE_FAILED", "audio-separator falhou ou não gerou guitar.wav",
                          {"raw": (r.stderr or "")[-600:]})
    progress(100, "separate ok")
    return {"stage": "separate", "cached": False, "mode": "model", "model": model,
            "elapsedSec": sep_seconds, "vramPeakMB": vram,
            "stems": sorted(p.name for p in stems.glob("*.wav"))}
