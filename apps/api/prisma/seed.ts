// Seed de desenvolvimento do RockLab — SEM inferência (dados fake para a API/UI da F2).
// Uso: npm run seed   (idempotente: limpa as tabelas antes de inserir)
import 'dotenv/config';
import { createPrismaClient } from '../src/db.js';

const prisma = createPrismaClient();

async function main() {
  // limpa (ordem segura para FKs)
  await prisma.song.updateMany({ data: { currentTranscriptionId: null } });
  await prisma.noteEvent.deleteMany();
  await prisma.chordEvent.deleteMany();
  await prisma.lyricLine.deleteMany();
  await prisma.transcription.deleteMany();
  await prisma.job.deleteMany();
  await prisma.asset.deleteMany();
  await prisma.song.deleteMany();

  const key = 'seed-demo';
  const song = await prisma.song.create({
    data: {
      sourceType: 'youtube',
      sourceKey: key,
      sourceUrl: 'https://youtu.be/seedDEMO00',
      title: 'Demo Seed — Riff em E menor',
      artist: 'RockLab (fake)',
      durationSec: 30,
      thumbnailPath: 'video.jpg',
      status: 'processing',
      tuning: 'EADGBE',
      capo: 0,
      offsetMs: 0,
    },
  });

  const assets = await Promise.all(
    (
      [
        ['VIDEO', 'video.mp4', 12_000_000, 30],
        ['MIX', 'mix.wav', 5_300_000, 30],
        ['GUITAR', 'stems/guitar.wav', 5_300_000, 30],
      ] as const
    ).map(([kind, rel, bytes, dur]) =>
      prisma.asset.create({
        data: {
          songId: song.id,
          kind,
          relativePath: `${key}/${rel}`,
          bytes,
          durationSec: dur,
        },
      }),
    ),
  );

  const steps = ['IMPORT', 'SEPARATE', 'TRANSCRIBE', 'CHORDS', 'LYRICS', 'ARRANGE'] as const;
  for (const [i, step] of steps.entries()) {
    await prisma.job.create({
      data: {
        songId: song.id,
        step,
        status: 'done',
        progress: 100,
        message: `${step.toLowerCase()} ok (seed)`,
        engine: step === 'TRANSCRIBE' ? 'muscriptor' : null,
        engineVersion: step === 'TRANSCRIBE' ? '0.4.0' : null,
        paramsJson: JSON.stringify({ model: 'small', instrument: 'distorted_electric_guitar' }),
        startedAt: new Date(Date.now() - (steps.length - i) * 60_000),
        finishedAt: new Date(Date.now() - (steps.length - i) * 59_500),
      },
    });
  }

  const beats = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0];
  const tr = await prisma.transcription.create({
    data: {
      songId: song.id,
      version: 1,
      instrument: 'GUITAR',
      engine: 'muscriptor',
      engineVersion: '0.4.0',
      model: 'small',
      tuning: 'EADGBE',
      capo: 0,
      timeSignature: '4/4',
      bpm: 120,
      bpmMapJson: JSON.stringify([{ time: 0, bpm: 120 }]),
      beatsJson: JSON.stringify(beats),
      keyRoot: 'E',
      keyMode: 'minor',
      keyCorrelation: 0.86,
      overallConfidence: 0.7,
      paramsJson: JSON.stringify({ instrument: 'distorted_electric_guitar', model: 'small' }),
    },
  });

  // riff fake em E menor (posição aberta): midi, string (1=aguda), fret
  const riff: Array<[number, number, number]> = [
    [40, 6, 0],
    [47, 5, 2],
    [52, 4, 2],
    [55, 3, 0],
    [59, 2, 0],
    [64, 1, 0],
    [62, 2, 3],
    [59, 2, 0],
  ];
  for (const [i, [midi, str, fret]] of riff.entries()) {
    await prisma.noteEvent.create({
      data: {
        transcriptionId: tr.id,
        startTime: 0.5 + i * 0.5,
        endTime: 0.5 + i * 0.5 + 0.45,
        midiNote: midi,
        velocity: 90,
        confidence: 0.8,
        string: str,
        fret,
        source: 'auto',
      },
    });
  }
  const chords: Array<[number, string]> = [
    [1, 'Em'],
    [2, 'C'],
    [3, 'D'],
  ];
  for (const [measure, chordName] of chords) {
    await prisma.chordEvent.create({
      data: {
        transcriptionId: tr.id,
        measure,
        startTime: (measure - 1) * 2,
        endTime: measure * 2,
        beat: 4,
        chordName,
        confidence: 0.55,
        source: 'auto',
      },
    });
  }
  const lines: Array<[string, number, number]> = [
    ['Primeira linha da letra (seed)', 1.0, 3.0],
    ['Segunda linha da letra (seed)', 4.0, 6.0],
  ];
  for (const [i, [text, startTime, endTime]] of lines.entries()) {
    await prisma.lyricLine.create({
      data: {
        songId: song.id,
        seq: i + 1,
        startTime,
        endTime,
        text,
        source: 'lrclib',
      },
    });
  }

  await prisma.song.update({
    where: { id: song.id },
    data: { status: 'ready', currentTranscriptionId: tr.id },
  });

  console.log(
    JSON.stringify({
      seed: 'ok',
      songId: song.id,
      assets: assets.length,
      jobs: steps.length,
      transcriptionId: tr.id,
      notes: riff.length,
      chords: chords.length,
      lyricLines: lines.length,
    }),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
