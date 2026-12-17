// Testes das rotas F4.1/F4.2/F4.3 (edição de tab/letra/acordes, versões, exportações).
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
let songId: string;

const runner: EngineRunner = {
  async run(argv, onProgress) {
    const step = argv[0]!;
    const dir = step === 'import' ? argv[argv.indexOf('--out') + 1]! : argv[1]!;
    onProgress(50, `fake ${step}`);
    fs.mkdirSync(dir, { recursive: true });
    const copy = (f: string, n: string) => fs.copyFileSync(path.join(FIX, f), path.join(dir, n));
    if (step === 'import') {
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id: path.basename(dir), sourceUrl: argv[1], title: 'One (fixture)', channel: 'Metallica', durationSec: 30.5, thumbnail: 'video.jpg', files: { video: 'video.mp4', mix: 'mix.wav', thumbnail: 'video.jpg' } }));
      fs.writeFileSync(path.join(dir, 'video.mp4'), Buffer.alloc(2048, 1));
      fs.writeFileSync(path.join(dir, 'mix.wav'), Buffer.alloc(1024, 2));
      fs.writeFileSync(path.join(dir, 'video.jpg'), Buffer.alloc(64, 3));
    } else if (step === 'separate') {
      fs.mkdirSync(path.join(dir, 'stems'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'stems', 'guitar.wav'), Buffer.alloc(1024, 4));
      fs.writeFileSync(path.join(dir, 'stems', 'vocals.wav'), Buffer.alloc(512, 5));
    } else if (step === 'transcribe') {
      copy('events_one_8bars.json', 'events.json');
      copy('beats_one_8bars.json', 'beats.json');
    } else if (step === 'chords') {
      copy('chords_one_8bars.json', 'chords.json');
    } else if (step === 'lyrics') {
      copy('lyrics_one_3lines.json', 'lyrics.json');
    } else if (step === 'arrange') {
      copy('tab_one_8bars.json', 'tab.json');
      fs.writeFileSync(path.join(dir, 'tab.alphatex'), '\\title "One"\n\\tempo 102\n\\track "Guitar"\n\\tuning (E4 B3 G3 D3 A2 E2)\n\\ts (4 4)\n\n:16 0.6 2.5 |\n');
    }
    onProgress(100, `${step} ok`);
    return { ok: true, result: { stage: step, engineVersion: '0.4.0' } };
  },
};

async function drain(): Promise<number> {
  let n = 0;
  while (await processNextJob(deps)) n++;
  return n;
}

before(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rocklab-edits-'));
  const dbUrl = `file:${path.join(tmpRoot, 'test.db')}`;
  execFileSync(path.join(API_DIR, 'node_modules', '.bin', 'prisma'), ['db', 'push'], {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: 'pipe',
  });
  prisma = createPrismaClient(dbUrl);
  const dataDir = path.join(tmpRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  deps = { prisma, runner, dataDir };
  app = createApp(deps);
  await app.ready();
  const r = await app.inject({ method: 'POST', url: '/api/songs', payload: { url: 'https://youtu.be/bbbbbbbbbbb' } });
  songId = r.json().song.id;
  await drain();
});

after(async () => {
  await app.close();
  await prisma.$disconnect();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('F4.1: editar tab cria nova versão, mantém a anterior e regrava derivados', async () => {
  const d0 = (await app.inject({ method: 'GET', url: `/api/songs/${songId}` })).json();
  assert.equal(d0.transcription.version, 1);
  const notes = d0.transcription.notes.map((n: any) => ({ ...n }));
  // muda a primeira nota: outra casa/altura e técnica
  notes[0].fret = Math.min(22, (notes[0].fret ?? 0) + 5);
  notes[0].midiNote = Math.min(127, notes[0].midiNote + 5);
  notes[0].string = notes[0].string ?? 6;
  notes[0].technique = 'slide';
  const put = await app.inject({ method: 'PUT', url: `/api/songs/${songId}/tab`, payload: { baseVersion: 1, notes } });
  assert.equal(put.statusCode, 200, put.body);
  const body = put.json();
  assert.equal(body.version, 2);
  assert.equal(body.previousVersion, 1);
  assert.equal(body.detail.transcription.version, 2);
  assert.equal(body.detail.transcription.parentId, d0.transcription.id);
  assert.ok(body.detail.transcription.notes.every((n: any) => n.source === 'manual'));
  // tab derivado contém a nota nova
  const tab = (await app.inject({ method: 'GET', url: `/api/songs/${songId}/tab` })).json();
  assert.ok(tab.tab.notes.some((n: any) => n.fret === notes[0].fret && n.technique === 'slide'));
  assert.match(tab.alphatex, /\{sl\}/);
  // derivados no disco (inclui score.musicxml)
  const dir = path.join(deps.dataDir, d0.sourceKey);
  assert.ok(fs.existsSync(path.join(dir, 'tab.alphatex')));
  assert.ok(fs.existsSync(path.join(dir, 'score.musicxml')));
  assert.match(fs.readFileSync(path.join(dir, 'score.musicxml'), 'utf8'), /<score-partwise/);

  // conflito de versão
  const conflict = await app.inject({ method: 'PUT', url: `/api/songs/${songId}/tab`, payload: { baseVersion: 1, notes } });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().error.code, 'VERSION_CONFLICT');

  // histórico: v1 e v2 acessíveis; ativar v1 reverte corrente e derivados
  const list = (await app.inject({ method: 'GET', url: `/api/songs/${songId}/transcriptions` })).json();
  assert.equal(list.currentVersion, 2);
  assert.deepEqual(list.transcriptions.map((t: any) => t.version), [2, 1]);
  assert.equal(list.transcriptions[1].edited, false);
  assert.equal(list.transcriptions[0].edited, true);
  const act = await app.inject({ method: 'POST', url: `/api/songs/${songId}/transcriptions/1/activate` });
  assert.equal(act.statusCode, 200);
  assert.equal(act.json().detail.transcription.version, 1);
  const tabOld = (await app.inject({ method: 'GET', url: `/api/songs/${songId}/tab` })).json();
  assert.ok(!tabOld.alphatex.includes('{sl}'));
  const back = await app.inject({ method: 'POST', url: `/api/songs/${songId}/transcriptions/2/activate` });
  assert.equal(back.json().detail.transcription.version, 2);
});

test('F4.2: acordes (criar/editar/apagar) e letra com revisões + restauração', async () => {
  const d0 = (await app.inject({ method: 'GET', url: `/api/songs/${songId}` })).json();
  const c0 = d0.transcription.chords[0];
  assert.ok(c0.id, 'acorde com id');
  const patched = await app.inject({ method: 'PATCH', url: `/api/chords/${c0.id}`, payload: { chordName: 'Am' } });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().chord.chordName, 'Am');
  assert.equal(patched.json().chord.source, 'manual');
  const created = await app.inject({ method: 'POST', url: `/api/songs/${songId}/chords`, payload: { startTime: 5.5, chordName: 'F#m7' } });
  assert.equal(created.statusCode, 201);
  const newChord = created.json().chord;
  assert.ok(newChord.measure >= 1);
  assert.ok(newChord.endTime > 5.5);
  const bad = await app.inject({ method: 'POST', url: `/api/songs/${songId}/chords`, payload: { startTime: 1, chordName: 'xx' } });
  assert.equal(bad.statusCode, 400);
  const del = await app.inject({ method: 'DELETE', url: `/api/chords/${newChord.id}` });
  assert.equal(del.statusCode, 200);
  const d1 = (await app.inject({ method: 'GET', url: `/api/songs/${songId}` })).json();
  assert.equal(d1.transcription.chords.find((c: any) => c.id === c0.id).chordName, 'Am');

  // letra: editar → revisão 1; editar de novo → revisão 2; restaurar 1 → revisão 3
  const lines = d1.lyrics.map((l: any) => ({ seq: l.seq, startTime: l.startTime, endTime: l.endTime, text: l.text }));
  const edited = lines.map((l: any) => ({ ...l }));
  edited[0].text = 'Linha editada 1';
  edited[0].startTime += 1.5;
  edited[0].endTime += 1.5;
  const save1 = await app.inject({ method: 'PUT', url: `/api/songs/${songId}/lyrics`, payload: { note: 'teste 1', lines: edited } });
  assert.equal(save1.statusCode, 200, save1.body);
  assert.equal(save1.json().revision, 1);
  assert.equal(save1.json().lyrics[0].text, 'Linha editada 1');
  assert.equal(save1.json().lyrics[0].source, 'manual');
  const edited2 = edited.map((l: any) => ({ ...l }));
  edited2[1].text = 'Linha editada 2';
  const save2 = await app.inject({ method: 'PUT', url: `/api/songs/${songId}/lyrics`, payload: { lines: edited2 } });
  assert.equal(save2.json().revision, 2);
  const revs = (await app.inject({ method: 'GET', url: `/api/songs/${songId}/lyrics/revisions` })).json();
  assert.deepEqual(revs.revisions.map((r: any) => r.version), [2, 1, 0]); // 0 = snapshot original
  assert.equal(revs.revisions[2].note, 'original (antes da edição)');
  // restaurar a original (v0) também funciona
  const restore0 = await app.inject({ method: 'POST', url: `/api/songs/${songId}/lyrics/revisions/0/restore` });
  assert.equal(restore0.statusCode, 200);
  assert.equal(restore0.json().revision, 3);
  assert.notEqual(restore0.json().lyrics[0].text, 'Linha editada 1');
  // volta para a v1 (editada) para os testes de exportação
  const back1 = await app.inject({ method: 'POST', url: `/api/songs/${songId}/lyrics/revisions/1/restore` });
  assert.equal(back1.statusCode, 200);
  assert.equal(back1.json().lyrics[0].text, 'Linha editada 1');
  assert.equal(back1.json().revision, 4);
  const detail = (await app.inject({ method: 'GET', url: `/api/songs/${songId}` })).json();
  assert.equal(detail.lyrics[0].text, 'Linha editada 1');
});

test('F4.3: exportações (alphatex, musicxml, mid, json, txt, lrc) e lista', async () => {
  const list = (await app.inject({ method: 'GET', url: `/api/songs/${songId}/export` })).json();
  assert.equal(list.exports.length, 7);
  const alpha = await app.inject({ method: 'GET', url: `/api/songs/${songId}/export/alphatex` });
  assert.equal(alpha.statusCode, 200);
  assert.match(alpha.headers['content-disposition'] as string, /attachment; filename=".+-v2\.alphatex"/);
  assert.match(alpha.body, /\\title "One \(fixture\)"/);
  assert.match(alpha.body, /\{sl\}/);
  const xml = await app.inject({ method: 'GET', url: `/api/songs/${songId}/export/musicxml` });
  assert.equal(xml.statusCode, 200);
  assert.match(xml.body, /<score-partwise version="3.1">/);
  assert.match(xml.body, /<clef><sign>TAB<\/sign><line>5<\/line><\/clef>/);
  assert.match(xml.body, /<staff-lines>6<\/staff-lines>/);
  assert.match(xml.body, /<technical>/);
  assert.match(xml.body, /<fret>/);
  const mid = await app.inject({ method: 'GET', url: `/api/songs/${songId}/export/mid` });
  assert.equal(mid.statusCode, 200);
  assert.equal(mid.rawPayload.subarray(0, 4).toString('ascii'), 'MThd');
  assert.equal(mid.rawPayload.subarray(8, 10).toString('ascii'), '\u0000\u0001'); // format 1
  const json = await app.inject({ method: 'GET', url: `/api/songs/${songId}/export/json` });
  const j = json.json();
  assert.equal(j.format, 'rocklab-study/1');
  assert.ok(j.transcription.notes.length > 0);
  assert.ok(j.transcription.chords.some((c: any) => c.chordName === 'Am'));
  assert.ok(Array.isArray(j.lyrics) && j.lyrics.length > 0);
  assert.ok(j.tab.bars >= 1);
  assert.match(j.alphatex, /\\title/);
  const txt = await app.inject({ method: 'GET', url: `/api/songs/${songId}/export/txt` });
  assert.equal(txt.statusCode, 200);
  assert.match(txt.body, /== Cifra por compasso ==/);
  assert.match(txt.body, /Am/);
  assert.match(txt.body, /Linha editada 1/);
  const lrc = await app.inject({ method: 'GET', url: `/api/songs/${songId}/export/lrc` });
  assert.equal(lrc.statusCode, 200);
  assert.match(lrc.body, /\[ti:One \(fixture\)\]/);
  assert.match(lrc.body, /\[\d{2}:\d{2}\.\d{2}\]/);
  const nope = await app.inject({ method: 'GET', url: `/api/songs/${songId}/export/xyz` });
  assert.equal(nope.statusCode, 404);
  const pdf = await app.inject({ method: 'GET', url: `/api/songs/${songId}/export/pdf` });
  assert.equal(pdf.statusCode, 400);
});
