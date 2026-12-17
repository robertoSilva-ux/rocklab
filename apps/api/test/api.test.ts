// Testes da API local (F2.2/F2.3) — banco SQLite temporário + runner fake (sem GPU/rede).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/db.js';
import { createApp } from '../src/app.js';
import { processNextJob, type Deps } from '../src/songs.js';
import type { EngineRunner } from '../src/engine.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const API_DIR = path.resolve(HERE, '..');
const FIX = path.resolve(API_DIR, '../../engine/tests/fixtures');

let tmpRoot: string;
let prisma: PrismaClient;
let deps: Deps;
let app: ReturnType<typeof createApp>;
let runnerMode: 'ok' | 'fail-import' = 'ok';
let lastArrangeTuning: string | null = null;

function makeRunner(): EngineRunner {
  return {
    async run(argv, onProgress) {
      const step = argv[0]!;
      const songDir = step === 'import' ? argv[argv.indexOf('--out') + 1]! : argv[1]!;
      onProgress(10, `fake ${step}`);
      if (runnerMode === 'fail-import' && step === 'import') {
        return { ok: false, exitCode: 1, error: { code: 'INVALID_URL', message: 'simulado' } };
      }
      fs.mkdirSync(songDir, { recursive: true });
      const copy = (fixture: string, name: string) => fs.copyFileSync(path.join(FIX, fixture), path.join(songDir, name));
      if (step === 'import') {
        fs.writeFileSync(path.join(songDir, 'meta.json'), JSON.stringify({ id: path.basename(songDir), sourceUrl: argv[1], title: 'One (fixture)', channel: 'Metallica', durationSec: 30.5, thumbnail: 'video.jpg', files: { video: 'video.mp4', mix: 'mix.wav', thumbnail: 'video.jpg' } }));
        fs.writeFileSync(path.join(songDir, 'video.mp4'), Buffer.alloc(2048, 1));
        fs.writeFileSync(path.join(songDir, 'mix.wav'), Buffer.alloc(1024, 2));
        fs.writeFileSync(path.join(songDir, 'video.jpg'), Buffer.alloc(64, 3));
      } else if (step === 'separate') {
        fs.mkdirSync(path.join(songDir, 'stems'), { recursive: true });
        fs.writeFileSync(path.join(songDir, 'stems', 'guitar.wav'), Buffer.alloc(1024, 4));
        fs.writeFileSync(path.join(songDir, 'stems', 'vocals.wav'), Buffer.alloc(512, 5));
      } else if (step === 'transcribe') {
        copy('events_one_8bars.json', 'events.json');
        copy('beats_one_8bars.json', 'beats.json');
      } else if (step === 'chords') {
        copy('chords_one_8bars.json', 'chords.json');
      } else if (step === 'lyrics') {
        copy('lyrics_one_3lines.json', 'lyrics.json');
      } else if (step === 'arrange') {
        lastArrangeTuning = argv[argv.indexOf('--tuning') + 1] ?? null;
        copy('tab_one_8bars.json', 'tab.json');
        fs.writeFileSync(path.join(songDir, 'tab.alphatex'), '\\title "One"\n\\tempo 102\n\\track "Guitar"\n\\tuning (E4 B3 G3 D3 A2 E2)\n\\ts (4 4)\n\n:16 0.6 2.5 |\n');
      }
      onProgress(100, `${step} ok`);
      return { ok: true, result: { stage: step, engineVersion: '0.4.0' } };
    },
  };
}

async function drain(): Promise<number> {
  let n = 0;
  while (await processNextJob(deps)) n++;
  return n;
}

before(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rocklab-test-'));
  const dbUrl = `file:${path.join(tmpRoot, 'test.db')}`;
  execFileSync(path.join(API_DIR, 'node_modules', '.bin', 'prisma'), ['db', 'push'], {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: 'pipe',
  });
  prisma = createPrismaClient(dbUrl);
  const dataDir = path.join(tmpRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  deps = { prisma, runner: makeRunner(), dataDir };
  app = createApp(deps);
  await app.ready();
});

after(async () => {
  await app.close();
  await prisma.$disconnect();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('POST /api/songs valida URL e body', async () => {
  const bad = await app.inject({ method: 'POST', url: '/api/songs', payload: { url: 'https://example.com/x' } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error.code, 'INVALID_URL');
  const noBody = await app.inject({ method: 'POST', url: '/api/songs', payload: {} });
  assert.equal(noBody.statusCode, 400);
  assert.equal(noBody.json().error.code, 'INVALID_BODY');
});

test('fluxo completo: POST → 6 jobs → drain → ready com notas/acordes/letra; idempotente', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/songs', payload: { url: 'https://youtu.be/aaaaaaaaaaa' } });
  assert.equal(r.statusCode, 201);
  const created = r.json();
  assert.equal(created.created, true);
  const id = created.song.id;
  assert.equal(created.song.jobs.length, 6);
  assert.ok(created.song.jobs.every((j: any) => j.status === 'queued'));

  const ran = await drain();
  assert.equal(ran, 6);

  const g = await app.inject({ method: 'GET', url: `/api/songs/${id}` });
  assert.equal(g.statusCode, 200);
  const song = g.json();
  assert.equal(song.status, 'ready');
  assert.equal(song.title, 'One (fixture)');
  assert.equal(song.artist, 'Metallica');
  assert.equal(song.tuning, 'EADGBE');
  assert.equal(lastArrangeTuning, 'auto'); // Song.tuning 'AUTO' é normalizado para o CLI aceitar
  assert.equal(song.needsReprocess, false);
  assert.deepEqual(song.missingAssets, []);
  assert.deepEqual(song.assets.map((a: any) => a.kind).sort(), ['GUITAR', 'MIX', 'VIDEO', 'VOCALS']);
  assert.equal(song.transcription.version, 1);
  assert.equal(song.transcription.notes.length, 61);
  assert.equal(song.transcription.chords.length, 8);
  assert.equal(song.transcription.chords[0].chordName, 'G');
  assert.equal(song.transcription.key.root, 'E');
  assert.equal(song.transcription.key.mode, 'minor');
  assert.equal(song.lyrics.length, 3);
  assert.ok(song.lyrics[0].text.startsWith('I can'));
  assert.ok(song.transcription.notes.every((n: any) => typeof n.string === 'number' && typeof n.fret === 'number'));

  // mesma URL de novo: 200, created=false, nenhum job novo
  const again = await app.inject({ method: 'POST', url: '/api/songs', payload: { url: 'https://youtu.be/aaaaaaaaaaa' } });
  assert.equal(again.statusCode, 200);
  assert.equal(again.json().created, false);
  assert.equal(await prisma.job.count({ where: { songId: id } }), 6);
  assert.equal(await drain(), 0);
});

test('reprocessar com force cria versão nova de transcrição', async () => {
  const list = (await app.inject({ method: 'GET', url: '/api/songs' })).json().songs;
  const song = list.find((s: any) => s.sourceKey === 'aaaaaaaaaaa');
  assert.ok(song);
  const p = await app.inject({ method: 'POST', url: `/api/songs/${song.id}/process`, payload: { force: true } });
  assert.equal(p.statusCode, 200);
  assert.equal(p.json().queued, 6);
  await drain();
  const g = (await app.inject({ method: 'GET', url: `/api/songs/${song.id}` })).json();
  assert.equal(g.transcription.version, 2);
  assert.equal(await prisma.transcription.count({ where: { songId: song.id } }), 2);
});

test('range requests: 206, 416, 200 e needsReprocess quando falta arquivo', async () => {
  const list = (await app.inject({ method: 'GET', url: '/api/songs' })).json().songs;
  const song = list.find((s: any) => s.sourceKey === 'aaaaaaaaaaa');

  const part = await app.inject({ method: 'GET', url: `/api/songs/${song.id}/stream/video`, headers: { range: 'bytes=0-99' } });
  assert.equal(part.statusCode, 206);
  assert.equal(part.headers['content-range'], 'bytes 0-99/2048');
  assert.equal(part.headers['accept-ranges'], 'bytes');
  assert.equal(part.headers['content-length'], '100');
  assert.equal(part.rawPayload.length, 100);

  const full = await app.inject({ method: 'GET', url: `/api/songs/${song.id}/stream/video` });
  assert.equal(full.statusCode, 200);
  assert.equal(full.headers['accept-ranges'], 'bytes');
  assert.equal(full.rawPayload.length, 2048);

  const bad = await app.inject({ method: 'GET', url: `/api/songs/${song.id}/stream/video`, headers: { range: 'bytes=999999-' } });
  assert.equal(bad.statusCode, 416);
  assert.equal(bad.headers['content-range'], 'bytes */2048');

  const noAsset = await app.inject({ method: 'GET', url: `/api/songs/${song.id}/stream/drums` });
  assert.equal(noAsset.statusCode, 404);

  // apaga guitar.wav → needsReprocess true (e o GET não cria job)
  const guitar = path.join(deps.dataDir, song.sourceKey, 'stems', 'guitar.wav');
  fs.rmSync(guitar);
  const jobsBefore = await prisma.job.count();
  const g = (await app.inject({ method: 'GET', url: `/api/songs/${song.id}` })).json();
  assert.equal(g.needsReprocess, true);
  assert.deepEqual(g.missingAssets, ['GUITAR']);
  assert.equal(await prisma.job.count(), jobsBefore); // GET nunca enfileira
});

test('SSE de música já pronta devolve snapshot + done e fecha', async () => {
  const list = (await app.inject({ method: 'GET', url: '/api/songs' })).json().songs;
  const song = list.find((s: any) => s.sourceKey === 'aaaaaaaaaaa');
  const addr = await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `${addr}/api/songs/${song.id}/events`;
  const ctrl = new AbortController();
  const resp = await fetch(url, { signal: ctrl.signal });
  assert.equal(resp.status, 200);
  assert.match(resp.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = resp.body!.getReader();
  let text = '';
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
    if (text.includes('event: done')) break;
  }
  ctrl.abort();
  assert.match(text, /event: snapshot/);
  assert.match(text, /event: done/);
});

test('falha na etapa: IMPORT failed com o código e as seguintes BLOCKED_BY_PREVIOUS; DELETE limpa', async () => {
  runnerMode = 'fail-import';
  const r = await app.inject({ method: 'POST', url: '/api/songs', payload: { url: 'https://youtu.be/bbbbbbbbbbb' } });
  const id = r.json().song.id;
  await drain();
  runnerMode = 'ok';
  const song = (await app.inject({ method: 'GET', url: `/api/songs/${id}` })).json();
  assert.equal(song.status, 'failed');
  const byStep = Object.fromEntries(song.jobs.map((j: any) => [j.step, j]));
  assert.equal(byStep.IMPORT.status, 'failed');
  assert.equal(byStep.IMPORT.errorCode, 'INVALID_URL');
  assert.equal(byStep.SEPARATE.errorCode, 'BLOCKED_BY_PREVIOUS');
  assert.equal(byStep.ARRANGE.errorCode, 'BLOCKED_BY_PREVIOUS');

  const dir = path.join(deps.dataDir, 'bbbbbbbbbbb');
  fs.mkdirSync(dir, { recursive: true });
  const del = await app.inject({ method: 'DELETE', url: `/api/songs/${id}` });
  assert.equal(del.statusCode, 200);
  assert.equal(fs.existsSync(dir), false);
  assert.equal((await app.inject({ method: 'GET', url: `/api/songs/${id}` })).statusCode, 404);
});

test('regra do zero reprocessamento: 3 GETs não criam job; recriar o arquivo limpa o missing', async () => {
  const list = (await app.inject({ method: 'GET', url: '/api/songs' })).json().songs;
  const song = list.find((s: any) => s.sourceKey === 'aaaaaaaaaaa');
  const guitar = path.join(deps.dataDir, song.sourceKey, 'stems', 'guitar.wav');
  fs.writeFileSync(guitar, Buffer.alloc(1024, 4));
  assert.equal((await app.inject({ method: 'GET', url: `/api/songs/${song.id}` })).json().needsReprocess, false);

  const before = await prisma.job.count();
  for (let i = 0; i < 3; i++) {
    const g = await app.inject({ method: 'GET', url: `/api/songs/${song.id}` });
    assert.equal(g.statusCode, 200);
  }
  await app.inject({ method: 'GET', url: '/api/songs' });
  assert.equal(await prisma.job.count(), before);

  fs.rmSync(guitar);
  assert.equal((await app.inject({ method: 'GET', url: `/api/songs/${song.id}` })).json().needsReprocess, true);
  fs.writeFileSync(guitar, Buffer.alloc(1024, 4));
  assert.equal((await app.inject({ method: 'GET', url: `/api/songs/${song.id}` })).json().needsReprocess, false);
});

test('job running órfão volta para queued no boot (requeueOrphanJobs)', async () => {
  const { requeueOrphanJobs } = await import('../src/songs.js');
  const song = await prisma.song.findFirst({ where: { sourceKey: 'aaaaaaaaaaa' } });
  const orphan = await prisma.job.create({ data: { songId: song!.id, step: 'CHORDS', status: 'running', progress: 33, message: 'morreu no meio' } });
  const n = await requeueOrphanJobs(prisma);
  assert.ok(n >= 1);
  const after = await prisma.job.findUnique({ where: { id: orphan.id } });
  assert.equal(after?.status, 'queued');
  await prisma.job.update({ where: { id: orphan.id }, data: { status: 'failed', message: 'limpeza do teste' } });
});

test('GET /api/songs/:id/tab devolve alphaTex + tab.json (F3.2) sem enfileirar', async () => {
  const list = (await app.inject({ method: 'GET', url: '/api/songs' })).json().songs;
  const song = list.find((s: any) => s.sourceKey === 'aaaaaaaaaaa');
  const jobsBefore = await prisma.job.count();
  const r = await app.inject({ method: 'GET', url: `/api/songs/${song.id}/tab` });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.match(body.alphatex, /\\tempo 102/);
  assert.ok(Array.isArray(body.tab.notes) && body.tab.notes.length > 0);
  assert.equal(await prisma.job.count(), jobsBefore, 'GET /tab não pode criar Job');
  assert.equal((await app.inject({ method: 'GET', url: '/api/songs/nao-existe/tab' })).statusCode, 404);
  // tablatura ausente → 404 TAB_NOT_READY
  const dataDir = deps.dataDir;
  const alpha = path.join(dataDir, song.sourceKey, 'tab.alphatex');
  const saved = fs.readFileSync(alpha);
  fs.rmSync(alpha);
  const nf = await app.inject({ method: 'GET', url: `/api/songs/${song.id}/tab` });
  assert.equal(nf.statusCode, 404);
  assert.equal(nf.json().error.code, 'TAB_NOT_READY');
  fs.writeFileSync(alpha, saved);
});

test('PATCH /api/songs/:id persiste offsetMs (F3.1) e valida', async () => {
  const list = (await app.inject({ method: 'GET', url: '/api/songs' })).json().songs;
  const song = list.find((s: any) => s.sourceKey === 'aaaaaaaaaaa');
  assert.equal(song.offsetMs, undefined); // lista não traz offsetMs
  const r = await app.inject({ method: 'PATCH', url: `/api/songs/${song.id}`, payload: { offsetMs: 120 } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().offsetMs, 120);
  const g = (await app.inject({ method: 'GET', url: `/api/songs/${song.id}` })).json();
  assert.equal(g.offsetMs, 120);
  const bad = await app.inject({ method: 'PATCH', url: `/api/songs/${song.id}`, payload: { offsetMs: 999999 } });
  assert.equal(bad.statusCode, 400);
  const empty = await app.inject({ method: 'PATCH', url: `/api/songs/${song.id}`, payload: {} });
  assert.equal(empty.statusCode, 400);
  const missing = await app.inject({ method: 'PATCH', url: '/api/songs/nao-existe', payload: { offsetMs: 10 } });
  assert.equal(missing.statusCode, 404);
  await app.inject({ method: 'PATCH', url: `/api/songs/${song.id}`, payload: { offsetMs: 0 } });
});
