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

---

## F0.3 — Transcrição (MuScriptor vs Basic Pitch + beat_this)

Status: **parcial** — Basic Pitch + beat_this OK; **MuScriptor bloqueado por licença HF (ação do Roberto)**.

| Motor | Situação | Tempo | Observações |
| :-- | :-- | :-- | :-- |
| **MuScriptor 0.4.0** (small) | ❌ não baixou pesos | falha em 3,2 s | Pede aceite em `https://huggingface.co/MuScriptor/muscriptor-small` + `HF_TOKEN`. Instalado; instrumentos disponíveis incluem `distorted_electric_guitar`, `clean_electric_guitar`, `acoustic_guitar`. **Pendência: Roberto aceitar a licença CC BY-NC e rodar `hf auth login` (ou exportar `HF_TOKEN`).** |
| **Basic Pitch 0.4.0** (TensorFlow 2.14, CPU) | ✅ | **21,2 s** para 464 s → **0,046×** | TF não vê a GPU ("Could not find cuda drivers") — roda em CPU mesmo; 2 284 notas (durações medianas 232 ms, MIDI 33–102, 7 notas/min … 499/min conforme a seção); saídas: CSV 212 KB, MIDI 41 KB, `.npz` 70 MB (posteriores/bends). CSV não traz confiança por nota. |
| **beat_this 1.1.0** (GPU) — no stem de guitarra | ⚠️ instável | — | 1 041 beats; IOI mediano 0,38 s → "158 BPM", com IOIs misturando 0,60 s e 0,18 s (62→230 beats/min). Guitarra sozinha (sem bateria) confunde o tracker. |
| **beat_this 1.1.0** (GPU) — no `mix.wav` | ✅ | **6,6 s** (28,2 s na 1ª vez com download de 77 MB do checkpoint) | 980 beats; IOI mediano 0,52 s → **115,4 BPM** (One é ~112–115; Chordify lista 115). **Decisão: beat_this roda no mix (ou no stem de drums), nunca no stem de guitarra.** |

Achados de ambiente (importam para a F1):

- **Conflito de numpy no venv único:** `audio-separator 0.49.1` e `muscriptor 0.4.0` exigem `numpy>=2`; `basic-pitch` sobre TensorFlow 2.14 exige `numpy<2`. Com `numpy 1.26.4` os quatro importaram e rodaram (Basic Pitch incl.), mas é frágil → **F1.1 deve separar o venv do engine por área** (ex.: `engine/venvs/{core,separate,transcribe-bp}`) ou aceitar o pin e testar.
- TF 2.14 é de 2023 (basic-pitch 0.4.0); sem CUDA usável pelo TF. Para uso pessoal é aceitável (21 s).
- O pip também acusou conflito lateral: `onnx-weekly 1.25.0.dev…` (dependência do audio-separator) pede `ml_dtypes>=0.5.4` e `protobuf>=6.31.1`, e o basic-pitch/TF fixou `ml-dtypes 0.2.0` e `protobuf 4.25.9`. Não afetou o que rodou (separação e Basic Pitch funcionaram), mas reforça a decisão de venv separado por área.
- O `events.json` normalizado (258 KB) está em `data/WM8bTdBs-cw/spike/events.json` (formato do contrato: `notes[{startTime,endTime,midiNote,velocity,confidence}]`, `bpm`, `beats`).

Scripts: `spike/f0_transcribe.sh`, `spike/f0_normalize.py`.

---

## F0.4 — Cifras por janela + letra sincronizada (LRCLIB)

Status: **OK (mecanismo) / acurácia fraca nas cifras** — documento para a F1.5 melhorar.

**Letra (LRCLIB):**

- Busca `GET /api/search?track_name=One&artist_name=Metallica` (com `User-Agent: RockLab/0.1 (...)`): 20 resultados; escolhido o `id=8019152` (álbum *Freeze 'Em All*, `duration=464.0` s) que casa com `mix.wav` (464,47 s) com 0,47 s de diferença.
- `GET /api/get/8019152`: `syncedLyrics` presente (44 linhas; primeira em 01:46.06, última em 05:23.02), `hasWordSync: false`, `hasLyricsfile: true` (o lyricsfile traz `start_ms`/`end_ms` por linha). Salvo em `data/WM8bTdBs-cw/spike/lyrics.lrc`.
- Conclusão: o casamento por duração ±2 s funciona para One; o `syncedLyrics`/`lyricsfile` do LRCLIB é bom o suficiente para a faixa de letra.

**Acordes (protótipo a partir dos eventos do Basic Pitch, `spike/f0_chords.py`):**

- Grade: 205 compassos a partir do `beats_mix.txt` (beat 0,520 s → **bar 2,08 s, BPM 115,4**).
- Por compasso: classes de altura ponderadas por sobreposição × velocity, casadas por dot product com 8 qualidades × 12 raízes, com "stickiness" (só troca se o ganho > 0,10).
- Resultado: **sequência ruidosa** — `Bm Gmaj7×5 D Gsus2 Bsus4 Bm G×4 Dmaj7×2 …`; aparecem `Gsus2`, `Bsus4`, `Fmaj7×17` etc. Confiança média **0,05**. Funciona mecanicamente (205 compassos, 100% cobertos, JSON em `chords.json`), mas a acurácia é fraca.
- Por que: a mixagem distorcida gera transcrição saturada (2 284 notas) com pouca separação de vozes; o vocabulário e o score do protótipo não usam a nota do baixo nem priors harmônicos.
- **Pistas para a F1.5:** usar `bass.wav` (e a nota mais grave da guitarra) para a fundamental; janela por tempo (2 tempos) além do compasso; pré-selecionar vocabulário (maj, min, 7, m7, sus4 — sem `maj7/sus2/dim` exóticos); penalidade de troca maior; comparar contra a progressão de referência (ProChords lista Em / C / D; Songsterr: E minor, E standard). Se ainda ficar ruim: modelo dedicado atrás da mesma interface (ADR-05).
- **Tom/afinação:** classes de altura por peso: **D 21,7 % · G 18,3 % · B 14,9 % · E 14,5 % · F# 11,4 % · A 8,6 % · F 4,0 %** — conjunto compatível com E menor/E dórico (Em–C–D: E G B C D F# A). Confere com Songsterr (E minor, E standard) → **para a One não há meio-tom abaixo**; a afinação padrão EADGBE serve. (Ainda assim, o pipeline deve guardar `tuning` e oferecer meio-tom abaixo, porque outras músicas terão.)


