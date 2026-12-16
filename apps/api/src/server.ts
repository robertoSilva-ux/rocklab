// Servidor local do RockLab: API + loop do runner (1 job pesado por vez).
import { DATA_DIR, ENGINE_BIN, PORT } from './config.js';
import { createPrismaClient } from './db.js';
import { createEngineRunner } from './engine.js';
import { processNextJob, requeueOrphanJobs } from './songs.js';
import { createApp } from './app.js';

const prisma = createPrismaClient();
const runner = createEngineRunner(ENGINE_BIN);
const deps = { prisma, runner, dataDir: DATA_DIR };

const requeued = await requeueOrphanJobs(prisma);
const app = createApp(deps);
await app.listen({ port: PORT, host: '127.0.0.1' });
console.log(JSON.stringify({ listening: `http://127.0.0.1:${PORT}`, dataDir: DATA_DIR, engineBin: ENGINE_BIN, requeuedJobs: requeued }));

let busy = false;
setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    while (await processNextJob(deps)) {
      /* segue enquanto houver job pronto (respeita a ordem das etapas) */
    }
  } catch (e) {
    console.error('runner loop error:', e);
  } finally {
    busy = false;
  }
}, 500);
