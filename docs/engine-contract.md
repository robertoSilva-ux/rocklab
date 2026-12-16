# Contrato do engine (`rocklab-engine`)

O engine é uma CLI Python. O servidor Node **nunca faz inferência**: ele spawna a CLI, lê o progresso
em stderr e o resultado em stdout, e grava no banco. Este documento é o contrato que as duas partes
seguem.

```
rocklab-engine <subcomando> ... 
  stderr:  PROGRESS <0-100> <mensagem>     (uma linha por evento, flush imediato)
  stdout:  uma única linha JSON            (resultado da etapa OU {"error": {...}})
  exit:    0 = sucesso; 1 = erro (JSON de erro); 130 = interrompido
```

## Subcomandos

| Comando | Entrada | Artefatos em `<song_dir>/` |
| :-- | :-- | :-- |
| `version` | — | — (imprime versão, python, contrato) |
| `import <url\|arquivo> [--out DIR] [--force]` | URL do YouTube ou caminho local | `video.mp4`, `mix.wav`, `meta.json`, `video.jpg`, `logs/yt-dlp.log` |
| `separate <dir> [--model htdemucs_6s.yaml] [--skip] [--force]` | `mix.wav` | `stems/{guitar,vocals,drums,bass,piano,other}.wav`, `logs/separate.log` |
| `transcribe <dir> [--engine muscriptor\|basic_pitch] [--model small\|medium] [--instrument auto\|distorted_electric_guitar\|clean_electric_guitar\|acoustic_guitar] [--force]` | `stems/guitar.wav` (ou `mix.wav`) + `mix.wav` | `events.json`, `beats.json`, `work/…` (saídas cruas do motor), `logs/*.log` |
| `chords <dir> [--force]` | `events.json`, `beats.json`, `stems/bass.wav` (opcional) | `chords.json` |
| `lyrics <dir> [--lrclib-id N] [--tolerance 2.0] [--no-align] [--force]` | `meta.json`, `stems/vocals.wav`, `lyrics.txt` (opcional) | `lyrics.json`, `lyrics.lrc` (quando LRCLIB) |
| `arrange <dir> [--tuning auto\|EADGBE\|HALF_DOWN\|DROP_D] [--capo N] [--bar-offset-beats 0..3] [--time-signature 4/4] [--force]` | `events.json`, `beats.json`, `meta.json`, `chords.json` (afinação sugerida) | `tab.alphatex`, `tab.json` |
| `process <url\|arquivo> [--out DIR] [mesmas flags]` | — | roda as 6 etapas em ordem |

**Idempotência (regra de ouro):** toda etapa verifica o artefato de saída antes de rodar; se ele
existe (e `--force` não foi passado), a etapa imprime `PROGRESS 100 <etapa> em cache — pulando` e
retorna `{"cached": true, ...}` sem trabalho. `process` também aceita `--no-separate` (modo "só
violão/guitarra": copia `mix.wav` para `stems/guitar.wav`).

### Códigos de erro (`{"error": {"code", "message", "details"}}`)

`INVALID_URL`, `NOT_FOUND`, `VIDEO_UNAVAILABLE`, `PRIVATE_VIDEO`, `MEMBERS_ONLY`, `AGE_RESTRICTED`,
`BOT_CHECK`, `DOWNLOAD_FAILED`, `INGEST_FAILED`, `FFPROBE_FAILED`, `SEPARATE_FAILED`,
`TRANSCRIBE_FAILED`, `UNKNOWN_ENGINE`, `UNKNOWN_TUNING`, `MISSING_INPUT`, `LRCLIB_UNREACHABLE`,
`MISSING_TOOL`, `INTERNAL`.

`lyrics` é a única etapa em que "não achei letra" **não** é erro: termina com `exit 0` e
`{"source": "none", "reason": "..."}` (etapa não derruba o pipeline).

## Artefatos (JSON)

### `meta.json`
`{ id, sourceType: "youtube"|"file", sourceUrl, title, channel, uploadDate, durationSec, thumbnail,
   files: {video, mix, thumbnail}, webpageUrl }`

### `events.json` (contrato de notas — usado por chords/arrange/player)
```json
{
  "stage": "transcribe", "engine": "muscriptor", "engineVersion": "0.4.0", "model": "small",
  "instrument": "distorted_electric_guitar", "sourceStem": "guitar.wav",
  "params": { "instrument": "…", "model": "small" },
  "bpm": 101.57,                 // mediana do mapa de tempo (MuScriptor) — ou null
  "bpmMap": [ { "time": 20.5, "bpm": 133.6 }, … ],   // 133 mudanças na One
  "beatGrid": "beats.json",
  "noteCount": 3681,
  "notes": [ { "startTime": 20.55, "endTime": 20.75, "midiNote": 47,
               "velocity": null, "confidence": null, "instrument": "…" } ],
  "source": { … caminhos dos arquivos crus do motor … }
}
```
`notes[]` ordenado por `startTime`. `midiNote` = 0–127 (nota MIDI; sem string/fret — isso é `arrange`).

### `beats.json` (grade de tempo — **sempre do MIX**, nunca do stem de guitarra)
`{ bpm, bpmFiltered, medianIoi, medianIoiFiltered, beats: [t0, t1, …] }` (beat_this 1.1.0).
`bpm` = 60/IOI mediano cru; `bpmFiltered` = mediana dos IOIs em [0,2, 1,2] s (músicas com seção em
tempo dobrado dão números diferentes — ver RELATORIO F0.3).

### `chords.json`
```json
{
  "stage": "chords", "bpm": 101.57, "window": "bar", "bassUsed": true,
  "key": { "root": "E", "mode": "minor", "correlation": 0.864 },
  "vocabulary": ["Em","G","Am","Bm","C","D","Em7","Am7","B7"],
  "bars": [ { "measure": 1, "startTime": 20.52, "endTime": 22.6, "beat": 4,
              "chordName": "G", "confidence": 0.42 } ],
  "progression": "G G G …"
}
```
Janelas = compassos de 4 batidas do `beats.json` (fallback: grade fixa pelo bpm). Tom estimado por
correlação de Krumhansl; vocabulário diatônico do tom (tríades + m7 nas menores + V7). `confidence` =
margem (0–1) do melhor acorde sobre o segundo colocado.

### `lyrics.json`
```json
{
  "stage": "lyrics", "source": "lrclib" | "aligned" | "none", "reason": null,
  "track": "One", "artist": "Metallica",
  "matched": { "id": 8019152, "trackName": "One", "artistName": "Metallica", "albumName": "…",
               "duration": 464.0, "hasWordSync": false, "durationDiff": 0.47 },
  "lrcPath": "lyrics.lrc",
  "lines": [ { "startTime": 106.06, "endTime": 110.0, "text": "I can't remember anything",
               "source": "lrclib" } ]
}
```
- **Nível 1 (lrclib):** busca por título/canal (limpos de "(Official Video)" etc.), casa `duration`
  ±2 s, lê `lyricsfile` (ms) ou `syncedLyrics` (LRC). `User-Agent` identificado.
- **Nível 2 (aligned):** se existir `lyrics.txt` na pasta da música (uma linha de letra por linha) e
  `stems/vocals.wav`, faz alinhamento forçado CTC com `torchaudio.pipelines.MMS_FA` (blocos de 30 s na
  GPU; ~15 s para 7 min de voz). Precisão medida contra o LRCLIB da One: **|Δ| mediano 0,61 s** no
  início da linha (algumas linhas erram feio — ver RELATORIO F1.6; é fallback para ao vivo).
- **Nível 3 (ASR):** não implementado na F1 (fica para a F2/F4 se fizer falta).

### `tab.json` e `tab.alphatex`
```json
{
  "stage": "arrange", "tuning": "EADGBE", "capo": 0, "tuningMidi": [40,45,50,55,59,64],
  "timeSignature": "4/4", "bpm": 102, "stepSeconds": 0.1302, "gridAnchor": 20.52,
  "beatsPerBar": 4, "subdivision": 4, "bars": 244,
  "notes": [ { "startTime": 20.64, "slot": 3, "bar": 0, "midiNote": 47,
               "string": 4, "fret": 4, "confidence": null, "technique": null } ]
}
```
- `string` em numeração alphaTex (**1 = corda mais aguda**); `fret` 0–22; `capo` desloca a afinação.
- Digitação por Viterbi (ADR-04): custo interno do acorde (abertura de mão > 4 casas, cordas soltas,
  cordas graves) + transições `w1·|Δcasa| + w2·Δcorda`; até 160 estados por ataque.
- `tab.alphatex` é aceito pelo parser oficial do alphaTab 1.9.0 (`ScoreLoader.loadAlphaTex`).
  Formato: `\title`, `\artist`, `\tempo`, `\track`, `\tuning (E4 B3 G3 D3 A2 E2)`, `\ts (4 4)` e um
  compasso por linha com `:16`, notas `casa.corda` (acordes entre parênteses) e `r` para pausas.
  A fase do primeiro compasso assume que `beats[0]` é um tempo forte (limitação conhecida: a F2/F3
  pode ajustar a fase do downbeat ou permitir offset).

### Arquivos de apoio
`work/` (saídas cruas do motor: `muscriptor_small.json`, `muscriptor_small.mid`, `bp_out/…`),
`logs/` (um log por subprocesso), `spike/` (artefatos do spike F0 — fora do contrato).


## Novidades da F2.5 (16/12/2026)

- **`transcribe --instrument auto` (padrão)**: heurística de timbre sobre o stem de guitarra —
  centroide espectral mediano (Hz), razão de energia acima de 3 kHz e dinâmica do RMS (librosa, ~1 s):
  `distorted_electric_guitar` se centroid ≥ 1400 Hz **ou** hiRatio3k ≥ 0.19; `acoustic_guitar` se
  centroid ≤ 900 Hz e hiRatio3k < 0.12; senão `clean_electric_guitar`. Medido nas 3 músicas:
  One `distorted` (2194 Hz / 0.279), Little Wing `clean` (1040 Hz / 0.117), Simple Man `distorted`
  (1466 Hz / 0.113). Os números vão em `events.json.params.instrumentFeatures` e o pedido original
  em `params.instrumentRequested` (`auto`|`manual`). **O caso `acoustic` não tem exemplo no conjunto
  de teste — limiar provisório.** Também vale lembrar: `--instrument` só afeta execuções novas (o
  cache de `events.json` compara engine+model).
- **`chords.json` → `suggestedTuning` + `suggestedTuningReason`**: escolhe entre `EADGBE`,
  `HALF_DOWN` e `DROP_D` por **encaixe das notas** (quantas notas dos eventos caem no range de cada
  afinação; migalha de 0,5 %/5 notas para trocar) — o tom sozinho não decide (Little Wing e Simple
  Man dão F# maior). Resultado: One → EADGBE, Little Wing → HALF_DOWN, Simple Man → HALF_DOWN
  (Simple Man é meio-tom abaixo: 24 notas em Eb2 — corrigido em relação à F1).
- **`arrange --tuning auto` (padrão)** lê `chords.json.suggestedTuning` (fallback EADGBE);
  `--bar-offset-beats N` (0–3) descarta N tempos iniciais da grade (anacruse/pick-up): o novo
  `gridAnchor` é o tempo seguinte e `barOffsetBeats` vai para o `tab.json` (o `.alphatex` continua
  válido; notas antes do novo âncora caem no slot 0).


## Novidades da F2.6 / F2.8 (16/12/2026)

- **`transcribe` MuScriptor em passada única** (`engine/rocklab_engine/muscriptor_driver.py`): o CLI
  do muscriptor 0.4 só escreve um formato por execução (`-f json` OU `-f midi`), então antes o modelo
  rodava 2× (medido: JSON-only 124 s de parede na One). O driver importa a API interna
  (`TranscriptionModel.detect_beat_grid_for` + `transcribe` + `events_to_midi_bytes`) e grava, de
  **uma inferência**: `work/muscriptor_<model>.json` (mesmo formato do CLI), `.mid` e
  `.grid.json` (bpm, beatsPerBar, firstDownbeat, steady, onsetDelay, beatSubdivision, beats).
  Medido na One: **137,1 s de parede** (vs ~240 s para as duas passadas), **3681/3681 notas idênticas**
  à base da F1 (greedy é determinístico). Se o driver falhar (mudança de API interna) o `transcribe`
  cai sozinho no caminho CLI em duas passadas (`params.muscriptorRun = single | double-fallback | cache`).
  As notas continuam vindo do JSON cru: o MIDI desloca as notas em `-onset_delay` para alinhar à grade
  (visto em `muscriptor/utils/midi.py`), então o MIDI/grid só servem para mapa de tempo/metadados.
- **`events.json`** ganhou `muscriptorGrid` (o BeatGrid resolvido pelo driver) e `confidenceSource`.
- **Confiança heurística por nota** (`engine/rocklab_engine/confidence.py`, F2.8): nem MuScriptor 0.4
  nem Basic Pitch 0.4 expõem probabilidade por nota, então `confidence` vem de uma heurística 0,05–0,95:
  base 0,80; −0,35 duração < 50 ms; −0,15 duração > 6 s; −0,35 mais de 6 ataques simultâneos; −0,20
  mais de 4; −0,25 fora do range MIDI 40–86 (E2–D#6). `events.json.confidenceSource` diz que é
  heurística (não probabilidade do modelo). Na One: 3484 notas 0,8 · 195 0,6 · 1 0,45 · 1 0,25.
- **Grafia enarmônica por tom** (`chords.py::_key_speller`, F2.8): acordes/vocabulário/tom são
  grafados pela armadura do tom (relativo maior quando menor): E menor → Em G Am Bm C D; F# maior →
  F# G#m A#m B C# D#m (pc 5 = E#, não F); Eb menor → Eb F Gb Ab Bb Cb Db. `chords.json` ganhou
  `spelling: sharps|flats`. Resultado nas músicas: One `G Bm…` (E menor, sharps) — inalterado;
  Little Wing `D#m G#m7 G#m7 G#m7 A#m…` (antes `Ebm Abm7 Abm7 Abm7 Bbm`); Simple Man `G#m7 F# B…`.


## Novidades da F3.1 (16/12/2026)

- **`video_mute.mp4`**: o `import` agora também gera `video_mute.mp4` (ffmpeg `-an -c:v copy
  -movflags +faststart`, ~0,1 s) e grava `meta.files.videoMute`. Motivo medido: o `<video>` do player
  é mudo, mas com a faixa de áudio presente o Chromium reconfigura o resampler a cada mudança de
  `playbackRate` e perde tempo (0,964× com áudio vs. 1,045× no arquivo sem áudio sob a mesma
  oscilação de rate) — e a correção fina de sincronia usa `playbackRate`. Dirs antigos ganham o
  remux sozinhos (ramo cache do import) e `apps/api/scripts/backfill-video-mute.ts` registra o
  Asset `VIDEO_MUTE` para o que já existia.
