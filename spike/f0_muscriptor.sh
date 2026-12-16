#!/usr/bin/env bash
# F0.3 (continuação) — MuScriptor no guitar.wav: JSON (se faltar), MIDI (tempo map) e VRAM.
# Uso: spike/f0_muscriptor.sh [VIDEO_ID] [small|medium]
set -uo pipefail
cd "$(dirname "$0")/.."

VID="${1:-WM8bTdBs-cw}"
MODEL="${2:-small}"
OUT="data/$VID"
GTR="$OUT/stems/guitar.wav"
S="$OUT/spike"
VENV="engine/.venv"
INST="distorted_electric_guitar"

mkdir -p "$S"
if [ ! -f "$S/events_muscriptor_${MODEL}.json" ]; then
  echo "== json ($MODEL)"
  "$VENV/bin/muscriptor" transcribe "$GTR" -f json -o "$S/events_muscriptor_${MODEL}.json" \
    --model "$MODEL" --instruments "$INST" > "$S/muscriptor_${MODEL}_json.log" 2>&1
fi

VRAM_LOG="$S/vram_muscriptor_${MODEL}.log"
: > "$VRAM_LOG"
( while true; do nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits >> "$VRAM_LOG"; sleep 1; done ) &
MON=$!
trap 'kill $MON 2>/dev/null || true' EXIT

echo "== midi ($MODEL)"
START=$(date +%s)
"$VENV/bin/muscriptor" transcribe "$GTR" -f midi -o "$S/muscriptor_${MODEL}.mid" \
  --model "$MODEL" --instruments "$INST" > "$S/muscriptor_${MODEL}_midi.log" 2>&1
RC=$?
END=$(date +%s)
kill $MON 2>/dev/null || true
echo "exit=$RC elapsed=$((END-START))s"
grep -E "transcribe total" "$S/muscriptor_${MODEL}_midi.log" | tail -1
echo "VRAM pico (MB): $(sort -n "$VRAM_LOG" | tail -1)"
ls -la "$S/muscriptor_${MODEL}.mid" 2>/dev/null
