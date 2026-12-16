# apps/web

SPA do RockLab — **esqueleto (F1.1)**. Implementação na Fase 2 (biblioteca) e Fase 3 (player):

- React 19 + TypeScript + Vite; Zustand; WaveSurfer.js; AlphaTab 1.9 (render da `tab.alphatex`);
  `@soundtouchjs/core` (time-stretch);
- duas leituras no mesmo relógio de áudio: **Cifra** (letra + acordes) e **Tablatura** (AlphaTab +
  cursor próprio + braço virtual);
- o vídeo em `data/<songId>/video.mp4` toca **mudo** e o áudio (`mix.wav`/stems) é o relógio mestre.
