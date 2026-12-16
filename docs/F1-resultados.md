# RockLab — Fase 1 (pipeline CLI): resultados

Data: 16/12/2026. Máquina: RTX 3050 6 GB, 31 GB RAM, 28 threads, ffmpeg 9, Python 3.11.18.
Engine: `rocklab-engine` 0.1.0 (`engine/rocklab_engine/`), contrato em `docs/engine-contract.md`.

## Rodada completa nas 3 músicas de teste

| # | Música | Duração | Notas (MuScriptor small) | BPM | Tom detectado | Afinação usada | Compassos (tab) | Notas na tab | Letra | Tempo total do `process` |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| a | Metallica — One | 464,5 s | 3 681 | 101,6 (beats: 115,4) | **E menor** (r=0,86) | EADGBE | 244 | 3 681 (0 descartadas) | LRCLIB — 38 linhas (Δ 0,47 s) | ~6 min (etapas rodadas avulsas na F0) |
| b | Hendrix — Little Wing | 146,5 s | 1 113 | 70,4 (beats: 71,4) | **F# maior** = relativo de **Eb menor** (Hendrix meio-tom abaixo; escrita em E menor) | **HALF_DOWN** | 51 | 1 110 (3 fora do range) | LRCLIB — 12 linhas, **word-sync** (Δ 0,45 s) | **123 s** (0,84×) |
| c | Lynyrd Skynyrd — Simple Man (live 2015) | 433,1 s | 3 050 | 118,6 (beats: 120,0) | **F# maior**; afinação **HALF_DOWN** (corrigido na F2.5 — ver abaixo) | HALF_DOWN (era EADGBE na F1) | 184 | 3 035 (15 fora do range em HALF_DOWN; em EADGBE eram 39 — min MIDI 22 = ruído da plateia) | LRCLIB **falhou** (vídeo 433 s × estúdio 358 s, Δ 73 s) → **alinhamento forçado** com `lyrics.txt` (33 linhas) | **272 s** (0,63×) |

Os três `tab.alphatex` passam no parser oficial do alphaTab 1.9.0
(`ScoreLoader.loadAlphaTex` → `ok: true`, 1 track, 1 staff, compassos e 4/4 corretos).

Observações por música:

- **(a) One** — tom e afinação batem com Songsterr (E minor, E standard). Letra via LRCLIB.
  O tempo map do MuScriptor (101,6 BPM mediano, 133 mudanças) e o beat_this do mix (115,4 BPM)
  discordam porque a música tem seção em tempo dobrado (ver F0.3); o `arrange` usa a grade do
  beat_this (batidas reais) e o tempo medianо do MuScriptor no cabeçalho.
- **(b) Little Wing** — o detector de tom deu **F# maior** (relativo de D#/Eb menor), que é exatamente
  o que se espera de Hendrix em *Axis: Bold as Love*: **tudo meio-tom abaixo (Eb Ab Db Gb Bb Eb)** com
  cifra em E menor (a partitura da School of Rock confirma "Tune down 1/2 step" e "E minor" na forma).
  Por isso a tab roda com `--tuning HALF_DOWN` (sem isso, as 36 notas entre MIDI 34–39 caem fora da
  afinação e viram fallback errado — agora são descartadas com aviso). 36 notas < 40 indicam também
  vazamento do baixo no stem de guitarra. BPM 70,4 confere com a partitura (≈ 67–70).
- **(c) Simple Man (live)** — tom F# maior; o Acousterr lista EADGBE, mas a Wikipédia e a ficha da School of Rock dizem que o Simple Man foi tocado com **os violões meio-tom abaixo** (escrita em Lá menor/C maior → soa A♭ menor/B maior) e a transcrição tem **24 notas em Eb2 (MIDI 39)**, impossíveis em EADGBE: a corda 6 está em Eb. **Correção de rota (F2.5):** o `suggestedTuning` por encaixe de notas escolhe HALF_DOWN para o Simple Man e para o Little Wing (e EADGBE para a One); o EADGBE do Simple Man na F1 vinha só de referência de tablatura e foi corrigido em `docs/F1-resultados.md`/`testes.md`.
  É o pior caso do pipeline: plateia no stem, 39 notas fora do range (mínimo MIDI 22), letra do
  LRCLIB não casa por duração (oferta: estúdio 357,9 s) → fallback funcionou como planejado
  (`source: none` com `reason` e candidatos; e, com `lyrics.txt` colado, nivel 2 `aligned` gerou 33 linhas).

## O que foi implementado (F1.1–F1.7)

| Cartão | Entrega | Verificação executada |
| :-- | :-- | :-- |
| F1.1 | Monorepo (`engine/rocklab_engine/` com `ingest`, `separate`, `transcribe`, `chords`, `lyrics`, `arrange`, `cli`); `pyproject` com console script `rocklab-engine`; `apps/api` e `apps/web` como esqueletos (README + package.json); `Makefile`, `.env.example`, `docs/engine-contract.md`, seção de dev no README | `rocklab-engine version` → `{"version":"0.1.0", …}`; `make test` compila; contrato documenta JSON/erros/cache |
| F1.2 | `import`: adapter YouTube (yt-dlp com **cascata de formatos** e mapeamento de erro) e arquivo local (`file`); `meta.json` normalizado; cache idempotente | One: OK (cache); LW e SM: OK; erro 403 do YouTube mapeado como `BOT_CHECK` e a cascata resolveu (LW: tentativa 1 `137+140` → 403, tentativa 2 `399+251` → OK; SM: tentativa 1 `137+140` → OK) |
| F1.3 | `separate`: audio-separator `htdemucs_6s`, renames para `guitar/vocals/drums/bass/piano/other.wav`, `--skip` (modo só violão), VRAM/model dir | One 93 s (0,20×), pico 2 117 MB (F0); LW/SM separaram no pipeline (stems presentes); cache pula |
| F1.4 | `transcribe`: adapters **MuScriptor** (`-f json` + `-f midi` para mapa de tempo) e **Basic Pitch + beat_this**; `events.json` normalizado; `beats.json` (beat_this no mix) | One 3 681 notas, bpmMap 133; LW 1 113 notas / 17 mudanças; SM 3 050 notas / 107 mudanças; `confidence` null (motores não fornecem) |
| F1.5 | `chords` v3: janelas = compassos de 4 batidas; tom por Krumhansl; **vocabulário diatônico** (tríades + m7 + V7); chroma do baixo (`librosa`) com bônus de fundamental; Viterbi | One: tom **E menor (r=0,86)**, vocabulário `Em G Am Bm C D Em7 Am7 B7`; progressão `G Bm… D Em… Em×30` (confiança média 0,26, antes 0,05 no protótipo F0); LW 50 compassos; SM 183 compassos (F# maior) |
| F1.6 | `lyrics`: L1 LRCLIB (limpeza de título, casamento ±2 s, lyricsfile/LRC, `User-Agent`); L2 letra colada + **alinhamento forçado MMS_FA** (CTC próprio, blocos de 30 s na GPU); L3 ASR não implementado (documentado) | One: LRCLIB 38 linhas (Δ 0,47 s); LW: LRCLIB 12 linhas com word-sync; SM: L1 falhou como esperado → L2 alinhou 33 linhas em 16 s. Precisão do L2 na One (contra o LRC): **|Δ| mediano 0,61 s**; 6 linhas do Simple Man ficaram > 15 s (erros em 1ª linha e trechos repetidos) — é fallback, não fonte primária |
| F1.7 | `arrange`: quantização a 16 avos sobre a grade do `beats.json`; **Viterbi de digitação** (abertura de mão ≤ 5 casas, cordas distintas, custos w1=1,0 Δcasa / w2=0,8 Δcorda / w3=0,6 corda solta / w4=0,4 cordas graves); gerador de **AlphaTex**; `tab.json`; filtro de range pela afinação | One: 244 compassos, 3 681 notas; LW (HALF_DOWN): 51 compassos, 1 110 notas (3 descartadas); SM: 184 compassos, 3 011 notas (39 descartadas). Validação alphaTab 1.9.0: **ok nos 3** |

## Decisões/limitações conhecidas (levar para a F2/F3)

1. **Gabarito manual de notas (≥ 80 % em 8 compassos monofônicos, §8)** — **não medido nesta rodada**:
   o agente não escuta; precisa de um trecho de solo apontado pelo Roberto e da transcrição de
   referência em `docs/testes.md`. Proxy objetiva já disponível: concordância MuScriptor small ×
   medium = F1 0,60 (geral) e range/tonalidade a favor do small.
2. **Fase do primeiro compasso**: `arrange` assume `beats[0]` como tempo forte — em músicas com
   anacruse/anacrusa o compasso 1 pode sair deslocado (ajustável com um parâmetro de fase; F2).
3. **MuScriptor roda 2× por música** (json + midi, ~2× o tempo do `small`) só para obter o tempo map;
   otimização possível: derivar o mapa de tempo das próprias saídas json? (o json não traz BPM) — ou
   aceitar a grade do beat_this.
4. **`confidence` por nota = null** nos dois motores; o editor/peso por confiança da F4 vai precisar
   de heurística (ex.: proximidade da grade + suporte harmônico) ou do `.npz` do Basic Pitch.
5. **Nomes de acorde** usam sustenidos/bemóis fixos (`Ab` em vez de `G#` em tons com sustenidos);
   sonoramente equivalente — cosmético, F3.
6. **Letra L2 (alinhamento) erra em linhas repetidas/fim** — restringir a janela de busca por linha
   ou usar o LRCLIB como priors; aceitável como fallback de ao vivo (F2/F4).
7. **`arrange` com a afinação errada piora a tab** (LW é meio-tom abaixo): o projeto deveria guardar
   `tuning` e sugerir `HALF_DOWN` quando o tom detectado for relativo ao da cifra — ideia para F2/F3.
8. **O `process` não persiste um resumo do projeto** (o resumo vai só para stdout); o `meta.json`
   mais os JSONs de etapa cumprem isso na F1; a tabela `Song` da F2 será a fonte da verdade.
