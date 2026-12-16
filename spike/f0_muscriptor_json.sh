#!/usr/bin/env bash
# F0.3 — MuScriptor JSON com monitor de VRAM (genérico: VIDEO_ID MODELO)
# Uso: spike/f0_muscriptor_json.sh WM8bTdBs-cw medium
set -uo pipefail
cd "$(dirname "$0")/.."

VID="${1:-WM8bTdBs-cw}"
MODEL="${2:-medium}"
OUT="data/$VID"
S="$OUT/spike"
VENV="engine/.venv"
mkdir -p "$S"

VRAM_LOG="$S/vram_muscriptor_${MODEL}.log"
: > "$VRAM_LOG"
( while true; do nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits >> "$VRAM_LOG"; sleep 1; done ) &
MON=$!
trap 'kill $MON 2>/dev/null || true' EXIT

START=$(date +%s)
"$VENV/bin/muscriptor" transcribe "$OUT/stems/guitar.wav" -f json \
  -o "$S/events_muscriptor_${MODEL}.json" --model "$MODEL" \
  --instruments distorted_electric_guitar > "$S/muscriptor_${MODEL}_json.log" 2>&1
RC=$?
END=$(date +%s)
kill $MON 2>/dev/null || true
echo "exit=$RC elapsed=$((END-START))s"
grep -E "transcribe total|OutOfMemory|out of memory|Error" "$S/muscriptor_${MODEL}_json.log" | tail -2
echo "VRAM pico (MB): $(sort -n "$VRAM_LOG" | tail -1)"
ls -la "$S/events_muscriptor_${MODEL}.json" 2>/dev/null
