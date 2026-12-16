// Verificação de leitura do banco (F2.1): imprime contagens e uma Song com tudo junto.
import 'dotenv/config';
import { createPrismaClient } from '../src/db.js';

const prisma = createPrismaClient();

const counts = {
  songs: await prisma.song.count(),
  assets: await prisma.asset.count(),
  jobs: await prisma.job.count(),
  transcriptions: await prisma.transcription.count(),
  noteEvents: await prisma.noteEvent.count(),
  chordEvents: await prisma.chordEvent.count(),
  lyricLines: await prisma.lyricLine.count(),
};

const song = await prisma.song.findFirst({
  where: { status: 'ready' },
  include: {
    assets: true,
    transcriptions: {
      include: {
        noteEvents: { orderBy: { startTime: 'asc' }, take: 3 },
        chordEvents: { orderBy: { startTime: 'asc' } },
      },
    },
    lyricLines: { orderBy: { seq: 'asc' } },
  },
});

console.log(JSON.stringify({ counts, song: song && {
  title: song.title,
  status: song.status,
  tuning: song.tuning,
  assets: song.assets.map((a) => `${a.kind}:${a.relativePath}`),
  transcription: song.transcriptions[0] && {
    version: song.transcriptions[0].version,
    bpm: song.transcriptions[0].bpm,
    key: `${song.transcriptions[0].keyRoot} ${song.transcriptions[0].keyMode}`,
    notes: song.transcriptions[0].noteEvents.length,
    chords: song.transcriptions[0].chordEvents.map((c) => c.chordName),
  },
  firstLyric: song.lyricLines[0]?.text,
}}, null, 1));

await prisma.$disconnect();
