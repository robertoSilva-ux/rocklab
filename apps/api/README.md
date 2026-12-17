# apps/api

API local do RockLab — **F2.1–F2.3 implementados** (Node 24 + TypeScript + Fastify 5 + Zod + Prisma 7/SQLite).

## Rodar

```bash
cd apps/api
cp .env.example .env        # DATABASE_URL="file:../../rocklab.db" (banco na raiz do repo)
npm install
npx prisma migrate dev      # aplica as migrations (no banco da raiz)
npm run seed                # dados de dev FAKE (sem GPU) — opcional
npm run dev                 # http://127.0.0.1:5174
```

O loop do runner (polling de 1 s em `Job`, 1 job pesado por vez) roda dentro do mesmo processo:
`import → separate → transcribe → chords → lyrics → arrange` via `engine/.venv/bin/rocklab-engine`
(`ROCKLAB_ENGINE_BIN` para sobrescrever; `ROCKLAB_DATA_DIR` idem para `data/`).

## Rotas

| Rota | O que faz |
| :-- | :-- |
| `GET /api/health` | `{ ok, dataDir }` |
| `POST /api/songs {url}` | cria a Song (chave = vídeoId) e enfileira as 6 etapas; mesma URL → `200 { created:false }` sem job novo |
| `GET /api/songs` | lista com status, thumb e job ativo |
| `GET /api/songs/:id` | música + assets + jobs + **transcrição atual** (notes com string/fret, chords, beats, bpmMap, key) + letras + `needsReprocess`/`missingAssets` |
| `POST /api/songs/:id/process {force?, engine?, model?, instrument?, tuning?, capo?, skipSeparate?}` | (re)enfileira as etapas pendentes/faltantes — **única porta que enfileira** |
| `PATCH /api/songs/:id {offsetMs?, capo?}` | persiste ajustes do player (offset vídeo↔áudio, capo); devolve a ficha completa |
| `GET /api/songs/:id/tab` | tablatura do player (F3.2): `{alphatex, tab}` lidos de `tab.alphatex`/`tab.json`; leitura pura, sem Job; 404 `TAB_NOT_READY` se ainda não houver ARRANGE |
| `DELETE /api/songs/:id` | apaga registros (cascade) + `data/<sourceKey>/` |
| `GET /api/songs/:id/events` | SSE: `snapshot`, `progress`, `done` (+ heartbeat 15 s) |
| `GET /api/songs/:id/stream/:kind` | mídia (`video`, `mix`, `guitar`, `vocals`, …, `thumbnail`) com **Range** (206/416) |

Regra de ouro (F2.3): **`GET` nunca cria `Job`**; abrir música pronta é leitura pura; se faltar arquivo,
`needsReprocess=true` + `missingAssets`.

Assets: `VIDEO` (`video.mp4`), **`VIDEO_MUTE`** (`video_mute.mp4`, vídeo sem faixa de áudio — o player
usa este para a correção de sincronia por `playbackRate`, ver `docs/engine-contract.md` F3.1),
`MIX`, `GUITAR`, `VOCALS`, `DRUMS`, `BASS`, `PIANO`, `OTHER`. Para músicas antigas:
`npm run backfill:video-mute` (remux `-an` + Asset `VIDEO_MUTE`).

## Testes

```bash
npm test          # 8 testes (node:test) — banco SQLite temporário + runner fake, sem GPU/rede
npm run typecheck
```

Cobrem: validação de URL, fluxo completo POST→6 jobs→ready (notas/acordes/letra), idempotência da
mesma URL, `force` criando versão nova de Transcription, Range 206/416/200, `needsReprocess`,
SSE de música pronta, falha propagando (`INVALID_URL` → `BLOCKED_BY_PREVIOUS`), `DELETE`, e
`requeueOrphanJobs` no boot.


## Edição humana, versões e exportações (F4.1–F4.3)

Novas rotas (implementadas em `src/edits.ts`; geradores em `src/tabBuilder.ts` e `src/exports.ts`;
migração `lyric_revisions` adiciona `LyricRevision`):

| Rota | O que faz |
| :-- | :-- |
| `GET /api/songs/:id/transcriptions` | lista as versões da transcrição (`currentVersion`, `edited`, `parentId`, contagens, data) |
| `PUT /api/songs/:id/tab` | `{baseVersion, notes[]}` → cria **nova Transcription** (version+1, `parentId` = anterior, notas `source: manual`, copia acordes/metadados), ativa como corrente e regrava `tab.alphatex`, `tab.json` e `score.musicxml`; `409 VERSION_CONFLICT` se a base não é a corrente |
| `POST /api/songs/:id/transcriptions/:version/activate` | torna uma versão antiga corrente (o player e as exportações passam a usá-la) e regrava os derivados |
| `POST /api/songs/:id/chords` · `PATCH /api/chords/:chordId` · `DELETE /api/chords/:chordId` | cria/edita/apaga acorde (`source: manual`, compasso calculado pela grade quando omitido) |
| `PUT /api/songs/:id/lyrics` | substitui as linhas e grava um snapshot em `LyricRevision` (na 1ª edição grava **v0 = original**); devolve `{revision, lyrics}` |
| `GET /api/songs/:id/lyrics/revisions` · `POST /api/songs/:id/lyrics/revisions/:version/restore` | histórico de letras e restauração (cria nova revisão; aceita v0) |
| `GET /api/songs/:id/export` | lista os 7 formatos (o `pdf` é gerado no navegador) |
| `GET /api/songs/:id/export/:fmt` | `alphatex` · `musicxml` (3.1, pauta de tablatura: clef TAB + 6 linhas + afinação, `<technical><string>/<fret>`, técnicas) · `mid` (SMF tipo 1, 480 TPQ, 2 tracks, programa 29, mapa de tempo) · `json` (rocklab-study/1: song + transcription + lyrics + tab + alphatex) · `txt` (cifra por compasso + letra com cifras) · `lrc`; `Content-Disposition: attachment; filename="<sourceKey>-v<version>.<ext>"` |

O `GET /api/songs/:id` passou a incluir `transcription.parentId` e `chord.id`, e a usar a
**transcrição corrente** (`Song.currentTranscriptionId`; fallback para a de maior versão).
Os derivados da versão corrente também ficam no diretório da música (`tab.alphatex`, `tab.json`,
`score.musicxml`). Testes em `test/edits.test.ts` (13 no total com `npm test`).
