# **RockLab — v4 (App Pessoal)**

## **Documento de Requisitos, Arquitetura e Decisões**

**Versão:** 4.0 — desmembrado da v3.0
**Natureza:** ferramenta pessoal, open source, uso local (não é serviço hospedado)
**Plataforma:** aplicação web local (servidor na máquina + navegador)
**Escopo em uma frase:** importar um vídeo do YouTube, isolar a guitarra/violão, gerar tablatura + cifras e **guardar tudo no banco** — na segunda vez que a música é aberta, nada é processado de novo.

> **Estado em 17/12/2026:** Fases 0–4 concluídas — ver [`docs/aceite.md`](aceite.md) (evidências e a única pendência: gabarito manual de ≥ 80 % das notas). Spike de timbre (F4.5) em [`docs/spike-timbre.md`](spike-timbre.md).

---

## 0. O que mudou (v3 → v4)

| Item | v3.0 (produto) | v4.0 (pessoal) |
| :-- | :-- | :-- |
| Uso | pessoal ou hospedado (SaaS em vista) | **pessoal, local** — o ramo SaaS/estratégia de licença foi destacado e arquivado |
| Reprodução | dois modos (embed / local) | **modo local apenas**: vídeo em `<video muted>` + áudio/stems do próprio equipamento |
| Persistência | arquivos em disco + manifesto | **banco relacional (SQLite via Prisma)** como fonte da verdade + arquivos em `data/` |
| Re-exibição | cache por URL | **garantia explícita: abrir de novo = zero inferência** (só leitura do banco/arquivos) |
| Letra | RF05 obrigatório (LRCLIB) | **dentro**: letra sincronizada para cantar junto, com a cifra em cima |
| Cifras e tab | não existia / só tab | **novo RF05**: cifra = acordes para a base; tablatura = notas para base e solo; duas leituras no player |
| Licenças | política SaaS-safe | uso pessoal não comercial → **pesos CC BY-NC (MuScriptor) liberados**; mantém-se o bom hábito de registrar SPDX |

---

## 1. Visão Geral

O RockLab v4 é um **estúdio de estudo de guitarra pessoal** que roda na própria máquina:

1. Cola-se a URL de um vídeo do YouTube (ou escolhe-se um arquivo local).
2. O pipeline baixa o vídeo, separate a guitarra do resto da mixagem, transcreve as notas e reconhece os acordes (cifras), e **grava tudo no banco + arquivos**: vídeo em cache, stems de áudio, eventos de nota, acordes, BPM/compasso/afinação.
3. Abre-se o **Player de Estudo**: vídeo tocando (mudo) + áudio processado, tablatura animada com cursor e notas destacadas, braço virtual, **faixa de cifras**, mixer (guitarra isolada / mix original) e controles de estudo (velocidade, loop A–B, offset).
4. Na próxima vez que aquela música for aberta, **nada é reprocessado**: o app verifica se há `Transcription` concluída e arquivos presentes e serve na hora. Só o botão explícito "Reprocessar" roda inferência de novo.

Fora do escopo (arquivado): conta de usuário, hospedagem pública, catálogo compartilhado, tutor de IA, vídeo por visão computacional, piano/bateria, letra sincronizada por padrão.

---

## 2. Requisitos Funcionais

### RF01 — Importação
- Entrada por URL do YouTube (`yt-dlp`) ou arquivo local (MP4/MOV/WebM/MP3/WAV/FLAC/M4A).
- Salva o vídeo (para tocar sem internet e sem re-download) e extrai `mix.wav` (44.1 kHz, estéreo, loudness normalizado).
- Metadados: título, canal, duração, thumbnail.
- A chave natural do projeto é o **ID do vídeo do YouTube** (ou hash do arquivo local, se entrada local).

### RF02 — Isolamento da guitarra/violão
- Separação em stems: `guitar.wav` (principal) e `other.wav`/`vocals.wav`/`drums.wav`/`bass.wav` (para mixer e contexto).
- Modo "só violão/guitarra" (performance solo): pula a separação.
- Motor configurável: Demucs `htdemucs_6s` (MIT, padrão) ou BS-RoFormer via `audio-separator` (avaliar na Fase 0; uso pessoal libera qualquer checkpoint).

### RF03 — Transcrição da guitarra
- Saída: eventos `{ startTime, endTime, midiNote, velocity, confidence, string?, fret?, technique? }` + mapa de tempo (BPM, compasso, grade de batidas).
- Motores: **MuScriptor small/medium** (padrão — pesos CC BY-NC 4.0, permitido para uso pessoal; devolve tempo/compasso/MIDI quantizado) e **Basic Pitch (Apache 2.0) + beat_this (MIT)** (fallback permissivo/leve).
- Adapter por Strategy: o resto do sistema só conhece o formato de eventos.

### RF04 — Tablatura
- Eventos → digitação (corda/casa) por **programação dinâmica (Viterbi)** com custos de deslocamento de casa, troca de corda, corda solta e cordas graves; parâmetros: afinação (presets, padrão EADGBE), capotraste.
- Quantização à grade rítmica detectada; saída em **AlphaTex** para o AlphaTab (e MusicXML na exportação).
- Edição manual: mover nota de corda/casa, corrigir tempo/altura, apagar/inserir nota, técnicas (bend, slide, hammer-on, pull-off) — cada edição gera **nova versão** em `Transcription` sem reprocessar áudio.

### RF05 — Cifras (acordes), tablatura e letra sincronizada — **novo**
- **Cifras (para a base/rítmica):** reconhecimento de acordes a partir dos eventos da guitarra (mais o stem de baixo quando houver): por janela de compasso/tempo, comparar as classes de altura ativas com um vocabulário de acordes (maior, menor, 7ª, sus, diminuto) → `{ startTime, endTime, chordName, confidence }`, suavizado por Viterbi (penaliza troca de acorde no meio do tempo).
- **Tablatura (para base e solo):** a mesma transcrição em corda/casa (RF04), com as notas do solo destacadas; trechos sem acorde (solo/riff) aparecem só em tab.
- **Letra sincronizada (para cantar junto), com as cifras em cima.** Três níveis de obtenção, com `source` gravado por linha:
  1. **LRCLIB** (`lrclib.net`): busca por título/canal/duração; devolve `syncedLyrics` (LRC com tempos) e, quando existe, `wordSync`. Client identificado com `User-Agent`.
  2. **Letra colada pelo usuário + alinhamento forçado** no stem de voz (WhisperX/MMS_FA) → tempos por linha/palavra.
  3. **ASR no stem de voz** (Whisper) → letra e tempos aproximados, marcados como baixa confiança.
- **Duas leituras no player:** *(a) Cifra* — letra em corpo grande com os acordes acima das sílabas/linhas, linha atual destacada (estilo Cifra Club, para acompanhar a base); *(b) Tablatura* — pauta animada com cursor e notas destacadas (para base e solo). Alternáveis a qualquer momento, sincronizadas ao mesmo tempo do áudio.
- No braço virtual: diagrama do acorde corrente (shape sugerido a partir da digitação das notas do acorde).
- Correção manual: texto da linha, deslocar tempo da linha/palavra, nome do acorde (versão nova de transcrição/letra).

### RF06 — Player de estudo
- `video muted` (arquivo local em cache) + áudio via Web Audio (mesmo `mix.wav`/`guitar.wav`) → sincronia exata por construção.
- Duas leituras sincronizadas ao mesmo tempo (aba *Cifra* com letra + acordes; aba *Tablatura* animada), troca a qualquer momento.
- Relógio mestre = posição do áudio reproduzido (F3.1–F3.3: Web Audio; F3.4: **contador de amostras de saída do AudioWorklet** — o worklet do projeto faz time-stretch WSOLA, loop e mixer e reporta a posição a cada 4 quanta; não usa `AudioContext.currentTime`). Cursor da tab, notas destacadas, braço, cifras e letra (se houver) são funções puras do tempo.
- Controles: play/pause, ±5 s, clique na waveform, **velocidade 50–100%** preservando o tom, **loop A–B**, **mixer** (guitarra isolada / mix / voz), **offset de sincronia em ms** (persistido no projeto).

### RF07 — Biblioteca e cache persistente
- Lista de músicas com status (`importado`, `processando`, `pronto`, `falha`) e etapas.
- **Regra de ouro:** abrir uma música com transcrição concluída e arquivos presentes **não dispara nenhum job**; serve direto do banco e do disco. Botão "Reprocessar" (com escolha do motor) é a única forma de rodar inferência de novo.
- Retomada: pipeline por etapas idempotentes (`import → separate → transcribe → chords → arrange`); se uma etapa falhar, as anteriores não repetem.
- Excluir música = apaga registro + arquivos da pasta dela.

### RF08 — Exportação
- Tablatura: AlphaTex, MusicXML, PDF (nosso render SVG → jsPDF), MIDI.
- Cifras e letra: `.txt`/`.chords` por compasso (Cifra Club-like), `.lrc`, JSON.
- Projeto completo: JSON (eventos, acordes, confianças, versão do motor, parâmetros).

---

## 3. Requisitos Não Funcionais

- **RNF01 — Uso pessoal/local:** roda inteiro em uma máquina com GPU de 6 GB (RTX 3050) ou em CPU; sem contas, sem nuvem.
- **RNF02 — Nada de reprocessar:** toda saída de pipeline é persistida (banco + disco) e reencontrada por chave (ID do vídeo). O caminho de exibição nunca toca em inferência.
- **RNF03 — Job com progresso:** etapas com progresso visível (SSE ou polling), retomáveis e idempotentes; um modelo por vez na GPU (fila serializada).
- **RNF04 — Desacoplamento:** o servidor Node/TS nunca faz inferência; o worker Python é CLI (`engine <etapa> <args> --out <dir> --json`) e devolve JSON + arquivos.
- **RNF05 — Portabilidade do dado:** o banco é SQLite (Prisma); `data/` guarda mídia e stems. Backup = copiar `rocklab.db` + `data/`. Caminhos relativos no banco (nunca absolutos).
- **RNF06 — Licenças (uso pessoal):** uso não comercial → pesos CC BY-NC liberados; ainda assim registrar SPDX/modelo/versão de tudo que for usado, para não perder rastro.
- **RNF07 — Rastreabilidade:** cada `Transcription` guarda motor, versão, parâmetros (limiar, afinação, capo) e data.
- **RNF08 — Tempo aceitável:** em GPU 6 GB, música de 4 min em ≤ 2× a duração (validar na Fase 0).

---

## 4. Decisões Técnicas

### ADR-01 — Web local, não app empacotado (por enquanto)
- **Decisão:** servidor local (Node/TS + Fastify/Express + Prisma) servindo a SPA no navegador; `npm run dev` (ou docker compose) sobe tudo. Se um dia quiser ícone na área de trabalho, o Tauri embrulha a mesma SPA sem mudar backend.
- **Por quê:** é a stack que já domino (Express + TS + Prisma/SQLite, do Web II) e não paga o custo de empacotamento (Electron/Tauri, distribuição de binário, assets de build) antes de o produto funcionar. Acesso ao GPU é do worker Python local, igual em qualquer caso.
- **Trade-off:** precisa de um processo rodando localmente; para uso pessoal é irrelevante.

### ADR-02 — Reprodução: modo local único
- **Decisão:** o player toca o vídeo em cache (mudo) e o áudio do pipeline; relógio no áudio. Em 1×, `audioCtx.currentTime`; com time-stretch, o contador do worklet. O vídeo é corrigido se derivar > 40 ms. `offsetMs` persistido ajusta cifras/letra se houver desalinhamento.
- **Por quê:** é o único jeito de ter "ouvir só a guitarra", mixer e time-stretch. O modo embed do YouTube (v3) morreu com o desmembramento.

### ADR-03 — Transcrição: MuScriptor (padrão pessoal), Basic Pitch (fallback)
- **Decisão:** com uso pessoal, o CC BY-NC dos pesos deixa de ser obstáculo → **MuScriptor small/medium é o motor padrão** (melhor precisão polifônica, já dá tempo map e compasso). Basic Pitch + beat_this fica como alternativa leve/CPU e para comparação.
- **Trade-off:** exige aceite no Hugging Face e download de pesos grandes; pesa mais na GPU (medir na Fase 0 se medium cabe em 6 GB).

### ADR-04 — Separação: Demucs htdemucs_6s padrão; BS-RoFormer a avaliar
- **Decisão:** `audio-separator` como runtime; `htdemucs_6s` (MIT) como padrão. Como o uso é pessoal, um checkpoint BS-RoFormer pode ser adotado se a Fase 0 mostrar vantagem real na guitarra (guardar no README qual licença tem).
- **Trade-off:** Demucs 6s vaza; BS-RoFormer separa melhor, porém é mais um peso/ecossistema para baixar e documentar.

### ADR-05 — Cifras a partir dos eventos (não de um modelo dedicado)
- **Decisão:** reconhecer acordes a partir das notas transcritas (classes de altura por janela de compasso/tempo + vocabulário de acordes + Viterbi para suavizar a sequência, penalizando troca de acorde no meio do tempo). Simples, sem nova dependência, reaproveita a transcrição e a confiança.
- **Trade-off:** acorde derivado de transcrição imperfeita erra mais que um modelo treinado para cifras (Chordino/CRNN). Fica como melhoria da Fase 3: se a taxa de erro incomodar, trocar o avaliador por um modelo (mesma interface).

### ADR-06 — Banco: SQLite (Prisma) como fonte da verdade
- **Decisão:** o estado do projeto vive no SQLite; `data/<videoId>/` guarda os arquivos. Abrir = ler `Transcription` mais recente + arrays de `NoteEvent`/`ChordEvent`; nada de JSON "solto" como verdade.
- **Por quê:** consultas úteis (buscar por tom/afinação/artista, listar não processadas, detectar arquivo faltando), integridade referencial e migração fácil se um dia for para Postgres.
- **Trade-off:** escrita em lote (milhares de notas) → usar transação única e inserção em massa; eventos em tabela (não JSON) para permitir consulta e edição por nota.

### ADR-07 — Notação: AlphaTab (MPL-2.0) só como renderizador
- **Decisão:** converter eventos → **AlphaTex** → AlphaTab desenha; cursor e destaque são nossos (tempo do áudio). Dependência não modificada, versão fixada.

### ADR-08 — Worker Python: CLI + ambiente isolado
- **Decisão:** `engine/` com venv próprio (Python 3.11/3.12; o sistema tem 3.14) e `rocklab-engine` com subcomandos: `import`, `separate`, `transcribe`, `chords`, `arrange`. O Node chama via `child_process`, lê JSON do stdout e progresso por linha estruturada. Fila = tabela `Job` + polling.
- **Nota de ambiente:** RTX 3050 6 GB → `torch` cu128; fp16 e chunking para áudio longo; um job pesado por vez.

---

## 5. Modelo de Dados (SQLite/Prisma)

- **Song** (1 por vídeo/arquivo): id, sourceType (`youtube|file`), sourceKey (ID do YouTube ou hash), url, title, channel, durationSec, thumbnailPath, createdAt, status (`imported|processing|ready|failed`), currentTranscriptionId.
- **Asset**: id, songId, kind (`VIDEO|MIX|GUITAR|VOCALS|OTHER|DRUMS|BASS`), relativePath, durationSec, sampleRate, bytes, createdAt. *(unique songId+kind)*
- **Job**: id, songId, step (`IMPORT|SEPARATE|TRANSCRIBE|CHORDS|LYRICS|ARRANGE`), status (`queued|running|done|failed`), progress (0–100), message, engine, engineVersion, startedAt, finishedAt. *(idempotência: só uma execução ativa por song+step)*
- **Transcription**: id, songId, parentId (versão anterior), version, instrument (`GUITAR`), engine, engineVersion, bpm, bpmMap (JSON), timeSignature, musicalKey, tuning, capo, overallConfidence, params (JSON), createdAt.
- **NoteEvent**: id, transcriptionId, startTime, endTime, measure, beat, midiNote, velocity, confidence, string, fret, technique, bendCurve (JSON null).
- **ChordEvent**: id, transcriptionId, startTime, endTime, measure, beat, chordName, confidence, source (`auto|manual`).
- **LyricLine**: id, songId, seq, startTime, endTime, text, source (`lrclib|aligned|asr|manual`), wordTimings (JSON).

Índices: `NoteEvent(transcriptionId, startTime)`, `ChordEvent(transcriptionId, startTime)`, `Song(sourceKey)` unique, `Job(songId, step, status)`.

**Cache/“não reprocessar”:** `GET /songs/:id` → se `status = ready` e todos os `Asset.relativePath` existirem em disco → responde do banco. Se faltar arquivo → marca `needsReprocess` e mostra o botão. `POST /songs/:id/process` é a única porta que enfileira jobs.

---

## 6. Arquitetura

```
+--------------------------------------------------------------------------+
|  SPA (React + TS + Vite)  — servida em http://localhost:5173             |
|  [Player: <video muted> + WebAudio + time-stretch worklet]               |
|  [AlphaTab: tablatura + cursor nosso]  [Braço virtual SVG + diagrama]    |
|  [Faixa de cifras]  [Editor de notas/acordes]  [Biblioteca]              |
+-------------------------------+------------------------------------------+
                                | REST + SSE (localhost)
                                v
+--------------------------------------------------------------------------+
|  API local (Node + TS + Fastify/Express + Prisma/SQLite)                 |
|  Songs | Assets | Jobs (fila em tabela) | Transcriptions | Export        |
+-------------------------------+------------------------------------------+
                                | spawn CLI (JSON + progresso)
                                v
+--------------------------------------------------------------------------+
|  ENGINE (Python 3.11/3.12, venv, CLI)                                    |
|   import    : yt-dlp -> data/<id>/video.mp4 + mix.wav + meta             |
|   separate  : audio-separator (Demucs 6s) -> guitar.wav ...              |
|   transcribe: MuScriptor | Basic Pitch+beat_this -> events.json          |
|   chords    : eventos -> ChordEvent (janela por compasso + Viterbi)      |
|   lyrics    : LRCLIB -> alinhamento forçado (voz) -> Whisper            |
   arrange   : quantização + Viterbi de digitação -> tab.alphatex         |
+--------------------------------------------------------------------------+
                                |
                                v
  rocklab.db (SQLite)  +  data/<id>/ { video.mp4, mix.wav, guitar.wav, lyrics.lrc, ... }
```

Contrato de saída do engine: JSON em stdout (resultado) + linhas `PROGRESS <n> <msg>`; o Node grava no banco. Nada de inferência no Node.

---

## 7. Roadmap

- **Fase 0 — Spike (1–2 dias):** num script: yt-dlp baixa 1 vídeo; `audio-separator` gera guitar.wav; MuScriptor small/medium e Basic Pitch transcrevem; medir VRAM/tempo na 3050 6 GB e ouvir o resultado. Também prototipar o reconhecimento de acordes por janela e ver se as cifras saem plausíveis. **Saída:** relatório com tempos/VRAM + 1 `guitar.wav` + 1 `events.json` + 1 lista de acordes.
- **Fase 1 — Pipeline CLI completo:** `rocklab-engine` roda `import → separate → transcribe → chords → lyrics → arrange` gerando os artefatos e um JSON de resultado; retomável e idempotente. **Critério:** 3 músicas processadas de ponta a ponta, tab.alphatex abre no AlphaTab e bate com o áudio; letra automática (LRCLIB) em ≥ 2/3.
- **Fase 2 — Banco + API + biblioteca:** schema Prisma, endpoints de songs/jobs/transcriptions, SSE de progresso, cache/"não reprocessar". **Critério:** abrir música pronta responde do banco sem criar job; apagar arquivo marca `needsReprocess`.
- **Fase 3 — Player de estudo:** vídeo + áudio; aba **Cifra** (letra grande + acordes em cima, linha destacada) e aba **Tablatura** (AlphaTab com cursor), braço virtual com diagrama do acorde, mixer (guitarra/mix), velocidade, loop A–B, offset. **Critério:** sincronia ≤ 40 ms em 10 pontos (tab, letra e cifras); velocidade alterada não desalinha nada; cifra destacada bate com o acorde ouvido nos 3 casos de teste; letra corrigível com offset por linha.
- **Fase 4 — Editor + exportação:** mover nota, corrigir acorde/letra (texto e tempo), técnicas, versionamento; export AlphaTex/MusicXML/PDF/MIDI/JSON/cifras+letra. **Critério:** corrigir uma frase, ouvir a diferença, exportar e reimportar sem perda.
- **Depois (opcional):** BS-RoFormer como motor de separação, empacotamento desktop (Tauri), bateria/baixo.

---

## 8. Critérios de Aceite (MVP)

- 3 músicas de teste: (a) violão e voz, (b) banda completa com guitarra limpa, (c) solo/riff de guitarra.
- Pipeline completo nas 3, em GPU 6 GB, tempo ≤ 2× a duração (ou tempo medido e documentado).
- Em trecho monofônico, ≥ 80% das notas corretas contra gabarito manual; acordes editáveis com confiança visível.
- Cifras plausíveis em ≥ 2/3 das músicas (acerto ouvido a olho contra o gabarito; corrigível em 2 cliques).
- **Re-exibição: 0 job novo** ao abrir música já processada (verificado no log de `Job`).
- Exportações abrem em MuseScore (MIDI/MusicXML) e AlphaTab sem erro.

---

## 9. Licenças e ambiente (uso pessoal não comercial)

| Componente | Licença | Uso no v4 |
| :-- | :-- | :-- |
| yt-dlp | Unlicense | sim (+ plugin PO token se necessário; uso pessoal) |
| python-audio-separator / Demucs htdemucs_6s | MIT / MIT | padrão |
| BS-RoFormer (checkpoint) | verificar | avaliar na Fase 0 |
| MuScriptor | pesos CC BY-NC 4.0 | **sim — padrão pessoal** (aceite HF) |
| Basic Pitch / beat_this | Apache 2.0 / MIT | fallback/benchmark |
| librosa | ISC | auxiliar |
| AlphaTab + @coderline/alphatab-vite | MPL-2.0 | 1.9.0 fixo, dependência não modificada (F3.2) |
| Fonte Bravura (embutida no AlphaTab) | SIL OFL 1.1 | glifos da tablatura |
| WaveSurfer.js | BSD-3-Clause | 8.1.2, waveform (F3.1) |
| AudioWorklet WSOLA próprio (F3.4) | código do projeto (MIT) | time-stretch 50–100 %, loop A–B e mixer; `@soundtouchjs/core` (MPL-2.0) foi avaliado e **não adotado**: na sonda offline o `Stretch` dele duplicava transientes a 50 % (eco de ~56 ms = `W_out·(1−tempo)`) |
| jsPDF | MIT (3.0.4) | montagem do PDF no navegador (F4.3) |
| svg2pdf.js | MIT (2.9.0) | converte o SVG da tablatura para vetor dentro do jsPDF (F4.3) |
| Prisma / SQLite | Apache 2.0 / domínio público | banco |
| music21, mido, pretty_midi (só validação) | BSD-3 / MIT / MIT | usados **apenas** para validar as exportações MusicXML/MIDI no aceite (F4.4); não são dependências do app |

Ambiente desta máquina: RTX 3050 6 GB (driver 620), 31 GB RAM, 28 threads, ffmpeg 9, Python do sistema 3.14 → **venv do engine precisa de 3.11/3.12** (PyTorch ainda sem roda para 3.14).

---

## 10. Decisões fechadas e último ponto em aberto

1. **Letra:** dentro do MVP — sincronizada, para cantar junto, com as cifras em cima (aba *Cifra*) e disponível junto à tablatura.
2. **Cifras e tab:** as duas formas — cifra (acordes, para a base) e tablatura animada (base e solo), alternáveis no player; cifra completa por compasso também na exportação em texto.
3. **Nome/git:** `rocklab` como nome do repo e da pasta de dados? (único ponto a confirmar — e se o repo é só local ou vai pro GitHub já na Fase 1).
