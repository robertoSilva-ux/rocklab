# Backlog da Fase 2 (API local + banco + biblioteca) — revisto após a F1

Quadro Kanban: `rocklab` (cartões em `blocked` = gate). Este documento resume o que os cartões
contêm; a especificação detalhada está no corpo de cada um e o contrato do engine em
`docs/engine-contract.md`. A F1 deixou números e limitações em `docs/F1-resultados.md`.

## Ordem e dependências (F2)

| Cartão | Título | Depende de |
| :-- | :-- | :-- |
| **D1** | Decisões da F2 (motor, afinação sugerida, downbeat, instrumento, upload, MuScriptor 2×) | — |
| **F2.1** | Schema Prisma/SQLite (Song, Asset, Job, Transcription, NoteEvent, ChordEvent, LyricLine) + seed | F1.1 (done) |
| **F2.5** | engine: afinação sugerida pela tonalidade + `--bar-offset-beats` + `--instrument auto` | D1 |
| **F2.6** | engine: MuScriptor em passada única (cortar o 2× do transcribe) | D1 |
| **F2.7** | engine: pytest das etapas puras + fixtures (sem GPU, sem rede) | D1 |
| **F2.8** | engine: grafia enarmônica pelo tom + `confidence` heurística por nota | D1 |
| **F2.2** | API local (Fastify+Zod+Prisma): songs, jobs SSE, orquestração do engine, idempotência | F2.1, F1.7 (done), D1, F2.5 |
| **F2.3** | Regra do zero reprocessamento + stream com Range | F2.2 |
| **F2.4** | Frontend: biblioteca (status, progresso SSE, reprocessar, excluir) + placeholder do player | F2.3, D1 |

## O que mudou em relação ao que foi escrito antes da F1

- **F2.1** ganhou campos que a F1 mostrou necessários: `Song.tuning/capo/offsetMs`, `Transcription.beats`
  (lista de tempos do beat_this), `bpmMap`, `keyRoot/keyMode/keyCorrelation`, `model`,
  `NoteEvent.source`, `Job.errorCode/params`, e seed de dev sem GPU.
- **F2.2** fechou o desenho do runner (polling de `Job`, spawn do CLI, `PROGRESS` em stderr → SSE,
  mapeamento artefato JSON → tabelas, 1 job pesado por vez, retomada de jobs `running` no boot) e
  o payload da transcrição completa em `GET /api/songs/:id`.
- **F2.3** ficou com a regra “GET nunca cria Job” e o checklist de Range (206/416) mais o teste de
  contagem de `Job`.
- **F2.4** ganhou `/songs/:id` placeholder (metadados, tom, BPM, tuning, nº de compassos/notas,
  primeiros acordes e 1ª linha de letra) para provar que a API entrega tudo.
- **Novos cartões F2.5–F2.8** saíram das limitações medidas na F1: afinação/meio-tom (Little Wing é
  Eb menor), fase do downbeat, instrumento automático, o MuScriptor rodando 2× (json+midi), testes
  pytest e polimento de acordes/confiança.
- **F3 e F4** receberam no corpo uma seção “Notas da F1” apontando o que já existe
  (tab.alphatex validado, `tuning`, `wordTimings` só no LW, `confidence` nula hoje, etc.).

## D1 — perguntas para decidir antes da F2.2 (recomendações)

1. **Motor padrão** na API/UI: MuScriptor `small` (precisão, 0,24×, 0,65 GB VRAM) com `basic_pitch`
   como opção e `medium` como “refino”; *recomendo* manter `small` como padrão.
2. **Afinação automática** pela tonalidade (One → EADGBE; Little Wing → HALF_DOWN; Simple Man →
   EADGBE); *recomendo* implementar no engine com uma heurística simples e permitir trocar na UI.
3. **Fase do downbeat**: `--bar-offset-beats` no engine + `offsetMs` no player; *recomendo* começar
   manual (detecção automática depois).
4. **Instrumento**: flag manual hoje; *recomendo* heurística no engine (centroide/crest espectral) com
   valor sugerido e troca na UI.
5. **Upload de arquivo local**: *recomendo* deixar fora da F2.2 (só URL); o engine já aceita arquivo.
6. **MuScriptor 2×**: *recomendo* investigar no F2.6 se o MIDI (ou só json + beats do beat_this)
   preserva a qualidade; se não, manter as duas passadas e documentar o custo (One: ~223 s em vez de
   ~112 s).

Respostas vão para `docs/decisoes-f2.md` (D1).
