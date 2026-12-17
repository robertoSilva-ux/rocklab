# Músicas de teste do MVP

Critério §8 do `requisitos-v4.md`: 3 músicas cobrindo os três cenários.

| # | Cenário | Música | URL (ID) | Duração do vídeo | O que valida |
| :-- | :-- | :-- | :-- | :-- | :-- |
| a | Banda completa, base + solo (letra conhecida) | Metallica — *One* (Official Music Video) | https://youtu.be/WM8bTdBs-cw | 465 s (7:45) | pipeline completo com banda; solo com trecho monofônico para o gabarito; cifra; letra |
| b | Guitarra limpa (banda completa, guitarra de destaque) | The Jimi Hendrix Experience — *Little Wing* (Official Audio) | https://youtu.be/35luFxHO5E0 | 146 s (2:26) | separação de guitarra limpa com banda; cifra (base em arpejo); impro/lead; letra com word-sync |
| c | Solo / riff de guitarra elétrica | Lynyrd Skynyrd — *Simple Man* (Live At The Florida Theatre / 2015) | https://youtu.be/Mqfwbf3X8SA | 433 s (7:13) | solo de guitarra em performance ao vivo (com plateia): separação e transcrição mais difíceis; gabarito manual do solo |

## Letra no LRCLIB (verificado em 15/12/2026, busca com `User-Agent`)

| # | Resultado |
| :-- | :-- |
| a | Tem `syncedLyrics` (sem word-sync). O vídeo tem 465 s; há entradas com 464 s (diferença de 1 s, boa para casar com ±2 s) e outras com 473 s (versões S&M — não servem pelo tempo). |
| b | Entrada de 146 s com `syncedLyrics` **e** `hasWordSync: true` — casa exatamente com a duração do vídeo. |
| c | **Atenção:** o vídeo é ao vivo (433 s) e o LRCLIB só tem a versão de estúdio (~358 s, 75 s mais curta) → o casamento por duração ±2 s **falha** para este caso. É o caso real do fallback: usar `plainLyrics` do LRCLIB + **alinhamento forçado** no stem de voz (ou letra colada) com `source: "aligned"`. Um casamento "aproximado" também é possível, aceitando ajuste manual por linha/`offsetMs`. |

## Gabarito manual

Para o trecho monofônico (solo, 8 compassos) da música (a) — e, se der, do solo da (c) — anotar aqui a transcrição de referência (notas com tempo, altura, corda/casa) usada para medir o acerto de ≥ 80 %.

## Afinação dos vídeos (F2.5, 16/12)

- One: EADGBE (E menor).
- Little Wing: **HALF_DOWN** (Eb Ab Db Gb Bb Eb — Hendrix meio-tom abaixo; escrita em E menor).
- Simple Man (live): **HALF_DOWN** (24 notas em Eb2; a Wikipédia diz que todos os violões do Simple Man foram gravados meio-tom abaixo; o EADGBE do Acousterr não vale para esta gravação).


## F4 — editor, versões e exportações (17/12/2026)

- API: `npm test` em `apps/api` → **13 testes** (os 10 anteriores + `test/edits.test.ts` com F4.1
  versões/conflito/ativação e derivados regravados, F4.2 acordes + letra com revisão v0 e
  restauração, F4.3 exportações com alphaTex/MusicXML(`clef TAB`)/MIDI(`MThd` tipo 1)/JSON/txt/lrc,
  lista de 7 formatos e 404/400).
- Engine: `make test` → **48 testes** (inalterado; o spike F4.5 é script à parte).
- Web: `npm run build` ok; medições manuais no Chrome real (CDP) registradas em `docs/aceite.md`
  (edição de nota com audição/unidade, tab sincronizada na versão editada, letra e acorde editados
  refletidos no player e nas exportações, PDF renderizado e conferido visualmente).
- Validação independente dos formatos: alphaTab 1.9.0 (`importer.AlphaTexImporter` em Node),
  `music21` (MusicXML e MIDI sem warnings), `mido`/`pretty_midi` (SMF tipo 1, 3035 notas, 107
  tempos), `pdftotext`/`pdftoppm` (PDF de 11 páginas). **MuseScore não está instalado na máquina** —
  se ele existir, abrir os `.mid`/`.musicxml` exportados para conferência visual.
- Spike de timbre (F4.5): `engine/.venv/bin/python spike/f4_timbre.py --json saida.json` (~64 s);
  números e leitura em `docs/spike-timbre.md`.

Pendência do §8 ainda em aberto: **gabarito manual de notas (≥ 80 % em trecho monofônico)** —
aguarda o trecho/transcrição de referência do Roberto (sugestão: solo de 8 compassos de One).
