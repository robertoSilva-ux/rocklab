# RockLab

**Estúdio de estudo de guitarra pessoal e local.** Recebe um vídeo do YouTube, isola a guitarra/violão, gera a **tablatura**, as **cifras** (acordes) e a **letra sincronizada**, e guarda tudo num banco local para que reabrir a música **não reprocesse nada**.

> Uso pessoal e não comercial. Open source sob licença MIT (o código; os conteúdos importados são de terceiros).

## Como deve funcionar

```
URL do YouTube ──► yt-dlp ──► demucs (htdemucs_6s) ──► guitar.wav
                                                       │
                     ┌─────────────────────────────────┼──────────────────────────────┐
                     ▼                                 ▼                              ▼
              transcrição (MuScriptor /          acordes (cifras)              letra (LRCLIB →
              Basic Pitch + beat_this)           a partir das notas            alinhamento → Whisper)
                     └─────────────────────────────────┴──────────────────────────────┘
                                             ▼
                                   banco (SQLite/Prisma) + arquivos em data/
                                             ▼
          player: vídeo (mudo) + áudio, aba Cifra (letra + acordes) e aba Tablatura (AlphaTab)
```

Abas do player, no mesmo relógio de áudio:

- **Cifra** — letra em corpo grande, acordes em cima, linha atual destacada, diagrama do acorde no braço virtual. Para acompanhar a **base**.
- **Tablatura** — pauta animada com cursor e notas destacadas. Para a **base** e o **solo**.

## Documentação

- [`docs/requisitos-v4.md`](docs/requisitos-v4.md) — requisitos, arquitetura, ADRs, modelo de dados, roadmap e critérios de aceite (v4, app pessoal).

## Status

Planejamento concluído (v4). Próximo passo: Fase 0 — spikes de viabilidade na máquina de desenvolvimento (RTX 3050 6 GB):

1. `yt-dlp` baixa o vídeo de teste;
2. separação da guitarra com `audio-separator` + Demucs `htdemucs_6s` (tempo/VRAM/vazamento);
3. transcrição com MuScriptor (small/medium) vs Basic Pitch + `beat_this`;
4. protótipo de reconhecimento de acordes + letra sincronizada via LRCLIB.

## Caso de teste

- Metallica — *One* (Official Music Video): `https://youtu.be/WM8bTdBs-cw` — usado como primeiro caso de teste (banda completa, base + solo, letra conhecida).

## Ambiente de desenvolvimento previsto

| Componente | Stack |
| :-- | :-- |
| API local | Node.js + TypeScript + Fastify/Express + Prisma + SQLite |
| Frontend | React + TypeScript + Vite + AlphaTab + WaveSurfer.js + AudioWorklet WSOLA próprio (time-stretch/loop/mixer) |
| Engine | Python 3.11/3.12 (venv próprio) em CLI: `import`, `separate`, `transcribe`, `chords`, `lyrics`, `arrange` |
| Dados | `rocklab.db` + `data/<videoId>/` (vídeo em cache, `mix.wav`, stems, `events.json`, `tab.alphatex`, `lyrics.lrc`) |

## Como rodar (desenvolvimento — Fase 1)

Pré-requisitos: Python 3.11/3.12, ffmpeg, `yt-dlp` (instalado no venv pelo Makefile) e GPU NVIDIA opcional.

```bash
make engine-install            # cria engine/.venv (py3.11) e instala engine + áudio/transcrição
engine/.venv/bin/hf auth login # só para o MuScriptor (aceite a licença CC BY-NC no HF antes)

# pipeline completo numa música (6 etapas, idempotente/retomável)
engine/.venv/bin/rocklab-engine process "https://youtu.be/WM8bTdBs-cw" --out data/WM8bTdBs-cw

# ou etapa por etapa
engine/.venv/bin/rocklab-engine transcribe data/WM8bTdBs-cw --model small --instrument distorted_electric_guitar
engine/.venv/bin/rocklab-engine chords     data/WM8bTdBs-cw
engine/.venv/bin/rocklab-engine lyrics     data/WM8bTdBs-cw
engine/.venv/bin/rocklab-engine arrange    data/WM8bTdBs-cw --tuning EADGBE
```

Saídas em `data/<songId>/`: `video.mp4`, `mix.wav`, `stems/*.wav`, `events.json` (notas), `beats.json`,
`chords.json`, `lyrics.json`/`lyrics.lrc`, `tab.json` + `tab.alphatex`, logs e `work/`.
O contrato da CLI (subcomandos, JSON, códigos de erro, cache) está em
[`docs/engine-contract.md`](docs/engine-contract.md). O código do engine está em `engine/rocklab_engine/`
(`ingest`, `separate`, `transcribe`, `chords`, `lyrics`, `arrange`, `cli`).

### Testes/verificações

- `make test` — compila o engine.
- `node validate-alphatex.js data/<id>/tab.alphatex` (pasta de scratch com `npm i @coderline/alphatab`)
  — valida a tablatura com o parser oficial do alphaTab.
- Resultados dos spikes e das medições de tempo/VRAM: `spike/RELATORIO.md`.

## Licença

MIT — veja [`LICENSE`](LICENSE).
