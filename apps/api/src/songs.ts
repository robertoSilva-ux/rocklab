// Serviço de músicas/jobs: criação idempotente, fila (tabela Job), execução do engine e
// persistência dos artefatos JSON no banco. Regra: GET nunca enfileira nada (F2.3).
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { STAGES, type Stage } from './config.js';
import type { EngineRunner, EngineRunResult } from './engine.js';

export interface Deps {
  prisma: PrismaClient;
  runner: EngineRunner;
  dataDir: string;
}

export interface ProcessOptions {
  force?: boolean;
  engine?: string;
  model?: string;
  instrument?: string;
  tuning?: string;
  capo?: number;
  skipSeparate?: boolean;
}

/** Eventos de progresso para o SSE: payload {songId, jobId, step, status, progress, message}. */
export const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(50);

export function videoIdFromUrl(url: string): string | null {
  for (const re of [
    /(?:youtu\.be\/)([A-Za-z0-9_-]{11})/,
    /[?&]v=([A-Za-z0-9_-]{11})/,
    /youtube\.com\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})/,
  ]) {
    const m = re.exec(url);
    if (m) return m[1]!;
  }
  return null;
}

export function songDirFor(dataDir: string, sourceKey: string): string {
  return path.join(dataDir, sourceKey);
}

function readJson(file: string): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, any>;
  } catch {
    return null;
  }
}

function fileBytes(file: string): number | null {
  try {
    return fs.statSync(file).size;
  } catch {
    return null;
  }
}

async function upsertAsset(prisma: PrismaClient, songId: string, sourceKey: string, dataDir: string, kind: string, rel: string, durationSec?: number | null) {
  const absolute = path.join(dataDir, sourceKey, rel);
  const relativePath = `${sourceKey}/${rel}`;
  const bytes = fileBytes(absolute);
  await prisma.asset.upsert({
    where: { songId_kind: { songId, kind } },
    create: { songId, kind, relativePath, bytes, durationSec: durationSec ?? null },
    update: { relativePath, bytes, durationSec: durationSec ?? null },
  });
}

// ------------------------------------------------------------------------------------ criação

export async function enqueueJobs(prisma: PrismaClient, song: { id: string; sourceUrl: string; tuning: string; capo: number }, opts: ProcessOptions = {}): Promise<string[]> {
  const created: string[] = [];
  for (const step of STAGES) {
    const latest = await prisma.job.findFirst({ where: { songId: song.id, step }, orderBy: { createdAt: 'desc' } });
    if (!opts.force && latest && ['queued', 'running', 'done'].includes(latest.status)) continue;
    const params: Record<string, unknown> = {};
    if (step === 'IMPORT') params['sourceUrl'] = song.sourceUrl;
    if (step === 'SEPARATE') params['skip'] = Boolean(opts.skipSeparate);
    if (step === 'TRANSCRIBE') {
      params['engine'] = opts.engine ?? 'muscriptor';
      params['model'] = opts.model ?? 'small';
      params['instrument'] = opts.instrument ?? 'auto';
    }
    if (step === 'ARRANGE') {
      params['tuning'] = opts.tuning ?? song.tuning;
      params['capo'] = opts.capo ?? song.capo;
    }
    const job = await prisma.job.create({
      data: {
        songId: song.id,
        step,
        status: 'queued',
        paramsJson: JSON.stringify(params),
        engine: step === 'TRANSCRIBE' ? String(params['engine']) : null,
      },
    });
    created.push(job.id);
  }
  if (created.length) {
    await prisma.song.update({ where: { id: song.id }, data: { status: 'processing' } });
  }
  return created;
}

export async function createSongFromUrl(prisma: PrismaClient, url: string, opts: ProcessOptions = {}) {
  const videoId = videoIdFromUrl(url);
  if (!videoId) return null;
  const existing = await prisma.song.findUnique({ where: { sourceKey: videoId } });
  if (existing) return { song: existing, created: false };
  const song = await prisma.song.create({
    data: {
      sourceType: 'youtube',
      sourceKey: videoId,
      sourceUrl: url,
      title: videoId,
      status: 'processing',
      tuning: opts.tuning ?? 'AUTO', // 'AUTO' = usar suggestedTuning (F2.5)
    },
  });
  await enqueueJobs(prisma, song, opts);
  return { song, created: true };
}

// ------------------------------------------------------------------------------------ execução

function buildArgv(job: { step: string; paramsJson: string | null }, song: { sourceUrl: string }, songDir: string): string[] {
  const p = (job.paramsJson ? JSON.parse(job.paramsJson) : {}) as Record<string, any>;
  switch (job.step as Stage) {
    case 'IMPORT':
      return ['import', String(p['sourceUrl'] ?? song.sourceUrl), '--out', songDir];
    case 'SEPARATE':
      return ['separate', songDir, ...(p['skip'] ? ['--skip'] : [])];
    case 'TRANSCRIBE':
      return ['transcribe', songDir, '--engine', String(p['engine'] ?? 'muscriptor'), '--model', String(p['model'] ?? 'small'), '--instrument', String(p['instrument'] ?? 'auto')];
    case 'CHORDS':
      return ['chords', songDir];
    case 'LYRICS':
      return ['lyrics', songDir];
    case 'ARRANGE': {
      const rawTuning = String(p['tuning'] ?? 'auto');
      const tuning = rawTuning.toUpperCase() === 'AUTO' ? 'auto' : rawTuning; // Song.tuning guarda 'AUTO' (schema default é EADGBE)
      return ['arrange', songDir, '--tuning', tuning, '--capo', String(p['capo'] ?? 0)];
    }
    default:
      return [String(job.step).toLowerCase(), songDir];
  }
}

async function applyArtifacts(deps: Deps, song: { id: string; sourceKey: string; capo: number; tuning: string }, step: string, songDir: string, result: Record<string, any>) {
  const { prisma, dataDir } = deps;
  if (step === 'IMPORT') {
    const meta = readJson(path.join(songDir, 'meta.json'));
    if (meta) {
      await prisma.song.update({
        where: { id: song.id },
        data: {
          title: String(meta['title'] ?? song.sourceKey),
          artist: meta['channel'] ? String(meta['channel']) : null,
          durationSec: meta['durationSec'] != null ? Number(meta['durationSec']) : null,
          thumbnailPath: meta['thumbnail'] ? String(meta['thumbnail']) : null,
        },
      });
    }
    if (fs.existsSync(path.join(songDir, 'video.mp4'))) await upsertAsset(prisma, song.id, song.sourceKey, dataDir, 'VIDEO', 'video.mp4');
    if (fs.existsSync(path.join(songDir, 'video_mute.mp4'))) await upsertAsset(prisma, song.id, song.sourceKey, dataDir, 'VIDEO_MUTE', 'video_mute.mp4');
    if (fs.existsSync(path.join(songDir, 'mix.wav'))) await upsertAsset(prisma, song.id, song.sourceKey, dataDir, 'MIX', 'mix.wav');
    return;
  }
  if (step === 'SEPARATE') {
    const stemsDir = path.join(songDir, 'stems');
    if (fs.existsSync(stemsDir)) {
      for (const f of fs.readdirSync(stemsDir).filter((x) => x.endsWith('.wav'))) {
        const kind = path.basename(f, '.wav').toUpperCase();
        await upsertAsset(prisma, song.id, song.sourceKey, dataDir, kind, path.join('stems', f));
      }
    }
    return;
  }
  if (step === 'LYRICS') {
    const ly = readJson(path.join(songDir, 'lyrics.json'));
    await prisma.lyricLine.deleteMany({ where: { songId: song.id } });
    const lines: any[] = Array.isArray(ly?.['lines']) ? (ly!['lines'] as any[]) : [];
    if (lines.length) {
      await prisma.lyricLine.createMany({
        data: lines.map((l, i) => ({
          songId: song.id,
          seq: i + 1,
          startTime: Number(l.startTime),
          endTime: Number(l.endTime ?? Number(l.startTime) + 2),
          text: String(l.text),
          source: String(l.source ?? 'lrclib'),
        })),
      });
    }
    return;
  }
  if (step === 'ARRANGE') {
    const events = readJson(path.join(songDir, 'events.json'));
    const tab = readJson(path.join(songDir, 'tab.json'));
    const chords = readJson(path.join(songDir, 'chords.json'));
    const beats = readJson(path.join(songDir, 'beats.json'));
    if (!tab || !events) return;
    const evNotes: any[] = Array.isArray(events['notes']) ? (events['notes'] as any[]) : [];
    const stepSec = Number(tab['stepSeconds'] ?? 0.125);
    const last = await prisma.transcription.findFirst({ where: { songId: song.id }, orderBy: { version: 'desc' } });
    const version = (last?.version ?? 0) + 1;

    const tr = await prisma.transcription.create({
      data: {
        songId: song.id,
        version,
        instrument: 'GUITAR',
        engine: String(events['engine'] ?? 'muscriptor'),
        engineVersion: events['engineVersion'] ? String(events['engineVersion']) : null,
        model: events['model'] ? String(events['model']) : null,
        tuning: String(tab['tuning'] ?? song.tuning),
        capo: Number(tab['capo'] ?? song.capo ?? 0),
        timeSignature: String(tab['timeSignature'] ?? '4/4'),
        bpm: tab['bpm'] != null ? Number(tab['bpm']) : events['bpm'] != null ? Number(events['bpm']) : null,
        bpmMapJson: JSON.stringify(events['bpmMap'] ?? []),
        beatsJson: JSON.stringify(beats?.['beats'] ?? []),
        keyRoot: chords?.['key']?.root ? String(chords['key'].root) : null,
        keyMode: chords?.['key']?.mode ? String(chords['key'].mode) : null,
        keyCorrelation: chords?.['key']?.correlation != null ? Number(chords['key'].correlation) : null,
        overallConfidence: null,
        paramsJson: JSON.stringify(events['params'] ?? {}),
        parentId: last?.id ?? null,
      },
    });

    const noteRows = ((tab['notes'] ?? []) as any[]).map((n) => {
      const start = Number(n.startTime);
      const ev = evNotes.find((e) => Number(e.midiNote) === Number(n.midiNote) && Math.abs(Number(e.startTime) - start) <= Math.max(0.08, stepSec));
      return {
        transcriptionId: tr.id,
        startTime: start,
        endTime: ev ? Number(ev.endTime) : start + stepSec,
        midiNote: Number(n.midiNote),
        velocity: ev?.velocity != null ? Number(ev.velocity) : null,
        confidence: n.confidence != null ? Number(n.confidence) : ev?.confidence != null ? Number(ev.confidence) : null,
        string: n.string != null ? Number(n.string) : null,
        fret: n.fret != null ? Number(n.fret) : null,
        technique: n.technique ? String(n.technique) : null,
        source: 'auto',
      };
    });
    if (noteRows.length) await prisma.noteEvent.createMany({ data: noteRows });

    const chordRows = ((chords?.['bars'] ?? []) as any[]).map((b) => ({
      transcriptionId: tr.id,
      measure: Number(b.measure),
      startTime: Number(b.startTime),
      endTime: Number(b.endTime),
      beat: Number(b.beat ?? 4),
      chordName: String(b.chordName),
      confidence: b.confidence != null ? Number(b.confidence) : null,
      source: 'auto',
    }));
    if (chordRows.length) await prisma.chordEvent.createMany({ data: chordRows });

    await prisma.song.update({
      where: { id: song.id },
      data: { status: 'ready', currentTranscriptionId: tr.id, tuning: String(tab['tuning'] ?? song.tuning) },
    });
    return;
  }
  // TRANSCRIBE/CHORDS não persistem linhas — ficam em data/<key>/*.json até o ARRANGE montar a Transcription
  void result;
}

export async function runJob(deps: Deps, jobId: string): Promise<void> {
  const { prisma, runner, dataDir } = deps;
  const job = await prisma.job.findUnique({ where: { id: jobId }, include: { song: true } });
  if (!job || job.status !== 'queued') return;
  const song = job.song;
  const songDir = songDirFor(dataDir, song.sourceKey);

  await prisma.job.update({ where: { id: job.id }, data: { status: 'running', progress: 0, startedAt: new Date(), message: 'iniciando' } });
  await prisma.song.update({ where: { id: song.id }, data: { status: 'processing' } });
  jobEvents.emit('progress', { songId: song.id, jobId: job.id, step: job.step, status: 'running', progress: 0, message: 'iniciando' });

  const argv = buildArgv(job, song, songDir);
  let lastPct = -1;
  let lastAt = 0;
  const onProgress = (pct: number, msg: string) => {
    const now = Date.now();
    jobEvents.emit('progress', { songId: song.id, jobId: job.id, step: job.step, status: 'running', progress: pct, message: msg });
    if (pct !== lastPct || now - lastAt > 1000) {
      lastPct = pct;
      lastAt = now;
      prisma.job.update({ where: { id: job.id }, data: { progress: pct, message: msg.slice(0, 500) } }).catch(() => {});
    }
  };

  let res: EngineRunResult;
  try {
    res = await runner.run(argv, onProgress);
  } catch (e) {
    res = { ok: false, exitCode: null, error: { code: 'RUNNER_ERROR', message: e instanceof Error ? e.message : String(e) } };
  }

  if (!res.ok) {
    await prisma.job.update({
      where: { id: job.id },
      data: { status: 'failed', errorCode: res.error.code, message: `${res.error.code}: ${res.error.message}`.slice(0, 1000), finishedAt: new Date() },
    });
    await prisma.song.update({ where: { id: song.id }, data: { status: 'failed' } });
    jobEvents.emit('progress', { songId: song.id, jobId: job.id, step: job.step, status: 'failed', progress: 100, code: res.error.code, message: res.error.message });
    return;
  }

  try {
    await applyArtifacts(deps, song, job.step, songDir, res.result);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await prisma.job.update({ where: { id: job.id }, data: { status: 'failed', errorCode: 'PERSIST_FAILED', message: message.slice(0, 1000), finishedAt: new Date() } });
    await prisma.song.update({ where: { id: song.id }, data: { status: 'failed' } });
    jobEvents.emit('progress', { songId: song.id, jobId: job.id, step: job.step, status: 'failed', progress: 100, code: 'PERSIST_FAILED', message });
    return;
  }

  await prisma.job.update({
    where: { id: job.id },
    data: {
      status: 'done',
      progress: 100,
      message: 'ok',
      finishedAt: new Date(),
      engineVersion: res.result['engineVersion'] ? String(res.result['engineVersion']) : job.engineVersion,
    },
  });
  const finalSong = await prisma.song.findUnique({ where: { id: song.id } });
  jobEvents.emit('progress', {
    songId: song.id,
    jobId: job.id,
    step: job.step,
    status: 'done',
    progress: 100,
    message: 'ok',
    songStatus: finalSong?.status,
  });
}

/** Executa o próximo job da fila respeitando a ordem das etapas. Retorna true se rodou algum. */
export async function processNextJob(deps: Deps): Promise<boolean> {
  const { prisma } = deps;
  const queued = await prisma.job.findMany({ where: { status: 'queued' }, orderBy: { createdAt: 'asc' }, include: { song: true } });
  for (const job of queued) {
    const idx = STAGES.indexOf(job.step as Stage);
    if (idx > 0) {
      const prevStep = STAGES[idx - 1]!;
      const prev = await prisma.job.findFirst({ where: { songId: job.songId, step: prevStep }, orderBy: { createdAt: 'desc' } });
      if (prev?.status === 'failed') {
        await prisma.job.update({
          where: { id: job.id },
          data: { status: 'failed', errorCode: 'BLOCKED_BY_PREVIOUS', message: `etapa anterior (${prevStep}) falhou`, finishedAt: new Date() },
        });
        jobEvents.emit('progress', { songId: job.songId, jobId: job.id, step: job.step, status: 'failed', progress: 0, code: 'BLOCKED_BY_PREVIOUS', message: `etapa anterior (${prevStep}) falhou` });
        continue;
      }
      if (prev?.status !== 'done') continue; // espera a etapa anterior terminar
    }
    await runJob(deps, job.id);
    return true;
  }
  return false;
}

/** No boot: jobs que ficaram 'running' (processo morto) voltam para 'queued'. */
export async function requeueOrphanJobs(prisma: PrismaClient): Promise<number> {
  const r = await prisma.job.updateMany({ where: { status: 'running' }, data: { status: 'queued', progress: 0, message: 'retomando após restart' } });
  return r.count;
}
