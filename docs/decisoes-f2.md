# Decisões da F2 (D1) — 16/12/2026

Respostas do Roberto ao cartão D1 do quadro `rocklab`, com o que cada uma fixa no backlog.

| # | Pergunta | Decisão | Consequência |
| :-- | :-- | :-- | :-- |
| 1 | Motor padrão | **MuScriptor `small`** | Padrão da API/UI; `basic_pitch` e `medium` ficam como opções explícitas (`POST /process`/UI). |
| 2 | Afinação sugerida pela tonalidade | **Sim** | `chords` grava `suggestedTuning` (regra em F2.5: Eb/D# menor ou Gb/F# maior → `HALF_DOWN`; senão `EADGBE`); `arrange --tuning auto` usa; a UI mostra a sugestão e deixa trocar. |
| 3 | Fase do downbeat | **Manual por agora** | `arrange --bar-offset-beats N` (0–3) + `barOffsetBeats` no `tab.json`; ajuste fino no player via `offsetMs`; detecção automática (energia de baixo/bumbo) fica para depois. |
| 4 | Instrumento | **Heurística automática no engine por ora** + troca manual na UI | `transcribe --instrument auto` (centroide/crest espectral do stem). **Ideia futura do Roberto, anotada:** ir além do instrumento e estimar um *perfil de timbre* — afinação/ajuste de guitarra, **echo, reverb, delay, ganho, distorção, fuzz** etc. → cartão F4.5 (futuro), sem entrar no caminho crítico. |
| 5 | Upload de arquivo local | **Fora da F2.2** | F2.2 fica só com URL do YouTube; o engine já aceita arquivo (`sourceType=file`), e o upload na UI vira um cartão curto depois. |
| 6 | MuScriptor 2× | **Investigar** | F2.6 mede a passada única (midi só, ou json + grade do beat_this) contra a rota atual; se a perda de qualidade não compensar, mantém-se o 2× com o custo documentado (~223 s na One). |

## Notas
- As recomendações do D1 foram aceitas integralmente; nada descartado além do que já é "depois"
  (downbeat automático, perfil de timbre, upload).
- Ideia do perfil de timbre registrada em cartão próprio (F4.5) para não poluir a F2.
