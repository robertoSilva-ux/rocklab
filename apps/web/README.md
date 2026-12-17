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


## Player (F3.1)

Rota `/songs/:id/player` (botão **▶ Abrir player** na ficha quando `status=ready`):

- `<video muted>` com `video_mute.mp4` (asset `VIDEO_MUTE`; fallback `VIDEO`) + áudio por **Web Audio**
  (`src/player/audioEngine.ts`): `mix.wav` e `guitar.wav` são `AudioBufferSourceNode`s criados no
  **mesmo instante** (mesmo `ctxStart`/offset) com `GainNode` próprio — trocar Mix ↔ Guitarra é só
  mexer no ganho, sem cortar o som nem perder o tempo, e prepara o mixer da F3.4.
- **Relógio mestre = o áudio** (`ctx.currentTime`); o loop `requestAnimationFrame` compara
  `video.currentTime` com `alvo = posiçãoDoÁudio + offsetMs/1000`:
  - erro ≤ 25 ms: nada; 25–400 ms: **ajuste fino de `playbackRate`** (ganho 2, até ±25 % — possível
    porque o vídeo é mudo/sem faixa de áudio); > 400 ms: busca dura com cooldown de 800 ms;
  - pausado: vídeo é pausado e realinhado a cada mudança de posição/offset.
  - buscar tocando pausa os dois, faz o seek e retoma **juntos** (o decoder do vídeo leva ~100 ms
    para retomar; sem isso o áudio abria ~140 ms de vantagem a cada busca).
- Waveform com `wavesurfer.js` 8.1.2 (BSD-3-Clause): picos calculados do buffer já decodificado
  (sem segundo decode), clique/arraste busca (`interaction`), cursor próprio sobreposto.
- Transporte: tocar/pausar, ±5 s, atalhos `espaço`, `←/→` (5 s), `D` (diagnóstico); offset em ms
  (−50/−10/+10/+50 + campo) com `PATCH /api/songs/:id` (debounce 350 ms) — **sobrevive a reload**.
- **Diagnóstico (tecla D)**: painel ao vivo (áudio, vídeo, Δ, correções) + **Medir sincronia (10
  pontos)** — pausa, busca δ no meio de cada décimo da música, espera `seeked` e mede
  `Δ = vídeo − (áudio + offset)`; botão e `await window.rocklabPlayer.measureSync()` no console.
  `window.rocklabPlayer` também expõe `seek/play/pause/togglePlay/getState/setOffsetMs/setSource`.

### Nota de verificação (bancada)

O Chrome do harness (`headless=new`, sem dispositivo de áudio) **não toca mídia** (qualquer `<video>`
fica em `readyState=0`; `play()` nunca resolve) — não é bug do app. A verificação real foi feita
subindo o Chrome for Testing da máquina com `--mute-audio --autoplay-policy=no-user-gesture-required
--remote-debugging-port=9333` e um cliente CDP mínimo em
`~/.hermes/cache/scratch/cdp/cdp.mjs` (`nav | eval | click | shot`). Resultado com o Little Wing:
10 pontos `max |Δ| = 0,0 ms`; tocando, Δ entre −6 e +4 ms com 0 correções duras; offset 150 ms
persistiu após reload; clique na waveform tocando pulou para 74,3 s com Δ 1,3 ms.


## Aba Tablatura (F3.2)

Bloco no player (`src/player/TabView.tsx` + `src/player/tabModel.ts` + `src/player/Fretboard.tsx`):

- **AlphaTab 1.9.0** (MPL-2.0, pacote `@coderline/alphatab` + plugin `@coderline/alphatab-vite` que
  copia `font/` (Bravura, OFL) e o worker para dev/build) renderiza `tab.alphatex` com
  `LayoutMode.Page`, `StaveProfile.Tab`,  (gera `apps/web/public/{font,soundfont}` no dev/build; fica fora do git)
  `core.includeNoteBounds = true`,
  `core.enableLazyLoading = false` (todas as linhas de uma vez — o Little Wing dá 28 systems,
  989×2953 px), `player.enablePlayer = false` (o áudio é o nosso Web Audio). Papel claro (#faf8f3)
  dentro do tema escuro.
- **Cursor e destaque próprios** (não usamos o cursor do AlphaTab): o relógio é o mesmo
  `getPosition()` do áudio do player. `tabModel.ts` monta a grade de 16avos a partir de
  `tab.json` (bars, subdivision, barOffsetBeats) + `transcription.beats` (tempo variável do
  beat_this, sem BPM fixo) e faz **busca binária** por tempo (`slotPosAt`, `stateAt`).
  `buildBounds` indexa cada beat alphaTab → slot (soma `displayDuration` para detectar rests
  fundidos) e cada `NoteBounds` → retângulo por `slot:corda:casa`; **atenção: no modelo do
  AlphaTab `Note.string` 1 = corda mais GRAVE** (o inverso do alphaTex/do nosso modelo) — a
  chave usa `7 - note.string`.
- **Custo do cursor/destaque**: o loop rAF escreve `transform` no cursor (interpolação linear
  entre `onNotesX` dos beats; na quebra de sistema caminha até o fim da linha e salta no próximo)
  e só reconstrói os retângulos quando o ataque muda (DOM direto, sem re-render do React). Notas
  ativas = ataque mais recente com `t ≤ endTime + 0.08` (sustain real do events.json);
  opacidade do destaque = `0,35 + 0,8·confidence`.
- **Solo**: definido como no cartão — **compasso sem evento de acorde** (conjunto de compassos
  com acorde montado por tempo a partir de `transcription.chords`); o destaque fica vermelho e
  aparece a pill "solo (sem acorde)". O destaque funciona igual em qualquer compasso; nos 3
  arquivos de teste os acordes cobrem quase tudo (só o último compasso fica sem), então a pill
  aparece quando falta acorde (ex.: música sem etapa CHORDS).
- **Braço virtual SVG** (`Fretboard.tsx`): 6 cordas, casas 1–15 numeradas + casa 0, marcadores
  (3,5,7,9,12½,15), pestana, nomes da afinação (EADGBE/HALF_DOWN/DROP_D), bolinha casa/corda
  ativas com número do braço e opacidade pela confiança.
- **Auto-scroll**: rola `.tab-scroll` (altura máx. 470 px) para manter o sistema atual visível
  (limiar de 350 ms, `behavior: smooth`). Cabeçalho mostra afinação, compasso, BPM, compassos,
  notas e "notação até mm:ss" (o áudio pode passar do fim da tab — ex.: Simple Man ao vivo: tab
  até 6:12, áudio 7:13).
- **Medição (aceite)**: tecla `D` → botão **Medir cursor da tablatura (10 pontos)** ou
  `await window.rocklabPlayer.measureTabSync()`; `getTabState()`/`probeTab()` para inspeção.
  O teste pausa, busca 10 pontos ao longo do trecho **notado**, e para cada um reconstrói o
  tempo a partir do **pixel do cursor** (inverso das âncoras por sistema, `inverseTimeFromCursor`)
  → `Δ = tempo(pixel) − tempo do áudio`; além disso confere que cada nota ativa tem exatamente um
  retângulo destacado dentro de um `noteHeadBounds` renderizado e testa o primeiro compasso sem
  acorde com notas (solo). Resultado medido: Little Wing e Simple Man **máx |Δ| = 0,0 ms** (10/10;
  tocando, 50 amostras seguidas também 0,0 ms), 0 divergências de destaque, solo ok.


## Aba Cifra (F3.3)

`src/player/CifraView.tsx` + `src/player/cifraModel.ts` + `src/player/ChordDiagram.tsx`, dentro do
mesmo card do player, com **abas Cifra ↔ Tablatura**:

- **Abas**: `.tabbar` com os botões; a escolha fica em `localStorage` (`rocklab.playerTab`). Sem
  preferência salva, abre em **Cifra** quando a música tem letra e em **Tablatura** quando não tem.
  A Cifra é sempre montada; a Tablatura (AlphaTab é pesada) só monta na primeira vez que é aberta;
  painéis alternam por `display:none` — o relógio/áudio vive no `PlayerPage` e não é tocado
  (medido: pausado em 65,9 s, trocar de aba mantém 65,900 s; tocando, a posição continua
  monotônica e o cursor da tab já monta no ponto certo).
- **Modelo** (`cifraModel.ts`): `buildCifra` ordena os `ChordEvent`s e as `LyricLine`s; acorde cuja
  janela cai numa linha é pendurado nela com `charIndex = round(fração do tempo × nº de
  caracteres)` (monótono na linha); acordes fora de linha (intro, interlúdios, final) viram
  blocos **só cifras** agrupados por continuidade (gap ≤ 0,35 s). `cifraStateAt` faz busca binária:
  linha ativa = linha com `start ≤ t ≤ end`; acorde corrente = último acorde iniciado e com
  `t ≤ end + 0,4 s`; bloco corrente para rolagem.
- **Alinhamento dos acordes**: a linha é renderizada uma vez e cada acorde é posicionado por
  **`Range` no nó de texto** (posição real do caractere no DOM, função da fonte proporcional) num
  `useLayoutEffect` + `ResizeObserver` — nada de `ch`/monospace. Ex.: Little Wing linha 1:
  D#m@x10, D#m@x140, F#@x229, F#@x337 (sobre as palavras certas).
- **Linha atual**: classe `.active` (fundo rosado + barra vermelha à esquerda, texto em negrito) e
  **rolagem automática** suave do `.cifra-scroll` (470 px) mantendo a linha (ou, no modo só
  cifras, a pill do acorde ativo) visível; throttle de 260 ms.
- **Painel do acorde atual** (`.cifra-now`): nome grande, `ChordDiagram` (SVG 6 cordas × 5 casas,
  pestana desenhada quando ≥3 cordas na mesma casa, marcadores `o`/`×` de corda solta/abafada,
  número da casa base quando ≠ 1), compasso/intervalo/confiança, "cordas 6→1: x x 5 2 1 0",
  próximo acorde. **Digitação inferida** (`inferChordShape`): classes de altura do nome do acorde
  (vocabulário diatônico: `""`, `m`, `7`, `m7`, `sus4`; enarmônicos E#=F, Cb=B etc. para a grafia
  da F2.8) filtram as `NoteEvent`s do compasso (corda/casa do Viterbi), peso = sustain por
  (corda,casa), melhor casa por corda; caixa base 1 se menor casa ≤ 2, senão a menor casa; notas
  fora de 5 casas são descartadas; se tudo ficar vazio → "sem digitação inferida". É **heurística
  de sugestão**, não digitação canônica (ex.: G#m7 em HALF_DOWN deu `x x 5 2 1 0` numa barra e
  `x x 5 5 1 3` noutra, conforme as notas realmente transcritas em cada compasso).
- **Sem letra**: `lyrics=[]` → `hasLyrics=false`, pill "modo só cifras (música sem letra)"; todos os
  acordes viram um bloco de pills com tempo (mm:ss) e o acorde ativo é destacado no próprio pill;
  sem banner/erro. Testado removendo as 33 `LyricLine` do Simple Man (backup/restauração via
  Prisma): `lines=0, blocks=1, bigChords=183`, medição ok; e nesse caso (sem preferência salva) a
  aba inicial vira sozinha **Tablatura**.
- **Medição (aceite)**: `await window.rocklabPlayer.measureCifraSync()` ou botão no painel `D`;
  `probeCifra()`, `getCifraState()`, `setPlayerTab('cifra'|'tab')`, `getPlayerTab()`. O teste pausa,
  busca 10 pontos ao longo do trecho com letra/acordes e compara o **DOM** (`.cifra-line.active`
  → `data-seq`/texto, `.cifra-chord.active`/`.cifra-bigchord.active` → nome, `.cifra-now-name`)
  com o esperado do modelo; inclui dois pontos de borda: **trecho instrumental** (bloco sem letra,
  acorde certo e nenhuma linha ativa) e **troca de acorde real** (t = início do novo acorde + 80 ms).
  Resultado medido: Little Wing — 10/10 linha, 10/10 acorde+painel, instrumental ✓ (D#m em 0,5 s),
  troca ✓ (G#m7 em 4,1 s); Simple Man — 10/10 e 10/10, instrumental ✓ (G#m7 em 1,3 s), troca ✓ (F# em
  11,9 s), inclusive pontos em intervalos instrumentais (linha null, acorde certo) e após o fim da
  cifra (acorde null, linha ainda destacada); no modo só cifras também 10/10.
