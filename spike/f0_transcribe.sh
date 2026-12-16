#!/usr/bin/env bash
# F0.3 — spike de transcrição: MuScriptor (requer HF_TOKEN) e Basic Pitch + beat_this
# Uso: spike/f0_transcribe.sh [VIDEO_ID]
set -uo pipefail
cd "$(dirname "$0")/.."

VID="${1:-WM8bTdBs-cw}"
OUT="data/$VID"
GTR="$OUT/stems/guitar.wav"
VENV="engine/.venv"
S="$OUT/spike"
mkdir -p "$S/bp" "$S/bp_out"

# --- MuScriptor (small) — precisa de HF_TOKEN com a licença CC BY-NC aceita ------
echo "== MuScriptor (small, distorted_electric_guitar)"
if [ -n "${HF_TOKEN:-}" ]; then
  /usr/bin/time -f "tempo: %e s" "$VENV/bin/muscriptor" transcribe "$GTR" \
    -f json -o "$S/events_muscriptor.json" --model small --instruments distorted_electric_guitar \
    2>&1 | tail -3
else
  echo "  PULADO: sem HF_TOKEN. Aceite https://huggingface.co/MuScriptor/muscriptor-small e faça login (hf auth login)."
fi

# --- Basic Pitch + beat_this ----------------------------------------------------
echo "== Basic Pitch (TF/CPU)"
cp "$GTR" "$S/bp/guitar.wav"
/usr/bin/time -f "tempo: %e s" "$VENV/bin/basic-pitch" "$S/bp_out" "$S/bp/guitar.wav" \
  --save-midi --save-note-events --save-model-output 2>&1 | grep -E "Saved|tempo:" | tail -3

echo "== beat_this (no mix: stem de guitarra sem bateria instabiliza o tracker)"
/usr/bin/time -f "tempo: %e s" "$VENV/bin/beat_this" "$OUT/mix.wav" -o "$S/beats_mix.txt" --gpu 0 2>&1 | tail -1

echo "== normalizar"
"$VENV/bin/python" spike/f0_normalize.py "$OUT"
