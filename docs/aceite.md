# RockLab — Aceite final (Fases 0–4)

Data: 17/12/2026 · máquina: RTX 3050 6 GB, 31 GB RAM, 28 threads, ffmpeg 9, Python 3.11.18,
Node 24.22.3 · uso pessoal, local, não comercial.

Este documento fecha a Fase 4 e revisa os critérios de aceite do MVP (`docs/requisitos-v4.md` §8)
com evidência de execução real. Onde algo **não** foi medido, está dito com todas as letras.

## 1. As 3 músicas (estado atual do banco)

| Música | Papel no teste | Versão corrente | Notas | Acordes | Letra | Tom / BPM | Afinação |
| :-- | :-- | :-- | --: | --: | :-- | :-- | :-- |
| Metallica — One | riff/solo de guitarra (metal) | v1 (automática) | 3 681 | 243 | 38 linhas, LRCLIB | E menor, 102 | EADGBE |
| Hendrix — Little Wing | guitarra limpa (banda completa) | v3 (automática) | 1 235 | 50 | 12 linhas, LRCLIB (word-sync) | F# maior, 70 | HALF_DOWN |
| Lynyrd Skynyrd — Simple Man (live 2015) | violão/guitarra + voz | v3 (automática) | 3 035 | 183 | 33 linhas sincronizadas (alinhamento/LRCLIB) | F# maior, 119 | HALF_DOWN |

Tarja do banco em 17/12/2026: 3 músicas reais `ready` (+ `Demo Seed — Riff em E menor`, fixture da
F2.1) e histórico de versões (LW v1–v3 & v4 editada de teste; SM v1–v3).

## 2. Critérios de aceite do MVP (§8)

| Critério | Resultado | Evidência |
| :-- | :-- | :-- |
| 3 músicas de teste (a) violão e voz, (b) banda com guitarra limpa, (c) solo/riff | **ok** | (a) Simple Man (banda + voz), (b) Little Wing (limpa), (c) One (riff/solo) |
| Pipeline completo nas 3, GPU 6 GB, ≤ 2× a duração | **ok** | F1 (`docs/F1-resultados.md`): LW **123 s (0,84×)**, SM **272 s (0,63×)**, One ~**6 min (0,78×)**; pico de VRAM 2 117 MB na separação. Re-registro via API hoje usou cache: One `ready` em **3,0 s** (IMPORT 0,5 · SEPARATE 0,1 · TRANSCRIBE 0,1 · CHORDS 0,1 · LYRICS 0,1 · ARRANGE 2,1 s) |
| ≥ 80 % das notas corretas contra gabarito manual (trecho monofônico) | **PENDENTE** | Depende do gabarito do Roberto (trecho de solo + transcrição de referência); o agente não escuta. Proxy da F1: concordância MuScriptor small × medium 0,60. **Não** declarar aceito sem essa medição |
| Cifras plausíveis em ≥ 2/3; acordes editáveis com confiança visível | **ok** | Cifras revisadas nas F1/F3.2/F3.3 (LW 50, SM 183, One 243 compassos); o editor (F4.2) lista todos os acordes com compasso, tempos, **confiança numérica** (`conf.`), fonte auto/manual e permite criar/editar/apagar em 2 cliques; alteração refletiu na aba Cifra do player e nas exportações (medido) |
| Re-exibição: **0 job novo** ao abrir música processada | **ok** | Após GET em `list`, `detail`, `tab`, `transcriptions`, `export`, `export/alphatex`, `lyrics/revisions` das 3 músicas: jobs totais 19/18/6 com **0 ativos**; teste automatizado `regra do zero reprocessamento` passa (API 13 testes) |
| Exportações abrem em MuseScore (MIDI/MusicXML) e AlphaTab sem erro | **ok com ressalva** | AlphaTex: parser oficial alphaTab 1.9.0 (Node, `@coderline/alphatab/core`) — SM 184 compassos/3 035 notas, LW 51/1 235, tuning HALF_DOWN. MusicXML: `music21` parseia SM (184 compassos) e LW (51) **sem warnings**; estrutura: 184/184 compassos fechando 16 divisions, clef TAB, 6 linhas e afinação. MIDI: `mido`/`pretty_midi`: SMF tipo 1, 480 TPQ, 2 tracks, 3 035 notas, programa 29, 107 mudanças de tempo, 420,5 s. **Ressalva:** o MuseScore não está instalado nesta máquina (nem via flatpak); a validação foi feita com parsers independentes (music21/mido), não no MuseScore. Instalar o MuseScore e dar duplo clique num `.mid`/`.musicxml` exportado fica como conferência visual opcional |
| PDF | **ok** | SM: 11 páginas A4 (jsPDF 3.0.4), 478 906 B; `pdftotext` extrai título, cifra, letra e `Cifra por compasso`; páginas 1 e 4 renderizadas (`pdftoppm`) e inspecionadas visualmente: cifra/letra em cima das palavras (cifra azul) e tablatura vetorial SVG com 6 linhas, números de casa, acordes e números de compasso (`docs/capturas/pdf-*.png`) |

## 3. Fase 3 — sincronia (re-verificação no aceite)

| Medição | Little Wing | Simple Man | One |
| :-- | :-- | :-- | :-- |
| `measureSync` (vídeo × áudio, 10 pontos, 1×) | **0,0 ms** | **0,0 ms** | **0,0 ms** |
| `measureTabSync` (cursor/notas da tab no HTML × áudio) | **0 ms**, 10/10 destaques | **0 ms**, 10/10 | **0 ms**, 10/10 (244 compassos, 3 904 âncoras) |
| `measureCifraSync` (linha e acorde no DOM × modelo) | 10/10 linha, 10/10 acorde | 10/10, 10/10 | 10/10, 10/10 |
| `measureStretchSync` a 50 % (10 pontos: tab, vídeo, cifra, taxa do relógio) | máx **5,3 ms** (tab), 5,3 ms (vídeo), cifra 10/10, taxa 0,489–0,506× | máx **16,0 ms** (tab), 10,7 ms (vídeo), cifra 10/10, taxa 0,485–0,499× | — |
| Loop A–B de 2 compassos (11 voltas = 10 repetições) | — | **erro por volta 0,000 ms · drift total 0,000 ms** (1 193 613 frames, 4 033,604 ms) | — |
| Loop em 50 % (modo WSOLA) | — | voltas em múltiplos exatos de 4,0336 s de saída | — |
| Mixer mix↔guitarra↔50/50 tocando | posição monotônica, não pausa; RMS acompanha a fonte | — | — |

## 4. Fase 4 — cartões

### F4.1 — Editor de tablatura (correção humana)

- `GET /api/songs/:id/transcriptions`, `PUT /api/songs/:id/tab` (baseVersion + notas → **nova
  Transcription** com `parentId` = anterior), `POST /api/songs/:id/transcriptions/:version/activate`.
  Salvar/ativar regrava `tab.alphatex`, `tab.json` e `score.musicxml` no diretório da música.
- Editor (`/songs/:id/edit`): grade 6 cordas × 16 avos, por compasso; painel da nota com altura
  (± semitom/oitava com **recalculo local do dedilhado** por custo em relação aos vizinhos), corda,
  casa, mover slot ←/→, duração ±, técnica (bend/slide/hammer-on/pull-off/ghost), apagar,
  **inserir** em célula vazia, **ouvir a nota** (oscilador Web Audio com analisador),
  **desfazer/refazer** (Ctrl+Z / Ctrl+Shift+Z, também do refazer), lista de versões com "Ativar".
- Verificado no Little Wing (editor aberto em `/songs/:id/edit`, via `window.rocklabEditor`):
  nota 0 `corda 6 casa 10, MIDI 49` → casa 12 (`MIDI 51`) → +1 semitom recalcula para
  `corda 5 casa 8, MIDI 52` (custo local); audição: **138,59 Hz RMS 0,184** (MIDI 49) e
  **164,81 Hz RMS 0,185** (MIDI 52); desfazer 2× volta a `MIDI 49/casa 10` (pilha 2→1→0) e refazer
  reaplica; salvar → **v4** (`previousVersion 3`, `parentId` = v3, todas as notas `source: manual`),
  `tab.alphatex` passou a ter `12.6{sl}` e `tab.json` `fret 12, technique slide, edited true`
  (51 compassos, 1 235 notas); anterior v3 continua no histórico e a lista mostra v4 editada.
- No player com a versão corrente v4: aba Tablatura monta (51 compassos, 816 âncoras, sem banner
  de erro do AlphaTab), `measureTabSync ok, 0 ms, 10/10`; `probeTab` em 0,42 s com 3 notas
  destacadas. Ativar v3 (`POST .../activate`) regravou os derivados: 0 ocorrências de `12.6{sl}`,
  notas `source auto`, player de volta à v3 — e v4 continua acessível na lista.
- Estado final: **v3 (original) corrente**, v4 editada arquivada em `Transcription`.

### F4.2 — Cifra & letra

- `PUT /api/songs/:id/lyrics` (snapshot em `LyricRevision`; na 1ª edição grava **v0 = letra
  original**), `GET .../lyrics/revisions`, `POST .../lyrics/revisions/:version/restore` (restaurar
  v0 inclusive, criação de nova revisão); acordes: `POST /api/songs/:id/chords`,
  `PATCH /api/chords/:chordId`, `DELETE /api/chords/:chordId` (marcam `source manual`, medida
  calculada pela grade quando omitida).
- Editor (aba Cifra & Letra): linhas com início/fim editáveis, botões **±100/±500 ms** por linha,
  texto, **dividir**, **juntar** com a próxima, apagar, nova linha; lista de revisões com restaurar;
  tabela de acordes com tempo/compasso/nome/confiança/fonte, aplicar/apagar e adicionar acorde.
- Verificado no Simple Man (33 linhas, 183 acordes):
  - linha 2 (`43,17–49,47 "Come sit beside me, my only son"`) → `45,00–50,50 "… - EDITADO"` →
    salvar: revisão **v1** (e **v0** = original criada automaticamente). Restaurar v0 → revisão v2
    devolve texto/tempos originais; salvar de novo → v3 (editada). No player (aba Cifra):
    em **43,6 s** nenhuma linha ativa (antes a linha 2 cobria); em **46,5 s** linha ativa
    seq 2 com o texto “EDITADO”; `measureCifraSync` continua **10/10 linha e 10/10 acorde**.
  - acorde do compasso 1 (`G#m7`) → **Am** (`source manual`): player em **1,6 s** mostra `Am`
    no painel `.cifra-now-name` e em **1,0 s** `—` (o acorde começa em 1,24 s); criar `Em7`
    em 10,00 s → servidor pôs compasso 5 (fim 11,82 s), apagado em seguida; `measureCifraSync`
    10/10 depois das edições.
  - exportações refletiram a edição: `.txt` `#001 0:01.24–0:03.40 Am (manual)` e linha
    `Come sit beside me - EDITADO`; `.lrc` `[00:45.00]…`; `.json` `chord0 Am`, `lyrics[1]` editada;
    PDF com `Am` e texto editado.
  - Estado final restaurado: revisão **v4 = restaurado de v0** (linhas originais, `43,17–49,47`);
    acorde de volta a `G#m7` (`source auto`); histórico v0–v4 preservado.

### F4.3 — Exportações (7 formatos, download no navegador)

`GET /api/songs/:id/export` lista os formatos; `GET .../export/:fmt` (alphatex, musicxml, mid,
json, txt, lrc) devolve com `Content-Disposition` (`<sourceKey>-v<version>.<ext>`); **PDF** é montado
no navegador (`apps/web/src/export/pdfExport.ts`: jsPDF + svg2pdf, ambos MIT — cifra/letra em
texto e tablatura em **SVG próprio** convertido por svg2pdf).

Gerados para SM v3 (e LW v3): `alphatex` 18 893 B / 6 853 B · `musicxml` 941 902 B / 360 894 B ·
`mid` 26 195 B / 10 200 B · `json` 1 439 986 B / 574 020 B · `txt` 9 370 B / 2 795 B ·
`lrc` 1 708 B / 624 B · `pdf` 478 906 B / — (LW PDF não gerado no teste; botão é o mesmo).
Validação: ver §2 (AlphaTab, music21, mido/pretty_midi, pdftotext/pdftoppm). Capturas:
`docs/capturas/pdf-cifra.png`, `docs/capturas/pdf-tablatura.png`.

### F4.4 — Aceite

`docs/aceite.md` (este arquivo) + capturas em `docs/capturas/` (player com estudo ativo, editor de
tablatura, editor de cifra & letra, páginas do PDF) + README com estado final.

### F4.5 — Spike de timbre

`docs/spike-timbre.md` + `spike/f4_timbre.py`: 18 features em 3 stems; eixo **alto ganho × limpo**
separa com energia >4 kHz (One 2,23 % vs 0,21–0,40 %), centróide (1386 vs 607–843 Hz) e rolloff;
reverb/largura estéreo **não** separaram LW de SM — recomendação e limites no relatório. Não
integrado ao produto (ideia futura).

## 5. Critério da Fase 4 — "corrigir uma frase, ouvir a diferença, exportar e reimportar sem perda"

| Parte | Como foi verificado |
| :-- | :-- |
| corrigir uma frase | F4.2 no SM: texto e tempo da linha 2 alterados, salvo com revisão, player destacando a linha no tempo novo (43,6 s sem linha; 46,5 s com a editada) |
| ouvir a diferença | F4.1: audição da nota no editor muda de 138,59 Hz para 164,81 Hz ao corrigir a nota (RMS ~0,18 no analisador, funciona com `--mute-audio` no Chrome headless); no player a tab é regenerada e a nota editada aparece no AlphaTab |
| exportar | 7 formatos gerados para SM (e 6 para LW) a partir da versão corrente |
| reimportar sem perda | AlphaTex reimportado pelo parser do alphaTab (contagens idênticas às do banco); MusicXML e MIDI reimportados por music21/mido/pretty_midi; JSON carrega notas, acordes, letra, tab.json e alphaTex completos. **Não existe endpoint de importar JSON de volta** — "reimportar" foi verificado pela leitura independente dos formatos, não por um round-trip de volta ao banco |

## 6. Pendências e limitações conhecidas

1. **Gabarito manual de notas (≥ 80 % em trecho monofônico)** — único critério do §8 **não
   medido**; precisa que o Roberto aponte o trecho (ex.: solo de 8 compassos) e cole/forneça a
   transcrição de referência. Roteiro sugerido em `docs/testes.md`.
2. **MuseScore** não instalado nesta máquina: MIDI/MusicXML foram validados com `music21`,
   `mido` e `pretty_midi` (parse limpo). Conferência visual no MuseScore fica recomendada quando
   ele estiver disponível.
3. **Sem round-trip de importação JSON** (fora do escopo dos cartões): exportação verificada por
   reimportação nos parsers de cada formato.
4. No SM o editor de tablatura mostra 201 compassos na grade (a grade do `beat_this` cobre o
   áudio até o fim) enquanto a tab tem 184 compassos (a transcrição acaba antes do trecho final
   instrumental) — cosmético; notas e tab.json seguem alinhados ao último compasso com nota.
5. A cifra/letra do SM usa linhas alinhadas a partir da letra colada (LRCLIB falhou por duração:
   vídeo 433 s × estúdio 358 s); a fonte de cada linha está no banco/revisões.
6. `pip` acusa conflito `onnx-weekly` × `basic-pitch` no venv único (herdado da F1; não bloqueia
   MuScriptor/Demucs).

## 7. Testes automatizados (estado final)

- **API**: 13 testes (`npm test` em `apps/api`) — inclui F4.1/F4.2/F4.3 (versões, edição de
  tab/letra/acordes, exportações) e a regra dos 0 jobs.
- **Engine**: 48 testes pytest (`make test`).
- **Web**: `npm run build` (tsc + vite) ok; `npm run typecheck` ok.
- Medições no Chrome real (CDP) listadas nos §2–§4.
