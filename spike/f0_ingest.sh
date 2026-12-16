#!/usr/bin/env bash
# F0.1 — spike de ingestão: baixa o vídeo de teste e extrai mix.wav
# Uso: spike/f0_ingest.sh [VIDEO_ID] [saída]
set -euo pipefail
cd "$(dirname "$0")/.."

VID="${1:-WM8bTdBs-cw}"
OUT="${2:-data/$VID}"
VENV="engine/.venv"
YTDLP="$VENV/bin/yt-dlp"

mkdir -p "$OUT"

echo "[1/3] yt-dlp $VID → $OUT/video.mp4 (melhor vídeo <= 1080p + áudio)"
"$YTDLP" -f "bv*[height<=1080]+ba/b[height<=1080]" --merge-output-format mp4 --no-playlist \
  -o "$OUT/video.%(ext)s" --write-info-json --write-thumbnail --convert-thumbnails jpg \
  "https://youtu.be/$VID"

echo "[2/3] ffmpeg video.mp4 → mix.wav (44.1 kHz, estéreo, loudnorm -16 LUFS)"
ffmpeg -hide_banner -loglevel error -y -i "$OUT/video.mp4" -vn \
  -af loudnorm=I=-16:TP=-1.5:LRA=11 -ar 44100 -ac 2 -c:a pcm_s16le "$OUT/mix.wav"

echo "[3/3] meta.json"
"$VENV/bin/python" - "$OUT" <<'PY'
import json, sys
out = sys.argv[1]
i = json.load(open(f"{out}/video.info.json"))
meta = {k: i.get(k) for k in ("id","title","channel","channel_id","uploader","duration","upload_date","view_count","thumbnail","webpage_url")}
json.dump(meta, open(f"{out}/meta.json","w"), ensure_ascii=False, indent=2)
print("duração:", meta["duration"], "s |", meta["title"], "—", meta["channel"])
PY

ffprobe -v error -show_entries format=duration,size -show_entries stream=codec_name,channels,sample_rate \
  -of default=nw=1 "$OUT/mix.wav"
