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


## Estudo ativo (F3.4): time-stretch, loop A–B, mixer

Motor reescrito (`src/player/audioEngine.ts` + `src/player/worklet/rocklabStretch.worklet.ts`) — um
`AudioWorkletNode` é dono do som e do relógio:

- **Lei do relógio**: o worklet mantém o contador de amostras de saída e envia `{pos, rawPos, loops,
  mode, outSamples}` a cada 4 quantas (~10,7 ms a 48 kHz) pelo `MessagePort`; `PlayerPage` usa isso
  como tempo mestre (`eng.getPosition()`), **não** `AudioContext.currentTime`. `outSamples` serve
  também para a prova do loop (abaixo).
- **Bundle do worklet**: `import url from './worklet/rocklabStretch.worklet?worker&url'` → a Vite
  emite um IIFE autocontido (7,8 kB no dist) e `audioWorklet.addModule(url)` carrega; a fonte não
  importa nada (sem dependência externa).
- **Time-stretch WSOLA próprio** (50–100 %; card permitia SoundTouch **ou** WSOLA): janela
  `Hs=23 ms`, crossfade `Lov=10 ms`, hop de análise `Ha=Hs·speed`, busca de correlação em
  `±R=min(0,35·Ha, 8 ms)` (passo 6 + refino) contra a cauda do frame anterior; transição de
  velocidade a 100 % passa a copiar amostra a amostra (bit-exata) e voltar ao WSOLA a partir da
  mesma posição. Validação offline (sinal real de 8 s do Little Wing, 1×/0,75×/0,5×): correlação
  de **envelope** vs. ideal esticado 0,93–0,98; transiente de ruído de 10 ms a 50 % virou **1 pico
  de ~12 ms** (sem eco). A sonda descartou `@soundtouchjs/core` 2.1.1: `Stretch.tempo=0.5`
  reproduziu cada transiente **2× com 56 ms de eco** (= `W_out·(1−tempo)`), e o esquema
  `SoundTouch pitch + fonte reamostrada` gerou 3 cópias; dependência removida.
- **Loop A–B**: limites convertidos em **frames inteiros** de 48 kHz no worklet (comprimento exato
  de amostras); no modo direto o leitor compara `readerPos ≥ loopB` e enrola; no WSOLA a posição
  lisa (`posFrames`) avança `Hs·speed` por bloco e a travessia de B é calculada analiticamente →
  evento `wrap {loopIndex, outSamples}`. A cada volta `getPosition()` salta para A (cifra/tab
  acompanham; o vídeo reposiciona na hora, sem pausar o áudio).
- **Mixer**: 3 fadas (Mix, Guitarra, Voz — a Voz só aparece se houver stem `VOCALS`), presets
  "Mix original"/"Só guitarra"; o worklet mistura as faixas **antes** do WSOLA com rampa
  exponencial ~12 ms por amostra (sem zipper/corte); `setSource` legado virou preset.
- **UI**: slider de velocidade (50–100 %, passo 5) + atalhos 100/75/50 %; linha Loop A–B (A, B,
  ligar/desligar, limpar, comprimento em s e ≈ compassos); marcadores **A/B arrastáveis** e região
  coberta na waveform (além do clique/arraste que continua buscando); vídeo toca com
  `playbackRate = velocidade` e a correção fina usa a base escalada.
- **Diagnóstico (tecla D)**: motor (modo, speed, loops, posição bruta), loop atual, RMS da saída
  (AnalyserNode após o worklet) + botões **Medir em 50 % (10 pontos)** e **Loop A–B (10 repetições
  de 2 compassos)**, com tabelas; também em `window.rocklabPlayer` (`measureStretchSync`,
  `measureLoopReps`, `setSpeed/getSpeed`, `setLoop/getLoop`, `setMixer/getMixer`,
  `getEngineInfo`, `getRms`, `getWrapEvents`).
- **Medições de aceite** (Chrome real headless com `--mute-audio`, via CDP):
  - 50 %: `measureStretchSync` toca 10 pontos (seek → play 650 ms de parede → lê o relógio do
    worklet) e compara cursor da tab (tempo do pixel), cifra no DOM e vídeo. Little Wing: **máx
    |Δ| cursor 5,3 ms**, vídeo 5,3 ms, cifra 10/10, taxa do relógio 0,489–0,506×. Simple Man:
    **máx |Δ| cursor 16,0 ms**, vídeo 10,7 ms, cifra 10/10, taxa 0,485–0,499×. (A primeira versão
    amostrava a cifra inteira e pegava pontos depois do fim da tab — Simple Man tem letra até
    7:05 e tab até 6:12; a faixa da medição passou a ser a interseção.)
  - Loop 2 compassos (Simple Man, 119 BPM → 4,0336 s): 11 voltas medidas —
    **erro por volta 0,000 ms e drift total 0,000 ms** (`outSamples` das travessias exatamente
    `k·193 613` frames); no modo 50 % as voltas também caem em múltiplos exatos (4,0336 s de
    saída/volta).
  - Mixer: alternando mix→guitarra→50/50→mix tocando, posição monotônica (não pausa nem pula);
    RMS da saída acompanha a fonte escolhida; único vale de RMS (<0,001) em trecho só-guitarra
    coincidiu com um intervalo em que a guitarra isolada está em silêncio (o baseline sem troca
    não tem silêncio na mix, então foi checado à parte; a rampa de 12 ms está no worklet).
  - Regressão F3.1–F3.3 com o motor novo: `measureSync` 0,0 ms; `measureTabSync` 0,0 ms / 10-10
    destaques; `measureCifraSync` 10/10 linha e acorde + instrumental/troca ✓.


## Editor de tablatura, cifra & letra (F4.1/F4.2) e exportações (F4.3)

- **Rota** `/songs/:id/edit` (`src/pages/EditPage.tsx`), link "✎ Editar" na ficha e atalho na
  CTA do player. Aba **Tablatura**: grade 6 cordas × 16 avos do compasso (navegação por compasso),
  célula com nota seleciona, célula vazia prepara inserção; painel da nota com altura
  ±1/±12 semitons **recalculando o dedilhado local** (custo de casa + distância aos vizinhos),
  corda, casa, mover slot ←/→, duração ±, técnica (bend/slide/hammer-on/pull-off/ghost), apagar,
  **♪ Ouvir nota** (oscilador Web Audio + analisador; funciona em headless com `--mute-audio`),
  desfazer/refazer (pilha de snapshots — atualizações puras, sem mutar dentro do updater de
  estado, que o StrictMode executa 2×), e lista de versões com "Ativar vN". Salvar chama
  `PUT /songs/:id/tab` e cria uma versão nova; a anterior fica no histórico.
  Atalhos de teste/DOM: `window.rocklabEditor` (`getState`, `notes`, `selectCell`, `moveSlot`,
  `pitch`, `setFret`, `setString`, `tech`, `remove`, `insert`, `undo`, `redo`, `audition`, `save`,
  `activate`, `setTab`, `editLine`, `saveLyrics`, `restoreLyric`, `lines`, `reviseChord`,
  `applyChord`, `addChord`, `submitChord`, `deleteChord`).
- **Aba Cifra & Letra**: letra linha a linha (início/fim, ±100/500 ms, texto, ✂ dividir, ⇩ juntar,
  remover, nova linha) + revisor de revisões com "Restaurar vN"; acordes em tabela
  (compasso, início, fim, nome, **confiança**, fonte, aplicar/apagar) e formulário "adicionar
  acorde". Tudo recarrega o `SongDetail` e vale imediatamente na aba Cifra do player e nas
  exportações.
- **Exportações** na ficha (`SongPage`): links de download para `alphatex`, `musicxml`, `mid`,
  `json`, `txt`, `lrc` (`GET /api/songs/:id/export/:fmt`) e botão **PDF** que chama
  `src/export/pdfExport.ts` — jsPDF 3.0.4 (MIT) + svg2pdf.js 2.9.0 (MIT), dependências de bundle
  (chunks extras ~1 MB: jsPDF/html2canvas/purify — só entram no build, não no player).
  O PDF tem cabeçalho, cifra/letra em Courier com acordes azuis, "Cifra por compasso" e uma página
  por bloco de 24 compassos com a tablatura desenhada em **SVG próprio** (6 linhas, números de casa,
  acordes acima, número do compasso, técnicas marcadas) convertida por `doc.svg(...)`.
  `window.rocklabExport.buildPdf()` devolve o Blob (usado na verificação via CDP).
- **Verificação** (Chrome headless via CDP; detalhes e números em `docs/aceite.md`): LW edição de
  nota → v4 (v3 preservada, ativável); player com v4 renderiza e `measureTabSync` 0 ms 10/10; SM
  letra editada/restaurada (revisões v0–v4) refletida no player (43,6 s sem linha; 46,5 s com linha
  editada), acorde `G#m7`→`Am` no painel da cifra e nas exportações; PDF de SM com 11 páginas A4
  (cifra + 8 páginas de tablatura), texto extraível e páginas renderizadas conferidas.
