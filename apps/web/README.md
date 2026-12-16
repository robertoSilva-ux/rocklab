# apps/web

SPA do RockLab — React 19 + TypeScript + Vite 8. **F2.4 implementado** (biblioteca + importação +
progresso por SSE); o player (AlphaTab, WaveSurfer, braço virtual, letra sincronizada) é a Fase 3.

## Rodar

```bash
# terminal 1 — API (porta 5174)
cd apps/api && npm run dev

# terminal 2 — SPA (porta 5173, proxy /api → 5174)
cd apps/web && npm run dev      # http://127.0.0.1:5173
```

Build/checagem: `npm run build` (`tsc --noEmit && vite build`) e `npm run typecheck`.

## O que tem (F2.4)

- **Biblioteca** (`/`): cards com thumb (`/api/songs/:id/stream/thumbnail`), título, artista,
  duração, afinação e badge de status (`processing` com barra de progresso via
  `EventSource /api/songs/:id/events`, `ready`, `failed` com a mensagem do job).
- **Importar**: input de URL do YouTube (validação no cliente + `POST /api/songs`); mesma URL já
  existente leva à ficha da música sem criar job.
- **Ações**: *Reprocessar* (`POST /api/songs/:id/process {force:true}`, com confirmação) e *Excluir*
  (duas confirmações; apaga banco + `data/<sourceKey>/`).
- **Ficha da música** (`/songs/:id`): 6 etapas com status/progresso ao vivo por SSE; aviso de
  `needsReprocess`/`missingAssets` com botão de reprocessar; e uma **prévia do player (F3)** com os
  dados da transcrição atual (tom, BPM, compasso, nº de compassos/acordes, nº de notas na tab,
  afinação, motor+versão, assets, primeiros 8 acordes, primeira linha da letra, primeira nota
  string/casa). Nada de áudio/vídeo ainda — os arquivos já estão servidos com Range em
  `/api/songs/:id/stream/:kind`.

## Estrutura

- `src/api.ts` — tipos da resposta de `GET /api/songs/:id` + cliente `fetch` (`api.*`).
- `src/App.tsx` — roteador mínimo por `history.pushState` (sem dependência de router).
- `src/pages/LibraryPage.tsx` — biblioteca, importação, SSE por música em processamento.
- `src/pages/SongPage.tsx` — etapas ao vivo, banners, prévia da transcrição, reprocessar/excluir.
- `src/styles.css` — tema claro/escuro via `prefers-color-scheme`.

Notas para a F3: o relógio mestre será o `mix.wav` (vídeo mudo), a `tab.alphatex` vem de
`data/<sourceKey>/tab.alphatex` (ou do export) e o time-stretch lê a posição do worklet, não de
`AudioContext.currentTime`.
