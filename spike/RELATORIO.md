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

Status: **OK** — MuScriptor small (padrão) + Basic Pitch (fallback) + beat_this (no mix).

| Motor | Situação | Tempo | Observações |
| :-- | :-- | :-- | :-- |
| **MuScriptor 0.4.0** (small, GPU) | ✅ (após aceite CC BY-NC + `hf auth login`, 16/12) | **111,5 s** só transcrever (114,9 s com download do `small`) → **0,24×** | 3 681 notas; **MIDI 40–86 = exatamente o range da guitarra** (E2–D#6); duração mediana 190 ms; VRAM pico **1 823 MB** (≈ 650 MB acima do baseline). JSON = eventos start/end (`spike/events_muscriptor_small.json`); MIDI (`muscriptor_small.mid`) traz **mapa de tempo com 133 mudanças** (133,6 → 119,2 → 105,1 → 98,8 BPM no início; track `distorted electric guitar`). |
| **Basic Pitch 0.4.0** (TensorFlow 2.14, CPU) | ✅ | **21,2 s** para 464 s → **0,046×** | TF não vê a GPU ("Could not find cuda drivers") — roda em CPU mesmo; 2 284 notas (durações medianas 232 ms, MIDI 33–102, 7 notas/min … 499/min conforme a seção); saídas: CSV 212 KB, MIDI 41 KB, `.npz` 70 MB (posteriores/bends). CSV não traz confiança por nota. |
| **beat_this 1.1.0** (GPU) — no stem de guitarra | ⚠️ instável | — | 1 041 beats; IOI mediano 0,38 s → "158 BPM", com IOIs misturando 0,60 s e 0,18 s (62→230 beats/min). Guitarra sozinha (sem bateria) confunde o tracker. |
| **beat_this 1.1.0** (GPU) — no `mix.wav` | ✅ com ressalva | **6,6 s** (28,2 s na 1ª vez com download de 77 MB do checkpoint) | 980 beats; IOI mediano 0,52 s → 115,4 BPM. **Ressalva:** 48 % dos IOIs são < 0,35 s (seções em tempo dobrado: 186–226 beats/min nos min 5–6); filtrando [0,2–1,2] s a mediana é 0,54 s (111 BPM) e em [0,35–1,2] s, 0,58 s (103 BPM) — o groove fica em ~104–111 BPM, e um BPM único não descreve a música. **Decisões: beat_this roda no mix (ou no stem de drums), nunca no stem de guitarra; e a grade de compasso deve vir do mapa de tempo do MIDI do MuScriptor (133 mudanças), não de um BPM fixo.** |

Achados de ambiente (importam para a F1):

- **Conflito de numpy no venv único:** `audio-separator 0.49.1` e `muscriptor 0.4.0` exigem `numpy>=2`; `basic-pitch` sobre TensorFlow 2.14 exige `numpy<2`. Com `numpy 1.26.4` os quatro importaram e rodaram (Basic Pitch incl.), mas é frágil → **F1.1 deve separar o venv do engine por área** (ex.: `engine/venvs/{core,separate,transcribe-bp}`) ou aceitar o pin e testar.
- TF 2.14 é de 2023 (basic-pitch 0.4.0); sem CUDA usável pelo TF. Para uso pessoal é aceitável (21 s).
- O pip também acusou conflito lateral: `onnx-weekly 1.25.0.dev…` (dependência do audio-separator) pede `ml_dtypes>=0.5.4` e `protobuf>=6.31.1`, e o basic-pitch/TF fixou `ml-dtypes 0.2.0` e `protobuf 4.25.9`. Não afetou o que rodou (separação e Basic Pitch funcionaram), mas reforça a decisão de venv separado por área.
- O `events.json` normalizado (258 KB) está em `data/WM8bTdBs-cw/spike/events.json` (formato do contrato: `notes[{startTime,endTime,midiNote,velocity,confidence}]`, `bpm`, `beats`).


**Comparação MuScriptor small × Basic Pitch (mesmo `guitar.wav`, 464 s):**

| Métrica | MuScriptor small | Basic Pitch 0.4.0 |
| :-- | :-- | :-- |
| Notas | **3 681** | 2 284 |
| Range MIDI | **40–86** (= E2–D#6, exatamente a guitarra) | 33–102 (fora do range da guitarra → provável falso positivo) |
| Duração mediana da nota | 190 ms | 232 ms |
| Top pitch classes | **E=1 368**, G=470, B=399, D=389, F#=262, A=245 → **E menor** (bate com Songsterr/ProChords) | D=436, E=433, G=393, B=303, F#=224 |
| Tempo/compasso | mapa de tempo (133 mudanças) embutido no MIDI | não tem (beat_this à parte) |
| Hardware | GPU, 0,65 GB VRAM | CPU (TF), 21 s |
| Notas por minuto | 133 → 934 (cresce nas seções pesadas) | 235 → 61 (cai nas seções pesadas) |

- Concordância entre os dois (mesmo pitch, onset ±50 ms): MuScriptor→BP 23,7 %, BP→MuScriptor 38,0 %, **F1 ≈ 29 %** → são transcrições bem divergentes; o range de altura dentro da guitarra e o centro tonal em E menor favorecem o **MuScriptor** como padrão (economia no editor). O Basic Pitch erra menos nas seções limpas? (as contagens/min divergem ao contrário — a validar com gabarito na F1.7).
- **Decisão:** MuScriptor (small) é o motor padrão; Basic Pitch + beat_this continua como fallback rápido/CPU. `events_muscriptor_norm.json` gerado por `spike/f0_compare.py` já no contrato `notes[]`.
- **Medium (testado em 16/12 após aceite):** **218,6 s** → **0,47×**; VRAM pico **3 290 MB** (~2,7 GB acima do baseline); 4 193 notas, duração mediana 140 ms, range 30–86 (só **11 notas** abaixo de E2 = 0,3 % — ruído, filtrar na tablatura); top classes E=1 366, B=701, D=629, G=493 (E menor). Concordância com o small: F1 ≈ **0,60** (p 0,56 / r 0,64); com o BP: F1 ≈ 0,26. Notas/min: 134, 279, 248, 453, 565, 725, 952, 837 (o medium mantém a densidade alta nas seções rápidas e no fim, onde o small caía).
  - **Decisão:** **small é o padrão** (0,24×, 0,65 GB VRAM); **medium fica como opção "refino"** (2× o tempo, 3,3 GB VRAM, +14 % notas, mais notas nas seções rápidas) — quem decide se vale a pena é o gabarito da F1.7. Ambos cabem nos 6 GB.
  - Script: `spike/f0_muscriptor_json.sh WM8bTdBs-cw medium` (mede VRAM a 1 Hz).

Scripts: `spike/f0_transcribe.sh`, `spike/f0_normalize.py`, `spike/f0_muscriptor.sh`, `spike/f0_compare.py`.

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


