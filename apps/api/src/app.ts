// Rotas HTTP da API local do RockLab (F2.2/F2.3).
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import type { Deps } from './songs.js';
import { createSongFromUrl, enqueueJobs, jobEvents, songDirFor, videoIdFromUrl } from './songs.js';
import { registerEditRoutes } from './edits.js';

const CreateSongBody = z.object({ url: z.string().min(8) });
const PatchSongBody = z
  .object({
    offsetMs: z.number().int().min(-5000).max(5000).optional(),
    capo: z.number().int().min(0).max(12).optional(),
  })
  .refine((b) => b.offsetMs !== undefined || b.capo !== undefined, { message: 'nada para atualizar' });

const ProcessBody = z
  .object({
    force: z.boolean().optional(),
    engine: z.enum(['muscriptor', 'basic_pitch']).optional(),
    model: z.string().optional(),
    instrument: z.string().optional(),
    tuning: z.string().optional(),
    capo: z.number().int().min(0).max(12).optional(),
    skipSeparate: z.boolean().optional(),
  })
  .default({});

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.json': 'application/json',
  '.lrc': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function parseJsonField<T>(s: string | null, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

function jobSummary(j: any) {
  return {
    id: j.id,
    step: j.step,
    status: j.status,
    progress: j.progress,
    message: j.message,
    errorCode: j.errorCode,
    engine: j.engine,
    engineVersion: j.engineVersion,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
  };
}

async function songDetail(prisma: PrismaClient, dataDir: string, id: string) {
  const song = await prisma.song.findUnique({
    where: { id },
    include: {
      assets: { orderBy: { kind: 'asc' } },
      jobs: { orderBy: { createdAt: 'asc' } },
      lyricLines: { orderBy: { seq: 'asc' } },
    },
  });
  if (!song) return null;
  // F4.1: o player usa a TRANSCRIÇÃO CORRENTE (pode ser uma versão antiga reativada)
  const trInclude = {
    noteEvents: { orderBy: { startTime: 'asc' as const } },
    chordEvents: { orderBy: { startTime: 'asc' as const } },
  };
  const tr =
    (song.currentTranscriptionId ? await prisma.transcription.findUnique({ where: { id: song.currentTranscriptionId }, include: trInclude }) : null) ??
    (await prisma.transcription.findFirst({ where: { songId: id }, orderBy: { version: 'desc' }, include: trInclude }));

  const missing: string[] = [];
  for (const a of song.assets) {
    if (!fs.existsSync(path.join(dataDir, a.relativePath))) missing.push(a.kind);
  }
  const needsReprocess = song.status !== 'ready' || !song.currentTranscriptionId || missing.length > 0;

  return {
    id: song.id,
    sourceKey: song.sourceKey,
    sourceType: song.sourceType,
    sourceUrl: song.sourceUrl,
    title: song.title,
    artist: song.artist,
    durationSec: song.durationSec,
    status: song.status,
    tuning: song.tuning,
    capo: song.capo,
    offsetMs: song.offsetMs,
    thumbnailPath: song.thumbnailPath,
    thumbnailUrl: song.thumbnailPath ? `/api/songs/${song.id}/stream/thumbnail` : null,
    createdAt: song.createdAt,
    updatedAt: song.updatedAt,
    needsReprocess,
    missingAssets: missing,
    assets: song.assets.map((a) => ({
      kind: a.kind,
      relativePath: a.relativePath,
      bytes: a.bytes,
      durationSec: a.durationSec,
      url: `/api/songs/${song.id}/stream/${a.kind.toLowerCase()}`,
    })),
    jobs: song.jobs.map(jobSummary),
    transcription: tr && {
      id: tr.id,
      version: tr.version,
      parentId: tr.parentId,
      instrument: tr.instrument,
      engine: tr.engine,
      engineVersion: tr.engineVersion,
      model: tr.model,
      tuning: tr.tuning,
      capo: tr.capo,
      timeSignature: tr.timeSignature,
      bpm: tr.bpm,
      bpmMap: parseJsonField(tr.bpmMapJson, []),
      beats: parseJsonField(tr.beatsJson, []),
      key: { root: tr.keyRoot, mode: tr.keyMode, correlation: tr.keyCorrelation },
      params: parseJsonField(tr.paramsJson, {}),
      createdAt: tr.createdAt,
      notes: tr.noteEvents.map((n) => ({
        startTime: n.startTime,
        endTime: n.endTime,
        midiNote: n.midiNote,
        velocity: n.velocity,
        confidence: n.confidence,
        string: n.string,
        fret: n.fret,
        technique: n.technique,
        source: n.source,
      })),
      chords: tr.chordEvents.map((c) => ({
        id: c.id,
        measure: c.measure,
        startTime: c.startTime,
        endTime: c.endTime,
        beat: c.beat,
        chordName: c.chordName,
        confidence: c.confidence,
        source: c.source,
      })),
    },
    lyrics: song.lyricLines.map((l) => ({
      seq: l.seq,
      startTime: l.startTime,
      endTime: l.endTime,
      text: l.text,
      source: l.source,
      wordTimings: parseJsonField(l.wordTimingsJson, null),
    })),
  };
}

function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return 'invalid';
  const [, a, b] = m;
  let start: number;
  let end: number;
  if (a === '' && b === '') return 'invalid';
  if (a === '') {
    // sufixo: últimos N bytes
    const n = Number(b);
    if (!Number.isFinite(n) || n <= 0) return 'invalid';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === '' ? size - 1 : Number(b);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}

export function createApp(deps: Deps): FastifyInstance {
  const { prisma, dataDir } = deps;
  const app = Fastify({ logger: false });
  app.register(cors, { origin: true });

  app.get('/api/health', async () => ({ ok: true, dataDir }));

  app.post('/api/songs', async (req, reply) => {
    const parsed = CreateSongBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: 'INVALID_BODY', message: parsed.error.message } });
    if (!videoIdFromUrl(parsed.data.url)) {
      return reply.code(400).send({ error: { code: 'INVALID_URL', message: 'URL do YouTube inválida' } });
    }
    const res = await createSongFromUrl(prisma, parsed.data.url);
    if (!res) return reply.code(400).send({ error: { code: 'INVALID_URL', message: 'URL do YouTube inválida' } });
    const song = await songDetail(prisma, dataDir, res.song.id);
    return reply.code(res.created ? 201 : 200).send({ created: res.created, song });
  });

  app.get('/api/songs', async () => {
    const songs = await prisma.song.findMany({ orderBy: { createdAt: 'desc' }, include: { assets: true, jobs: { orderBy: { createdAt: 'desc' }, take: 8 } } });
    return {
      songs: songs.map((s) => {
        const active = s.jobs.find((j) => j.status === 'running') ?? s.jobs.find((j) => j.status === 'queued') ?? null;
        return {
          id: s.id,
          sourceKey: s.sourceKey,
          title: s.title,
          artist: s.artist,
          durationSec: s.durationSec,
          status: s.status,
          tuning: s.tuning,
          thumbnailUrl: s.thumbnailPath ? `/api/songs/${s.id}/stream/thumbnail` : null,
          activeJob: active ? jobSummary(active) : null,
          createdAt: s.createdAt,
        };
      }),
    };
  });

  app.get('/api/songs/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const detail = await songDetail(prisma, dataDir, id);
    if (!detail) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'música não encontrada' } });
    return detail;
  });

  // F3.1: persistir ajustes do player (offsetMs do vídeo vs áudio; capo)
  app.patch('/api/songs/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = PatchSongBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: { code: 'INVALID_BODY', message: parsed.error.message } });
    const song = await prisma.song.findUnique({ where: { id } });
    if (!song) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'música não encontrada' } });
    await prisma.song.update({ where: { id }, data: parsed.data });
    const detail = await songDetail(prisma, dataDir, id);
    return detail;
  });

  app.post('/api/songs/:id/process', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = ProcessBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: { code: 'INVALID_BODY', message: parsed.error.message } });
    const song = await prisma.song.findUnique({ where: { id } });
    if (!song) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'música não encontrada' } });
    const queued = await enqueueJobs(prisma, song, parsed.data);
    return { queued: queued.length, jobIds: queued };
  });

  app.delete('/api/songs/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const song = await prisma.song.findUnique({ where: { id } });
    if (!song) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'música não encontrada' } });
    await prisma.song.delete({ where: { id } });
    const dir = songDirFor(dataDir, song.sourceKey);
    const resolved = path.resolve(dir);
    if (resolved.startsWith(path.resolve(dataDir) + path.sep)) fs.rmSync(resolved, { recursive: true, force: true });
    return { deleted: true, id };
  });

  // ---------------- SSE de progresso ------------------------------------------------
  app.get('/api/songs/:id/events', async (req: FastifyRequest, reply) => {
    const { id } = req.params as { id: string };
    const song = await prisma.song.findUnique({
      where: { id },
      include: { jobs: { orderBy: { createdAt: 'asc' } } },
    });
    if (!song) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'música não encontrada' } });

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (event: string, data: unknown) => {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        /* conexão fechou */
      }
    };
    send('snapshot', { song: { id: song.id, status: song.status }, jobs: song.jobs.map(jobSummary) });

    const isDone = (['ready', 'failed'] as string[]).includes(song.status) && !song.jobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (isDone) {
      send('done', { status: song.status });
      res.end();
      return;
    }

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(hb);
      jobEvents.off('progress', onProgress);
      try {
        res.end();
      } catch {
        /* já fechado */
      }
    };
    const onProgress = (ev: any) => {
      if (ev.songId !== id) return;
      send('progress', ev);
      if (ev.status === 'failed' || (ev.status === 'done' && ev.step === 'ARRANGE')) {
        send('done', { status: ev.status === 'failed' ? 'failed' : 'ready' });
        cleanup();
      }
    };
    const hb = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, 15000);
    req.raw.on('close', cleanup);
    jobEvents.on('progress', onProgress);
  });

  // ---------------- tablatura (F3.2): alphaTex + tab.json, leitura pura sem enfileirar ------
  registerEditRoutes(app, { prisma, dataDir, getDetail: (songId: string) => songDetail(prisma, dataDir, songId) });

  app.get('/api/songs/:id/tab', async (req, reply) => {
    const { id } = req.params as { id: string };
    const song = await prisma.song.findUnique({ where: { id } });
    if (!song) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'música não encontrada' } });
    const dir = songDirFor(dataDir, song.sourceKey);
    const alphaPath = path.join(dir, 'tab.alphatex');
    const tabPath = path.join(dir, 'tab.json');
    if (!fs.existsSync(alphaPath) || !fs.existsSync(tabPath)) {
      return reply.code(404).send({ error: { code: 'TAB_NOT_READY', message: 'tablatura ainda não gerada (rode ARRANGE)' } });
    }
    return {
      alphatex: fs.readFileSync(alphaPath, 'utf8'),
      tab: JSON.parse(fs.readFileSync(tabPath, 'utf8')),
    };
  });

  // ---------------- mídia com Range (F2.3) -------------------------------------------
  app.get('/api/songs/:id/stream/:kind', async (req, reply) => {
    const { id, kind } = req.params as { id: string; kind: string };
    const song = await prisma.song.findUnique({ where: { id }, include: { assets: true } });
    if (!song) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'música não encontrada' } });

    let file: string | null = null;
    const k = kind.toLowerCase();
    if (k === 'thumbnail') {
      if (song.thumbnailPath) file = path.join(dataDir, song.sourceKey, song.thumbnailPath);
    } else {
      const asset = song.assets.find((a) => a.kind.toLowerCase() === k);
      if (asset) file = path.join(dataDir, asset.relativePath);
    }
    if (!file) return reply.code(404).send({ error: { code: 'ASSET_NOT_FOUND', message: `sem asset ${kind}` } });

    const resolved = path.resolve(file);
    if (!resolved.startsWith(path.resolve(dataDir) + path.sep) || !fs.existsSync(resolved)) {
      return reply.code(404).send({ error: { code: 'ASSET_NOT_FOUND', message: `arquivo ausente para ${kind}` } });
    }
    const stat = fs.statSync(resolved);
    const contentType = MIME[path.extname(resolved).toLowerCase()] ?? 'application/octet-stream';
    const range = parseRange(req.headers.range, stat.size);

    reply.hijack();
    const res = reply.raw;
    if (range === 'invalid') {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}`, 'Accept-Ranges': 'bytes' });
      res.end();
      return;
    }
    if (range === null) {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(resolved).pipe(res);
      return;
    }
    res.writeHead(206, {
      'Content-Type': contentType,
      'Content-Length': range.end - range.start + 1,
      'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(resolved, { start: range.start, end: range.end }).pipe(res);
  });

  return app;
}
