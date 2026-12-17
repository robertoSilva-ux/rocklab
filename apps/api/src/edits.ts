// F4.1/F4.2/F4.3 — rotas de edição humana (tablatura, acordes, letra), versões e exportações.
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { buildTab, computeGrid, SUB, type EditableNote } from './tabBuilder.js';
import {
  buildChordsText,
  buildExportJson,
  buildLrc,
  buildMidi,
  buildMusicXml,
  buildTabFor,
  type ChordLite,
  type LyricLite,
  type NoteLite,
  type SongLite,
  type TrLite,
} from './exports.js';
import { songDirFor } from './songs.js';

type Deps = { prisma: PrismaClient; dataDir: string; getDetail: (id: string) => Promise<any> };

function parseJsonField<T>(s: string | null, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

const chordNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(16)
  .regex(/^[A-G][A-Za-z0-9#b/()+\-]*$/, 'nome de acorde inválido');

const TabNoteBody = z.object({
  startTime: z.number().finite().min(0),
  endTime: z.number().finite().min(0),
  midiNote: z.number().int().min(0).max(127),
  velocity: z.number().int().min(1).max(127).nullable().optional(),
  confidence: z.number().nullable().optional(),
  string: z.number().int().min(1).max(6).nullable().optional(),
  fret: z.number().int().min(0).max(22).nullable().optional(),
  technique: z.string().max(16).nullable().optional(),
});
const TabEditBody = z.object({ baseVersion: z.number().int().optional(), notes: z.array(TabNoteBody).max(20000) });

const ChordCreateBody = z.object({
  startTime: z.number().finite().min(0),
  endTime: z.number().finite().min(0).optional(),
  chordName: chordNameSchema,
  measure: z.number().int().min(1).optional(),
});
const ChordPatchBody = z
  .object({
    chordName: chordNameSchema.optional(),
    startTime: z.number().finite().min(0).optional(),
    endTime: z.number().finite().min(0).optional(),
    measure: z.number().int().min(1).optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'nada para atualizar' });

const LyricLineBody = z.object({
  seq: z.number().int().min(0).optional(),
  startTime: z.number().finite().min(0),
  endTime: z.number().finite().min(0),
  text: z.string().max(500),
  source: z.string().max(20).optional(),
  wordTimings: z.unknown().optional(),
});
const LyricsBody = z.object({ note: z.string().max(200).optional(), lines: z.array(LyricLineBody).max(3000) });

const err = (reply: any, code: number, errorCode: string, message: string) => reply.code(code).send({ error: { code: errorCode, message } });

export function registerEditRoutes(app: FastifyInstance, { prisma, dataDir, getDetail }: Deps): void {
  const songLite = (s: any): SongLite => ({
    id: s.id,
    sourceKey: s.sourceKey,
    sourceUrl: s.sourceUrl,
    title: s.title,
    artist: s.artist,
    durationSec: s.durationSec,
    tuning: s.tuning,
    capo: s.capo,
    status: s.status,
  });
  const trLite = (t: any): TrLite => ({
    version: t.version,
    engine: t.engine,
    engineVersion: t.engineVersion,
    model: t.model,
    tuning: t.tuning,
    capo: t.capo,
    timeSignature: t.timeSignature,
    bpm: t.bpm,
    bpmMap: parseJsonField(t.bpmMapJson, []),
    beats: parseJsonField(t.beatsJson, []),
    key: { root: t.keyRoot, mode: t.keyMode, correlation: t.keyCorrelation },
    params: parseJsonField(t.paramsJson, {}),
    createdAt: t.createdAt,
  });

  async function loadCurrent(songId: string) {
    const song = await prisma.song.findUnique({ where: { id: songId } });
    if (!song) return { song: null, tr: null, notes: [], chords: [] as any[] };
    const tr = song.currentTranscriptionId ? await prisma.transcription.findUnique({ where: { id: song.currentTranscriptionId } }) : null;
    if (!tr) return { song, tr: null, notes: [], chords: [] };
    const [notes, chords] = await Promise.all([
      prisma.noteEvent.findMany({ where: { transcriptionId: tr.id }, orderBy: { startTime: 'asc' } }),
      prisma.chordEvent.findMany({ where: { transcriptionId: tr.id }, orderBy: { startTime: 'asc' } }),
    ]);
    return { song, tr, notes, chords };
  }

  /** regrava os derivados da versão corrente (tab.alphatex, tab.json, score.musicxml) */
  function writeDerived(song: any, tr: any, notes: any[], chords: any[]): void {
    const dir = songDirFor(dataDir, song.sourceKey);
    fs.mkdirSync(dir, { recursive: true });
    let barOffsetBeats = 0;
    try {
      const prev = JSON.parse(fs.readFileSync(path.join(dir, 'tab.json'), 'utf8'));
      if (typeof prev.barOffsetBeats === 'number') barOffsetBeats = prev.barOffsetBeats;
    } catch {
      /* sem tab.json anterior */
    }
    const sl = songLite(song);
    const tl = trLite(tr);
    const nl: NoteLite[] = notes.map((n) => ({
      startTime: n.startTime,
      endTime: n.endTime,
      midiNote: n.midiNote,
      velocity: n.velocity,
      confidence: n.confidence,
      string: n.string,
      fret: n.fret,
      technique: n.technique,
      source: n.source,
    }));
    const built = buildTab({
      notes: nl as EditableNote[],
      beats: tl.beats,
      bpm: tl.bpm,
      timeSignature: tl.timeSignature,
      tuning: tl.tuning,
      capo: tl.capo,
      title: sl.title,
      artist: sl.artist,
      barOffsetBeats,
      edited: notes.some((n) => n.source === 'manual'),
    });
    fs.writeFileSync(path.join(dir, 'tab.alphatex'), built.alphatex, 'utf8');
    fs.writeFileSync(path.join(dir, 'tab.json'), JSON.stringify(built.tab, null, 2), 'utf8');
    fs.writeFileSync(path.join(dir, 'score.musicxml'), buildMusicXml(sl, tl, nl), 'utf8');
  }

  // ---------------- versões da transcrição (F4.1) ---------------------------------
  app.get('/api/songs/:id/transcriptions', async (req, reply) => {
    const { id } = req.params as { id: string };
    const song = await prisma.song.findUnique({ where: { id } });
    if (!song) return err(reply, 404, 'NOT_FOUND', 'música não encontrada');
    const rows = await prisma.transcription.findMany({
      where: { songId: id },
      orderBy: { version: 'desc' },
      include: { _count: { select: { noteEvents: true, chordEvents: true } } },
    });
    return {
      currentVersion: rows.find((r) => r.id === song.currentTranscriptionId)?.version ?? null,
      transcriptions: rows.map((r) => ({
        id: r.id,
        version: r.version,
        parentId: r.parentId,
        engine: r.engine,
        engineVersion: r.engineVersion,
        model: r.model,
        tuning: r.tuning,
        capo: r.capo,
        edited: parseJsonField<Record<string, unknown>>(r.paramsJson, {}).edited === true,
        notesCount: r._count.noteEvents,
        chordsCount: r._count.chordEvents,
        current: r.id === song.currentTranscriptionId,
        createdAt: r.createdAt,
      })),
    };
  });

  // salvar edição da tablatura → nova versão (a anterior fica no histórico)
  app.put('/api/songs/:id/tab', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = TabEditBody.safeParse(req.body ?? {});
    if (!parsed.success) return err(reply, 400, 'INVALID_BODY', parsed.error.message);
    const { song, tr, chords } = await loadCurrent(id);
    if (!song) return err(reply, 404, 'NOT_FOUND', 'música não encontrada');
    if (!tr) return err(reply, 409, 'NO_TRANSCRIPTION', 'música ainda sem transcrição');
    if (parsed.data.baseVersion != null && parsed.data.baseVersion !== tr.version) {
      return err(reply, 409, 'VERSION_CONFLICT', `versão base ${parsed.data.baseVersion} ≠ corrente ${tr.version}`);
    }
    const notesIn = parsed.data.notes;
    if (!notesIn.length) return err(reply, 400, 'EMPTY_TAB', 'a tablatura precisa de pelo menos uma nota');
    const last = await prisma.transcription.findFirst({ where: { songId: id }, orderBy: { version: 'desc' }, select: { version: true } });
    const nextVersion = (last?.version ?? 0) + 1;
    const params = { ...parseJsonField<Record<string, unknown>>(tr.paramsJson, {}), edited: true, editedAt: new Date().toISOString(), editedFrom: tr.version };
    const created = await prisma.transcription.create({
      data: {
        songId: id,
        parentId: tr.id,
        version: nextVersion,
        instrument: tr.instrument,
        engine: tr.engine,
        engineVersion: tr.engineVersion,
        model: tr.model,
        tuning: tr.tuning,
        capo: tr.capo,
        timeSignature: tr.timeSignature,
        bpm: tr.bpm,
        bpmMapJson: tr.bpmMapJson,
        beatsJson: tr.beatsJson,
        keyRoot: tr.keyRoot,
        keyMode: tr.keyMode,
        keyCorrelation: tr.keyCorrelation,
        overallConfidence: tr.overallConfidence,
        paramsJson: JSON.stringify(params),
        noteEvents: {
          create: notesIn.map((n) => ({
            startTime: n.startTime,
            endTime: n.endTime,
            midiNote: n.midiNote,
            velocity: n.velocity ?? null,
            confidence: n.confidence ?? null,
            string: n.string ?? null,
            fret: n.fret ?? null,
            technique: n.technique ?? null,
            source: 'manual',
          })),
        },
        chordEvents: {
          create: chords.map((c: any) => ({
            measure: c.measure,
            startTime: c.startTime,
            endTime: c.endTime,
            beat: c.beat,
            chordName: c.chordName,
            confidence: c.confidence,
            source: c.source,
          })),
        },
      },
      include: { noteEvents: { orderBy: { startTime: 'asc' } }, chordEvents: { orderBy: { startTime: 'asc' } } },
    });
    await prisma.song.update({ where: { id }, data: { currentTranscriptionId: created.id } });
    writeDerived(song, created, created.noteEvents, created.chordEvents);
    const detail = await getDetail(id);
    return { saved: true, previousVersion: tr.version, version: nextVersion, detail };
  });

  app.post('/api/songs/:id/transcriptions/:version/activate', async (req, reply) => {
    const { id, version } = req.params as { id: string; version: string };
    const v = Number(version);
    if (!Number.isInteger(v) || v < 1) return err(reply, 400, 'INVALID_VERSION', 'versão inválida');
    const song = await prisma.song.findUnique({ where: { id } });
    if (!song) return err(reply, 404, 'NOT_FOUND', 'música não encontrada');
    const tr = await prisma.transcription.findUnique({
      where: { songId_version: { songId: id, version: v } },
      include: { noteEvents: { orderBy: { startTime: 'asc' } }, chordEvents: { orderBy: { startTime: 'asc' } } },
    });
    if (!tr) return err(reply, 404, 'VERSION_NOT_FOUND', `versão ${v} não existe`);
    await prisma.song.update({ where: { id }, data: { currentTranscriptionId: tr.id } });
    writeDerived(song, tr, tr.noteEvents, tr.chordEvents);
    return { activated: true, version: v, detail: await getDetail(id) };
  });

  // ---------------- acordes (F4.2) ------------------------------------------------
  function measureAt(song: any, tr: any, t: number): number {
    const tl = trLite(tr);
    const beats = tl.beats;
    const bpm = tl.bpm ?? 110;
    const num = Number((tr.timeSignature || '4/4').split('/')[0]) || 4;
    let { grid } = computeGrid(beats, bpm, Math.max(t + 1, 10));
    let barOffset = 0;
    try {
      const prev = JSON.parse(fs.readFileSync(path.join(songDirFor(dataDir, song.sourceKey), 'tab.json'), 'utf8'));
      if (typeof prev.barOffsetBeats === 'number') barOffset = prev.barOffsetBeats;
    } catch {
      /* ok */
    }
    if (barOffset) grid = grid.slice(barOffset * SUB);
    if (!grid.length) return 1;
    let best = 0;
    for (let i = 0; i < grid.length; i++) if (Math.abs(grid[i]! - t) < Math.abs(grid[best]! - t)) best = i;
    return Math.floor(best / (num * SUB)) + 1;
  }

  app.post('/api/songs/:id/chords', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = ChordCreateBody.safeParse(req.body ?? {});
    if (!parsed.success) return err(reply, 400, 'INVALID_BODY', parsed.error.message);
    const { song, tr } = await loadCurrent(id);
    if (!song) return err(reply, 404, 'NOT_FOUND', 'música não encontrada');
    if (!tr) return err(reply, 409, 'NO_TRANSCRIPTION', 'música ainda sem transcrição');
    const b = parsed.data;
    const measure = b.measure ?? measureAt(song, tr, b.startTime);
    const next = await prisma.chordEvent.findFirst({
      where: { transcriptionId: tr.id, startTime: { gt: b.startTime } },
      orderBy: { startTime: 'asc' },
    });
    const endTime = b.endTime ?? Math.min(next ? next.startTime : b.startTime + 4, Math.max(b.startTime + 0.2, next ? next.startTime : b.startTime + 4));
    const created = await prisma.chordEvent.create({
      data: {
        transcriptionId: tr.id,
        measure,
        startTime: b.startTime,
        endTime: endTime > b.startTime ? endTime : b.startTime + 0.5,
        beat: 4,
        chordName: b.chordName,
        confidence: null,
        source: 'manual',
      },
    });
    return reply.code(201).send({ chord: { id: created.id, measure: created.measure, startTime: created.startTime, endTime: created.endTime, beat: created.beat, chordName: created.chordName, confidence: created.confidence, source: created.source } });
  });

  app.patch('/api/chords/:chordId', async (req, reply) => {
    const { chordId } = req.params as { chordId: string };
    const parsed = ChordPatchBody.safeParse(req.body ?? {});
    if (!parsed.success) return err(reply, 400, 'INVALID_BODY', parsed.error.message);
    const existing = await prisma.chordEvent.findUnique({ where: { id: chordId } });
    if (!existing) return err(reply, 404, 'NOT_FOUND', 'acorde não encontrado');
    const updated = await prisma.chordEvent.update({
      where: { id: chordId },
      data: { ...parsed.data, source: 'manual' },
    });
    return { chord: { id: updated.id, measure: updated.measure, startTime: updated.startTime, endTime: updated.endTime, beat: updated.beat, chordName: updated.chordName, confidence: updated.confidence, source: updated.source } };
  });

  app.delete('/api/chords/:chordId', async (req, reply) => {
    const { chordId } = req.params as { chordId: string };
    const existing = await prisma.chordEvent.findUnique({ where: { id: chordId } });
    if (!existing) return err(reply, 404, 'NOT_FOUND', 'acorde não encontrado');
    await prisma.chordEvent.delete({ where: { id: chordId } });
    return { deleted: true, id: chordId };
  });

  // ---------------- letra: edição com histórico de versões (F4.2) ------------------
  const serializeLyric = (l: any) => ({
    seq: l.seq,
    startTime: l.startTime,
    endTime: l.endTime,
    text: l.text,
    source: l.source,
    wordTimings: parseJsonField(l.wordTimingsJson, null),
  });

  async function saveLyricsRevision(songId: string, lines: Array<z.infer<typeof LyricLineBody>>, note: string | null) {
    const normalized = lines.map((l, i) => ({
      seq: l.seq ?? i + 1,
      startTime: Math.max(0, l.startTime),
      endTime: Math.max(l.startTime + 0.05, l.endTime),
      text: l.text,
      source: 'manual',
      wordTimings: l.wordTimings ?? null,
    }));
    const last = await prisma.lyricRevision.findFirst({ where: { songId }, orderBy: { version: 'desc' }, select: { version: true } });
    const version = (last?.version ?? 0) + 1;
    const saved = await prisma.$transaction(async (tx) => {
      await tx.lyricLine.deleteMany({ where: { songId } });
      if (normalized.length) {
        await tx.lyricLine.createMany({
          data: normalized.map((l) => ({
            songId,
            seq: l.seq,
            startTime: l.startTime,
            endTime: l.endTime,
            text: l.text,
            source: 'manual',
            wordTimingsJson: l.wordTimings != null ? JSON.stringify(l.wordTimings) : null,
          })),
        });
      }
      await tx.lyricRevision.create({
        data: { songId, version, linesJson: JSON.stringify(normalized), note },
      });
      return tx.lyricLine.findMany({ where: { songId }, orderBy: { seq: 'asc' } });
    });
    return { revision: version, lyrics: saved.map(serializeLyric) };
  }

  app.put('/api/songs/:id/lyrics', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = LyricsBody.safeParse(req.body ?? {});
    if (!parsed.success) return err(reply, 400, 'INVALID_BODY', parsed.error.message);
    const song = await prisma.song.findUnique({ where: { id } });
    if (!song) return err(reply, 404, 'NOT_FOUND', 'música não encontrada');
    // primeira edição: guarda um snapshot da letra original como revisão v0 (restaurável)
    const revCount = await prisma.lyricRevision.count({ where: { songId: id } });
    if (revCount === 0) {
      const cur = await prisma.lyricLine.findMany({ where: { songId: id }, orderBy: { seq: 'asc' } });
      if (cur.length) {
        await prisma.lyricRevision.create({
          data: { songId: id, version: 0, linesJson: JSON.stringify(cur.map(serializeLyric)), note: 'original (antes da edição)' },
        });
      }
    }
    const res = await saveLyricsRevision(id, parsed.data.lines, parsed.data.note ?? 'edição manual');
    await prisma.song.update({ where: { id }, data: { updatedAt: new Date() } }).catch(() => {});
    return { saved: true, revision: res.revision, lyrics: res.lyrics };
  });

  app.get('/api/songs/:id/lyrics/revisions', async (req, reply) => {
    const { id } = req.params as { id: string };
    const song = await prisma.song.findUnique({ where: { id } });
    if (!song) return err(reply, 404, 'NOT_FOUND', 'música não encontrada');
    const rows = await prisma.lyricRevision.findMany({ where: { songId: id }, orderBy: { version: 'desc' } });
    return {
      revisions: rows.map((r) => {
        const lines = parseJsonField<any[]>(r.linesJson, []);
        return {
          version: r.version,
          note: r.note,
          linesCount: lines.length,
          preview: lines.slice(0, 2).map((l) => l.text),
          createdAt: r.createdAt,
        };
      }),
    };
  });

  app.post('/api/songs/:id/lyrics/revisions/:version/restore', async (req, reply) => {
    const { id, version } = req.params as { id: string; version: string };
    const v = Number(version);
    if (!Number.isInteger(v) || v < 0) return err(reply, 400, 'INVALID_VERSION', 'versão inválida');
    const song = await prisma.song.findUnique({ where: { id } });
    if (!song) return err(reply, 404, 'NOT_FOUND', 'música não encontrada');
    const rev = await prisma.lyricRevision.findUnique({ where: { songId_version: { songId: id, version: v } } });
    if (!rev) return err(reply, 404, 'VERSION_NOT_FOUND', `versão ${v} não existe`);
    const lines = parseJsonField<any[]>(rev.linesJson, []);
    const res = await saveLyricsRevision(
      id,
      lines.map((l) => ({ seq: l.seq, startTime: l.startTime, endTime: l.endTime, text: l.text, source: l.source, wordTimings: l.wordTimings })),
      `restaurado de v${v}`,
    );
    return { restoredFrom: v, saved: true, revision: res.revision, lyrics: res.lyrics };
  });

  // ---------------- exportações (F4.3) --------------------------------------------
  const EXPORTS: Record<string, { ext: string; mime: string; label: string }> = {
    alphatex: { ext: 'alphatex', mime: 'text/plain; charset=utf-8', label: 'AlphaTex' },
    musicxml: { ext: 'musicxml', mime: 'application/vnd.recordare.musicxml+xml; charset=utf-8', label: 'MusicXML' },
    mid: { ext: 'mid', mime: 'audio/midi', label: 'MIDI' },
    json: { ext: 'json', mime: 'application/json; charset=utf-8', label: 'JSON completo' },
    txt: { ext: 'txt', mime: 'text/plain; charset=utf-8', label: 'Cifra + letra (.txt)' },
    lrc: { ext: 'lrc', mime: 'text/plain; charset=utf-8', label: 'Letra (.lrc)' },
    pdf: { ext: 'pdf', mime: 'application/pdf', label: 'PDF (gerado no navegador)' },
  };

  app.get('/api/songs/:id/export', async (req, reply) => {
    const { id } = req.params as { id: string };
    const song = await prisma.song.findUnique({ where: { id } });
    if (!song) return err(reply, 404, 'NOT_FOUND', 'música não encontrada');
    return {
      exports: Object.entries(EXPORTS).map(([fmt, v]) => ({
        format: fmt,
        label: v.label,
        url: fmt === 'pdf' ? null : `/api/songs/${id}/export/${fmt}`,
        clientSide: fmt === 'pdf',
      })),
    };
  });

  app.get('/api/songs/:id/export/:fmt', async (req, reply) => {
    const { id, fmt } = req.params as { id: string; fmt: string };
    const meta = EXPORTS[fmt];
    if (!meta) return err(reply, 404, 'UNKNOWN_FORMAT', `formato ${fmt} não suportado (use ${Object.keys(EXPORTS).filter((f) => f !== 'pdf').join(', ')})`);
    if (fmt === 'pdf') return err(reply, 400, 'CLIENT_SIDE', 'o PDF é gerado no navegador (botão Exportar PDF)');
    const { song, tr, notes, chords } = await loadCurrent(id);
    if (!song) return err(reply, 404, 'NOT_FOUND', 'música não encontrada');
    if (!tr || !notes.length) return err(reply, 404, 'TAB_NOT_READY', 'música ainda sem transcrição/tablatura');
    const sl = songLite(song);
    const tl = trLite(tr);
    const nl: NoteLite[] = notes.map((n: any) => ({
      startTime: n.startTime,
      endTime: n.endTime,
      midiNote: n.midiNote,
      velocity: n.velocity,
      confidence: n.confidence,
      string: n.string,
      fret: n.fret,
      technique: n.technique,
      source: n.source,
    }));
    const cl: ChordLite[] = chords.map((c: any) => ({
      id: c.id,
      measure: c.measure,
      startTime: c.startTime,
      endTime: c.endTime,
      beat: c.beat,
      chordName: c.chordName,
      confidence: c.confidence,
      source: c.source,
    }));
    const lyricsRows = await prisma.lyricLine.findMany({ where: { songId: id }, orderBy: { seq: 'asc' } });
    const ll: LyricLite[] = lyricsRows.map(serializeLyric);

    let body: string | Buffer;
    switch (fmt) {
      case 'alphatex':
        body = buildTabFor(sl, tl, nl).alphatex;
        break;
      case 'musicxml':
        body = buildMusicXml(sl, tl, nl);
        break;
      case 'mid':
        body = buildMidi(sl, tl, nl);
        break;
      case 'json':
        body = JSON.stringify(buildExportJson(sl, tl, nl, cl, ll), null, 2);
        break;
      case 'txt':
        body = buildChordsText(sl, tl, cl, ll);
        break;
      case 'lrc':
        body = buildLrc(sl, ll);
        break;
      default:
        return err(reply, 404, 'UNKNOWN_FORMAT', 'formato não suportado');
    }
    const filename = `${song.sourceKey}-v${tr.version}.${meta.ext}`;
    reply.header('Content-Type', meta.mime);
    reply.header('Content-Disposition', `attachment; filename="${filename}"`);
    reply.header('Cache-Control', 'no-store');
    return reply.send(body);
  });
}
