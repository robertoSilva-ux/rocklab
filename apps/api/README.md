# apps/api

API local do RockLab — **esqueleto (F1.1)**. A implementação é a Fase 2 (cartões F2.1–F2.3):

- Node + TypeScript + Fastify + Prisma/SQLite (`rocklab.db`);
- orquestra o engine via `child_process` (ver `docs/engine-contract.md`), uma instância por vez de job
  pesado;
- tabela `Job` como fila (polling) — sem Redis/MinIO;
- responde pelos artefatos em `data/<songId>/` (incluindo `Range` para vídeo/áudio).

Enquanto a F2 não começa, o pipeline roda direto pelo CLI: `engine/.venv/bin/rocklab-engine process <url>`.
