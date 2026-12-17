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
- **Estudo ativo** (F3.4) — velocidade 50–100 % sem mudar o tom (WSOLA num AudioWorklet próprio), loop A–B com marcadores arrastáveis na waveform, mixer mix/guitarra/voz; vídeo, letra e cifra seguem o relógio do worklet.
- **Editor** (F4.1/F4.2, `/songs/:id/edit`) — corrigir notas da tablatura (corda/casa/altura com dedilhado local, slot, duração, técnicas bend/slide/hammer/pull/ghost, inserir/apagar, ouvir a nota, desfazer/refazer) e letra/cifra (texto, tempos, offset ±100/500 ms, dividir/juntar linha, acordes criar/editar/apagar, confiança visível). Cada save cria uma versão nova; as anteriores ficam acessíveis e ativáveis; a letra tem revisões restauráveis.
- **Exportações** (F4.3, na ficha da música) — AlphaTex, MusicXML (pauta de tablatura), MIDI (SMF tipo 1 com mapa de tempo), JSON completo, cifra+letra `.txt`, `.lrc` e **PDF** (jsPDF + svg2pdf; tablatura desenhada em SVG próprio).

## Documentação

- [`docs/requisitos-v4.md`](docs/requisitos-v4.md) — requisitos, arquitetura, ADRs, modelo de dados, roadmap e critérios de aceite (v4, app pessoal).
- [`docs/aceite.md`](docs/aceite.md) — **aceite final das Fases 0–4** com números medidos, evidências e pendências.
- [`docs/spike-timbre.md`](docs/spike-timbre.md) — spike F4.5 (perfil de timbre nas 3 músicas; não integrado).
- [`docs/engine-contract.md`](docs/engine-contract.md), [`docs/F1-resultados.md`](docs/F1-resultados.md), [`docs/decisoes-f2.md`](docs/decisoes-f2.md), [`docs/testes.md`](docs/testes.md).
- `apps/api/README.md` e `apps/web/README.md` — contrato das rotas e notas de cada fase do app.
- Capturas em `docs/capturas/` (player com estudo ativo, editor de tablatura, editor de cifra & letra, páginas do PDF).

## Status

**Fases 0–4 concluídas** (17/12/2026) — do pipeline CLI ao editor e às exportações, com 3 músicas
reais processadas (Metallica — One, Hendrix — Little Wing, Lynyrd Skynyrd — Simple Man live) no
SQLite local. Resumo do que está pronto:

- **Pipeline** (`engine/`): yt-dlp → Demucs 6s → MuScriptor (fallback Basic Pitch+beat_this) →
  cifras (Viterbi diatônico) → letra (LRCLIB ou alinhamento forçado) → tablatura AlphaTex
  (Viterbi de digitação, afinação sugerida por encaixe de notas, downbeat manual).
  Tempos medidos na RTX 3050 6 GB: LW 123 s (0,84×), SM 272 s (0,63×), One ~6 min (0,78×).
- **API** (Fastify + Prisma/SQLite): biblioteca, jobs com fila em SQLite + SSE, cache/“não
  reprocessar” (GET nunca enfileira), streaming com Range, tab (alphaTex/tab.json), versões
  (ativar), acordes, letra com revisões, exportações.
- **Web** (React/Vite): biblioteca, ficha, player (vídeo mudo + áudio worklet; abas Cifra e
  Tablatura; braço virtual; velocidade/loop/mixer; diagnósticos e medições) e editor.
- **Aceite**: sincronia ≤ 40 ms em 10 pontos nas 3 músicas (0 ms no vídeo e na tab a 1×;
  ≤ 16 ms a 50 %), loop A–B com erro 0,000 ms em 10 repetições, 0 job novo ao reabrir,
  exportações validadas em alphaTab/music21/mido/PDF. Detalhes e **pendência do gabarito manual
  de ≥ 80 % das notas** em [`docs/aceite.md`](docs/aceite.md).

Capturas: `docs/capturas/player-estudo.png`, `editor-tablatura.png`, `editor-cifra-letra.png`,
`pdf-cifra.png`, `pdf-tablatura.png`.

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

### App completo (API + web)

```bash
# API (porta 5174) — Fastify + Prisma/SQLite; copie .env.example para .env se ainda não existir
cd apps/api && npm install && npx prisma migrate dev && npm run dev

# Web (porta 5173) — Vite; abra http://127.0.0.1:5173
cd apps/web && npm install && npm run dev
```

- Player: `http://127.0.0.1:5173/songs/<id>/player` (tecla **D** abre os diagnósticos e as medições).
- Editor: `http://127.0.0.1:5173/songs/<id>/edit`.
- Exportações: botões na ficha da música (`/songs/<id>`).

### Testes/verificações

- `make test` — compila o engine e roda os 48 testes pytest.
- `cd apps/api && npm test` — 13 testes (fluxo, cache/0 job, tab, versões/edições, exportações).
- `cd apps/web && npm run build` — `tsc --noEmit` + build Vite.
- Parser oficial do alphaTab para validar `tab.alphatex`/export `.alphatex`:
  `@coderline/alphatab/core` (`new importer.AlphaTexImporter()`), usado via Node — ver `docs/aceite.md`.
- Resultados dos spikes e medições: `spike/RELATORIO.md`, `docs/F1-resultados.md`, `docs/aceite.md`.

## Licença

MIT — veja [`LICENSE`](LICENSE).
