#!/usr/bin/env bash
# F0.2 — spike de separação: Demucs htdemucs_6s via audio-separator
# Uso: spike/f0_separate.sh [VIDEO_ID]   (espera data/<id>/mix.wav)
set -euo pipefail
cd "$(dirname "$0")/.."

VID="${1:-WM8bTdBs-cw}"
OUT="data/$VID"
VENV="engine/.venv"
export AUDIO_SEPARATOR_MODEL_DIR="$PWD/data/models"

mkdir -p "$OUT/stems" "$OUT/spike" data/models
VRAM_LOG="$OUT/spike/vram_sep.log"
LOG="$OUT/spike/separate.log"
: > "$VRAM_LOG"

# mede VRAM a cada 1 s enquanto a separação roda
( while true; do nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits >> "$VRAM_LOG"; sleep 1; done ) &
MON=$!
trap 'kill $MON 2>/dev/null || true' EXIT

START=$(date +%s)
"$VENV/bin/audio-separator" "$OUT/mix.wav" -m htdemucs_6s.yaml \
  --output_dir "$OUT/stems" --output_format WAV --log_level info > "$LOG" 2>&1 || { echo "FALHOU"; tail -30 "$LOG"; exit 1; }
END=$(date +%s)
kill $MON 2>/dev/null || true

echo "elapsed=$((END-START))s"
ls -la "$OUT/stems"
echo "VRAM pico (MB): $(sort -n "$VRAM_LOG" | tail -1)"
