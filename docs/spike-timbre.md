# F4.5 (spike) — Perfil de timbre da guitarra nas 3 músicas

Data: 17/12/2026 · ideia futura do backlog (**fora do caminho crítico**, não integrada ao produto).
Script: `spike/f4_timbre.py` (librosa, 22050 Hz mono; estéreo em 30 s do meio).
Reproduzir: `engine/.venv/bin/python spike/f4_timbre.py` (~64 s nas 3 músicas).

## Pergunta do spike

O stem `stems/guitar.wav` (Demucs 6s) já existe para toda música processada. Dá para extrair
um "perfil de timbre" barato o bastante para, no futuro, sugerir alto ganho × limpo (ou pré-
selecionar amp/preset, alimentar busca por similaridade)? Quais features **realmente separam**
as três músicas reais (One = metal, Little Wing = limpo abafado, Simple Man = limpo/leve ao vivo)?

## Método

Features por música: níveis/RMS (crest, faixa dinâmica, piso de ruído), espectrais nos trechos
ativos (centróide, largura, rolloff 85 %, flatness, energia por faixa <200 Hz / 200 Hz–4 kHz / >4 kHz),
razão harmônico/percussivo (HPSS), densidade de ataques (onsets/s), decaimento em dB/s nos
50–350 ms após cada ataque (proxy de sustain/reverb), largura estéreo (side/mid) e correlação L/R.

## Números

| Métrica | One (metal) | Little Wing | Simple Man |
| :-- | --: | --: | --: |
| Duração do stem (s) | 464,47 | 146,45 | 433,08 |
| Crest factor global (dB) | 21,48 | 16,94 | 18,03 |
| Crest nos trechos ativos (dB) | 21,85 | 17,43 | 18,26 |
| Faixa dinâmica ativa p95–p10 (dB) | 10,21 | 14,16 | 6,63 |
| **Centróide espectral (Hz)** | **1386,1** | 606,6 | 842,9 |
| Largura espectral (Hz) | 1163,5 | 561,4 | 653,7 |
| Rolloff 85 % (Hz) | 3499,9 | 2009,8 | 2637,2 |
| Flatness espectral (média) | 0,00219 | 0,00049 | 0,00037 |
| Energia <200 Hz (%) | 32,86 | 32,65 | 8,27 |
| Energia 200 Hz–4 kHz (%) | 64,91 | 67,14 | 91,32 |
| **Energia >4 kHz (%)** | **2,23** | **0,21** | **0,40** |
| Razão harmônica (HPSS) | 0,8788 | 0,8968 | 0,9090 |
| Densidade de ataques (onsets/s ativos) | 2,101 | 1,962 | 1,095 |
| Decaimento pós-ataque (dB/s, mediana) | −1,27 | −3,90 | −0,17 |
| Largura estéreo side/mid (dB) | −4,98 | −5,86 | −3,55 |
| Correlação L/R | 0,5181 | 0,6274 | 0,3945 |
| Piso de ruído relativo (dB) | −19,88 | −29,31 | −13,52 |

## Leitura

- **Separa bem alto ganho × limpo**: energia acima de 4 kHz (One 2,23 % contra 0,21–0,40 % =
  **5,6×–10,6×**), centróide (1386 Hz contra 607–843 Hz), rolloff 85 % (3500 Hz contra 2010–2637 Hz)
  e flatness (4–6× maior). É o sinal de distorção/harmônicos altos que se espera de metal.
  A regra `>4 kHz ≥ 1 %` **ou** `centróide ≥ 1100 Hz` → "provável alto ganho/distorção" acerta as 3.
- **Não separou** Little Wing de Simple Man (ambas "limpo/leve"): o decaimento medido foi
  −3,90 dB/s na LW (mais rápido!) e −0,17 dB/s na SM — o oposto do esperado para "reverb", porque
  o stem do Demucs mistura cauda de reverb com o gate/compressor e a detecção de onsets em
  gravação ao vivo pega bateria/plateia vazando; a largura estéreo também ficou próxima
  (−5,9 vs −3,6 dB). **Clean × crunch/reverb** precisa de feature melhor: THD/razão de harmônicos
  ímpares, envelope de cauda após nota isolada ou embeddings de timbre.
- Faixa dinâmica e crest não serviram para distinguir ganho (One tem crest 21,9 dB, maior que as
  limpas — o riff é esparso e o stem tem pausas; compressão real seria vista melhor em RMS de
  janelas curtas dentro das seções tocadas).
- O piso de ruído da SM (−13,5 dB) e a energia <200 Hz menor (8 % vs 33 %) refletem o vazamento de
  plateia/bateria no stem ao vivo — sinal útil para "qualidade do stem", não para timbre.
- Custo: ~64 s para 3 músicas (~1 min de CPU por ~17 min de áudio = ~0,06× real), sem GPU.

## Recomendação (se virar cartão real)

1. Escopo mínimo útil: **classificador de "ganho"** (limpo / crunch / alto ganho) com as 3 features
   que separaram (energia >4 kHz, centróide, rolloff) + flatness — barato e explicável.
2. **Não** usar decaimento/estéreo como "tem reverb" sem antes validar em mais músicas ou trocar
   a medição (nota isolada / modelo de decaimento em duas exponenciais).
3. Guardar no banco um `TimbreProfile` (songId, featuresJson, rótulo, versão da regra) só quando
   existir consumidor: ex. filtro na biblioteca ou escolha de presets de amp na F5.
4. Antes de integrar: ampliar a amostra (mais limpo, crunch e alto ganho) — 3 músicas não validam
   um classificador; o spike só mostra que as features são baratas e que o eixo de ganho é viável.
