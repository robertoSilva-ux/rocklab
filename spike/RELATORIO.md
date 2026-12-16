# Relatório dos Spikes — Fase 0 (RockLab)

Máquina: `X99 K9S` — RTX 3050 (6 GB VRAM, driver 620.85.02), 31 GB RAM, 28 threads, ffmpeg 9.0.3, Python do sistema 3.14 → **venv do engine com Python 3.11.18** (`engine/.venv`).

Caso de teste desta rodada: **Metallica — One (Official Music Video)**, `https://youtu.be/WM8bTdBs-cw`.

---

## F0.1 — Ambiente + ingestão (yt-dlp + ffmpeg)

Status: **OK**.

| Item | Resultado |
| :-- | :-- |
| Python do engine | 3.11.18 (`/usr/bin/python3.11`), venv em `engine/.venv` |
| yt-dlp | 2026.12.12 (instalado via pip) |
| Download do vídeo | **4,8 s**; `video.mp4` 18,1 MB, 1080p (formatos 397+251, muxed com ffmpeg) |
| Bot check / PO token | **não apareceu** — o yt-dlp 2026.12.12 resolveu com o player `visionos` sem cookies nem plugin PO token |
| Extração `mix.wav` | **19,6 s**; 44,1 kHz, estéreo, `pcm_s16le`, loudnorm −16 LUFS (`I=-16 TP=-1.5 LRA=11`), 81,9 MB |
| Duração | 464,47 s (o vídeo tem 465 s; `video.info.json` confirma) |
| Metadados | `meta.json`: id `WM8bTdBs-cw`, título, canal Metallica, upload 2009-10-27, duração 465 s, thumbnail `video.jpg` |
| Custo | download+conversão ≈ **25 s** para 7min45s de música (≈ 0,05× a duração) |

Observações:

- Sem necessidade de `bgutil-ytdlp-pot-provider` nesta máquina/versão — mas o adapter deve manter a opção (o comportamento muda com frequência).
- Para o player, `video.mp4` já tem áudio embutido; o player vai usá-lo **mudo** e tocar `mix.wav`/`guitar.wav` pelo Web Audio (ADR-02).
- O parâmetro de loudness foi aplicado em passada única (`loudnorm` single-pass é medida adaptativa); para o pipeline final, usar duas passadas (medir → aplicar) se a fidelidade de timbre importar.

Script reproduzível: `spike/f0_ingest.sh` (`spike/f0_ingest.sh WM8bTdBs-cw data/WM8bTdBs-cw`).
