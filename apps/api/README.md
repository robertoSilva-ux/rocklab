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
| `DELETE /api/songs/:id` | apaga registros (cascade) + `data/<sourceKey>/` |
| `GET /api/songs/:id/events` | SSE: `snapshot`, `progress`, `done` (+ heartbeat 15 s) |
| `GET /api/songs/:id/stream/:kind` | mídia (`video`, `mix`, `guitar`, `vocals`, …, `thumbnail`) com **Range** (206/416) |

Regra de ouro (F2.3): **`GET` nunca cria `Job`**; abrir música pronta é leitura pura; se faltar arquivo,
`needsReprocess=true` + `missingAssets`.

## Testes

```bash
npm test          # 8 testes (node:test) — banco SQLite temporário + runner fake, sem GPU/rede
npm run typecheck
```

Cobrem: validação de URL, fluxo completo POST→6 jobs→ready (notas/acordes/letra), idempotência da
mesma URL, `force` criando versão nova de Transcription, Range 206/416/200, `needsReprocess`,
SSE de música pronta, falha propagando (`INVALID_URL` → `BLOCKED_BY_PREVIOUS`), `DELETE`, e
`requeueOrphanJobs` no boot.
