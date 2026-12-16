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

---

## F0.2 — Separação da guitarra (audio-separator + Demucs htdemucs_6s, RTX 3050 6 GB)

Status: **OK**.

| Item | Resultado |
| :-- | :-- |
| Stack | `audio-separator 0.49.1`, `torch 2.11.0+cu128` (CUDA 12.8), `onnxruntime` (só para o import do módulo) |
| Modelo | `htdemucs_6s.yaml` (Demucs v4, 6 stems) — checkpoint de 53 MB baixado em `data/models/` |
| Tempo | **93 s** para 464 s de áudio → **0,20× a duração** (≈ 1 minuto e meio por música de 7min45) |
| VRAM | pico **2 117 MB** medido a 1 Hz (o baseline da máquina, com o Ollama carregado, fica ~1 100 MB → ≈ **1 GB** do modelo) |
| Saída | `guitar.wav`, `vocals.wav`, `drums.wav`, `bass.wav`, `other.wav`, `piano.wav` (44,1 kHz estéreo; 82 MB cada em WAV) |
| Níveis (mean/peak) | mix −16,8/−1,5 dB; guitar −21,3/−1,5; vocals −25,1/−1,5; drums −21,6/−1,4; bass −34,0/−9,6; **piano −82,5 dB** (silêncio — coerente com metal); other −42,4 |
| Catálogo | `audio-separator --list_models` (172 modelos): **só o `htdemucs_6s` tem stem de guitarra**. Os BS/Mel-RoFormer do catálogo são vocais/2-stems (sem guitarra) → para usar um BS-RoFormer de guitarra seria preciso um checkpoint externo ao catálogo (fora do escopo da F0) |

Observações:

- `audio-separator` base (pip sem extras) não instala `onnxruntime`, e o módulo importa `onnxruntime` no topo mesmo para Demucs → foi instalado `onnxruntime` (CPU) por fora, sem reinstalar o torch.
- Primeira execução falhou porque `AUDIO_SEPARATOR_MODEL_DIR` precisa existir (`mkdir -p data/models`); o script já cria.
- Modo "só violão" (sem separação): custo ≈ 0 s (cópia de arquivo) — a economia de GPU é de ~90 s por música.
- **Avaliação subjetiva pendente**: o agente não escuta; o `guitar.wav` da *One* está em `data/WM8bTdBs-cw/stems/guitar.wav` para o Roberto ouvir e anotar o vazamento (voz/bateria). O piano saiu praticamente mudo, o que confirma que o 6s funcionou bem nesse caso.

Script reproduzível: `spike/f0_separate.sh`; log em `data/WM8bTdBs-cw/spike/separate.log` e VRAM em `data/WM8bTdBs-cw/spike/vram_sep.log`.

