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
| Frontend | React + TypeScript + Vite + AlphaTab + WaveSurfer.js + `@soundtouchjs/core` |
| Engine | Python 3.11/3.12 (venv próprio) em CLI: `import`, `separate`, `transcribe`, `chords`, `lyrics`, `arrange` |
| Dados | `rocklab.db` + `data/<videoId>/` (vídeo em cache, `mix.wav`, stems, `events.json`, `tab.alphatex`, `lyrics.lrc`) |

## Licença

MIT — veja [`LICENSE`](LICENSE).
