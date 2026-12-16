// Backfill F3.1: gera data/<sourceKey>/video_mute.mp4 (remux -an) e registra o Asset VIDEO_MUTE
// para músicas importadas antes desta mudança. Idempotente.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createPrismaClient } from '../src/db.js';
import { DATA_DIR } from '../src/config.js';

const prisma = createPrismaClient();
const songs = await prisma.song.findMany({ include: { assets: true } });
for (const s of songs) {
  const video = s.assets.find((a) => a.kind === 'VIDEO');
  if (!video) continue;
  const vPath = path.join(DATA_DIR, video.relativePath);
  const mPath = path.join(DATA_DIR, s.sourceKey, 'video_mute.mp4');
  if (!fs.existsSync(mPath) || fs.statSync(mPath).size === 0) {
    if (!fs.existsSync(vPath)) {
      console.log('skip (sem video.mp4 no disco):', s.sourceKey);
      continue;
    }
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', vPath, '-an', '-c:v', 'copy', '-movflags', '+faststart', mPath]);
  }
  const bytes = fs.statSync(mPath).size;
  const relativePath = `${s.sourceKey}/video_mute.mp4`;
  await prisma.asset.upsert({
    where: { songId_kind: { songId: s.id, kind: 'VIDEO_MUTE' } },
    create: { songId: s.id, kind: 'VIDEO_MUTE', relativePath, bytes },
    update: { relativePath, bytes },
  });
  console.log('ok', s.sourceKey, bytes);
}
await prisma.$disconnect();
