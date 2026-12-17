// F4.3 — exportações a partir do banco (Transcription corrente + letra):
// MusicXML 3.1 (pauta de tablatura), MIDI SMF tipo 1, LRC, cifra+letra em texto e JSON completo.
import { buildTab, tuningMidiFor, type EditableNote, type TabJson } from './tabBuilder.js';

export interface SongLite {
  id: string;
  sourceKey: string;
  sourceUrl: string;
  title: string;
  artist: string | null;
  durationSec: number | null;
  tuning: string;
  capo: number;
  status: string;
}
export interface TrLite {
  version: number;
  engine: string;
  engineVersion: string | null;
  model: string | null;
  tuning: string;
  capo: number;
  timeSignature: string;
  bpm: number | null;
  bpmMap: Array<{ time: number; bpm: number }>;
  beats: number[];
  key: { root: string | null; mode: string | null; correlation: number | null };
  params: Record<string, unknown>;
  createdAt: Date | string;
}
export interface NoteLite {
  startTime: number;
  endTime: number;
  midiNote: number;
  velocity: number | null;
  confidence: number | null;
  string: number | null;
  fret: number | null;
  technique: string | null;
  source: string;
}
export interface ChordLite {
  id?: string;
  measure: number;
  startTime: number;
  endTime: number;
  beat: number;
  chordName: string;
  confidence: number | null;
  source?: string;
}
export interface LyricLite {
  seq: number;
  startTime: number;
  endTime: number;
  text: string;
  source: string;
  wordTimings?: unknown;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const xmlEsc = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function midiToStepAlter(midi: number): { step: string; alter: number; octave: number } {
  const pc = ((midi % 12) + 12) % 12;
  const name = NOTE_NAMES[pc]!;
  const step = name[0]!;
  const alter = name.length > 1 ? 1 : 0;
  const octave = Math.floor(midi / 12) - 1;
  return { step, alter, octave };
}

// ---------------------------------------------------------------------- MusicXML

export function buildMusicXml(song: SongLite, tr: TrLite, notes: NoteLite[]): string {
  const tab = buildTabFor(song, tr, notes).tab;
  const tuning = tuningMidiFor(tr.tuning || song.tuning);
  const num = Number((tr.timeSignature || '4/4').split('/')[0]) || 4;
  const den = Number((tr.timeSignature || '4/4').split('/')[1]) || 4;
  const perBar = tab.beatsPerBar * tab.subdivision;
  const bars = Math.max(1, tab.bars);
  const byBarSlot = new Map<string, typeof tab.notes>();
  for (const n of tab.notes) {
    const k = `${n.bar}:${n.slot % perBar}`;
    const arr = byBarSlot.get(k) ?? [];
    arr.push(n);
    byBarSlot.set(k, arr);
  }
  const bpm = tr.bpm ?? 110;
  const fifths = keyFifths(tr.key.root, tr.key.mode);
  const L: string[] = [];
  L.push('<?xml version="1.0" encoding="UTF-8"?>');
  L.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  L.push('<score-partwise version="3.1">');
  L.push(`  <work><work-title>${xmlEsc(song.title)}</work-title></work>`);
  L.push('  <identification>');
  if (song.artist) L.push(`    <creator type="composer">${xmlEsc(song.artist)}</creator>`);
  L.push('    <encoding><software>RockLab</software><encoding-date>' + new Date().toISOString().slice(0, 10) + '</encoding-date></encoding>');
  L.push('  </identification>');
  L.push('  <part-list><score-part id="P1"><part-name>Guitar</part-name><score-instrument id="P1-I1"><instrument-name>Guitar</instrument-name></score-instrument><midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>25</midi-program></midi-instrument></score-part></part-list>');
  L.push('  <part id="P1">');
  for (let bar = 0; bar < bars; bar++) {
    L.push(`    <measure number="${bar + 1}">`);
    if (bar === 0) {
      L.push('      <attributes>');
      L.push('        <divisions>4</divisions>');
      L.push(`        <key><fifths>${fifths}</fifths></key>`);
      L.push(`        <time><beats>${num}</beats><beat-type>${den}</beat-type></time>`);
      // pauta de TABLATURA: clef TAB + 6 linhas + afinação (o <staff-type> é regular/ossia/cue; NÃO é "tab")
      L.push('        <clef><sign>TAB</sign><line>5</line></clef>');
      L.push('        <staff-details><staff-lines>6</staff-lines>');
      // linha 1 = corda mais grave (6) … linha 6 = mais aguda (1)
      for (let s = 0; s < 6; s++) {
        const { step, alter, octave } = midiToStepAlter(tuning[s]!);
        L.push(`          <staff-tuning line="${s + 1}"><tuning-step>${step}</tuning-step>${alter ? '<tuning-alter>1</tuning-alter>' : ''}<tuning-octave>${octave}</tuning-octave></staff-tuning>`);
      }
      L.push('        </staff-details>');
      L.push('      </attributes>');
      L.push('      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>' + Math.round(bpm) + '</per-minute></metronome></direction-type><sound tempo="' + Math.round(bpm) + '"/></direction>');
    }
    // preenche o compasso: notas nos slots, rests nos vazios
    let slot = 0;
    while (slot < perBar) {
      const ns = byBarSlot.get(`${bar}:${slot}`);
      if (ns && ns.length) {
        ns.forEach((n, idx) => {
          const { step, alter, octave } = midiToStepAlter(n.midiNote);
          L.push('      <note>');
          if (idx > 0) L.push('        <chord/>');
          L.push(`        <pitch><step>${step}</step>${alter ? '<alter>1</alter>' : ''}<octave>${octave}</octave></pitch>`);
          L.push('        <duration>1</duration><voice>1</voice><type>16th</type>');
          if (n.technique === 'ghost') L.push('        <notehead>x</notehead>');
          L.push('        <notations><technical>');
          L.push(`          <string>${n.string}</string><fret>${n.fret}</fret>`);
          if (n.technique === 'slide') L.push('          <slide type="start" number="1"/>');
          else if (n.technique === 'hammer-on') L.push('          <hammer-on type="start" number="1"/>');
          else if (n.technique === 'pull-off') L.push('          <pull-off type="start" number="1"/>');
          else if (n.technique === 'bend') L.push('          <bend><bend-alter>2</bend-alter></bend>');
          L.push('        </technical></notations>');
          L.push('      </note>');
        });
        slot++;
      } else {
        let run = 1;
        while (slot + run < perBar && !(byBarSlot.get(`${bar}:${slot + run}`)?.length)) run++;
        const type = run === 1 ? '16th' : run === 2 ? 'eighth' : run === 4 ? 'quarter' : run === 8 ? 'half' : run === 16 ? 'whole' : null;
        L.push('      <note><rest/><duration>' + run + '</duration><voice>1</voice>' + (type ? `<type>${type}</type>` : '') + '</note>');
        slot += run;
      }
    }
    if (bar === bars - 1) L.push('      <barline location="right"><bar-style>light-heavy</bar-style></barline>');
    L.push('    </measure>');
  }
  L.push('  </part>');
  L.push('</score-partwise>');
  return L.join('\n') + '\n';
}

function keyFifths(root: string | null, mode: string | null): number {
  const major: Record<string, number> = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7 };
  const r = (root || 'C').trim();
  const f = major[r] ?? 0;
  return mode === 'minor' ? f - 3 : f;
}

// ---------------------------------------------------------------------- MIDI (SMF tipo 1)

const TPQ = 480;

function vlq(n: number): number[] {
  const bytes = [n & 0x7f];
  n >>= 7;
  while (n > 0) {
    bytes.unshift((n & 0x7f) | 0x80);
    n >>= 7;
  }
  return bytes;
}

export function buildMidi(song: SongLite, tr: TrLite, notes: NoteLite[]): Buffer {
  const bpmFallback = tr.bpm && tr.bpm > 0 ? tr.bpm : 110;
  const rawMap = (tr.bpmMap || []).filter((p) => Number.isFinite(p?.time) && Number.isFinite(p?.bpm) && p.bpm > 0).sort((a, b) => a.time - b.time);
  const pts: Array<{ time: number; bpm: number }> = [];
  if (!rawMap.length || rawMap[0]!.time > 1e-6) pts.push({ time: 0, bpm: bpmFallback });
  for (const p of rawMap) {
    if (pts.length && Math.abs(p.time - pts[pts.length - 1]!.time) < 1e-9) pts[pts.length - 1] = { time: p.time, bpm: p.bpm };
    else pts.push({ time: p.time, bpm: p.bpm });
  }
  const cum: Array<{ time: number; tick: number; bpm: number }> = [];
  for (const p of pts) {
    const prev = cum[cum.length - 1];
    const tick = prev ? prev.tick + (p.time - prev.time) * (prev.bpm / 60) * TPQ : 0;
    cum.push({ time: p.time, tick, bpm: p.bpm });
  }
  const toTicks = (t: number): number => {
    let seg = cum[0]!;
    for (const c of cum) if (c.time <= t + 1e-9) seg = c;
    return Math.max(0, Math.round(seg.tick + (t - seg.time) * (seg.bpm / 60) * TPQ));
  };

  // track 0: mapa de tempo + fórmula de compasso
  const t0: number[] = [];
  let lastTick = 0;
  const addMeta = (tick: number, bytes: number[]) => {
    t0.push(...vlq(tick - lastTick), ...bytes);
    lastTick = tick;
  };
  const num = Number((tr.timeSignature || '4/4').split('/')[0]) || 4;
  const den = Number((tr.timeSignature || '4/4').split('/')[1]) || 4;
  const dd = Math.max(0, Math.round(Math.log2(den)));
  addMeta(0, [0xff, 0x58, 0x04, num, dd, 24, 8]);
  for (const c of cum) {
    const us = Math.round(60000000 / c.bpm);
    addMeta(Math.round(c.tick), [0xff, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff]);
  }
  addMeta(Math.max(lastTick, 1), [0xff, 0x2f, 0x00]);
  // track 1: programa + notas
  const evs: Array<{ tick: number; order: number; bytes: number[] }> = [];
  evs.push({ tick: 0, order: -1, bytes: [0xc0, 29] }); // Electric Guitar (clean) / 29
  for (const n of notes) {
    if (!Number.isFinite(n.startTime) || !Number.isFinite(n.midiNote)) continue;
    const pitch = Math.max(0, Math.min(127, Math.round(n.midiNote)));
    const vel = Math.max(1, Math.min(127, n.velocity != null && n.velocity > 0 ? Math.round(n.velocity) : 90));
    const on = toTicks(n.startTime);
    const offT = Math.max(on + 1, toTicks(n.endTime > n.startTime ? n.endTime : n.startTime + 0.05));
    evs.push({ tick: on, order: 1, bytes: [0x90, pitch, vel] });
    evs.push({ tick: offT, order: 0, bytes: [0x80, pitch, 0] });
  }
  evs.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const t1: number[] = [];
  let prev = 0;
  for (const e of evs) {
    t1.push(...vlq(e.tick - prev), ...e.bytes);
    prev = e.tick;
  }
  t1.push(...vlq(0), 0xff, 0x2f, 0x00);

  const chunk = (bytes: number[]): Buffer => {
    const b = Buffer.from(bytes);
    const out = Buffer.alloc(8 + b.length);
    out.write('MTrk', 0, 'ascii');
    out.writeUInt32BE(b.length, 4);
    b.copy(out, 8);
    return out;
  };
  const header = Buffer.alloc(14);
  header.write('MThd', 0, 'ascii');
  header.writeUInt32BE(6, 4);
  header.writeUInt16BE(1, 8);
  header.writeUInt16BE(2, 10);
  header.writeUInt16BE(TPQ, 12);
  return Buffer.concat([header, chunk(t0), chunk(t1)]);
}

// ---------------------------------------------------------------------- LRC

function fmtLrcTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  const ss = Math.floor(s);
  const cs = Math.round((s - ss) * 100);
  return `[${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(Math.min(99, cs)).padStart(2, '0')}]`;
}

export function buildLrc(song: SongLite, lyrics: LyricLite[]): string {
  const L: string[] = [];
  L.push(`[ti:${song.title}]`);
  if (song.artist) L.push(`[ar:${song.artist}]`);
  L.push('[al:RockLab]');
  if (song.durationSec) L.push(`[length:${String(Math.floor(song.durationSec / 60)).padStart(2, '0')}:${String(Math.floor(song.durationSec % 60)).padStart(2, '0')}]`);
  L.push('[re:RockLab]');
  for (const l of lyrics.slice().sort((a, b) => a.seq - b.seq)) {
    L.push(`${fmtLrcTime(l.startTime)}${l.text}`);
  }
  return L.join('\n') + '\n';
}

// ---------------------------------------------------------------------- cifra + letra em texto

function fmtClock(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}

export function buildChordsText(song: SongLite, tr: TrLite, chords: ChordLite[], lyrics: LyricLite[]): string {
  const out: string[] = [];
  out.push(`${song.title}`);
  if (song.artist) out.push(`${song.artist}`);
  out.push(
    `Tom: ${tr.key.root ?? '—'} ${tr.key.mode ?? ''} · Afinação: ${tr.tuning} · Capo: ${tr.capo} · BPM: ${tr.bpm ?? '—'} · Compasso: ${tr.timeSignature} · Versão: v${tr.version}`,
  );
  out.push('');
  out.push('== Cifra por compasso ==');
  const ch = chords.slice().sort((a, b) => a.startTime - b.startTime);
  if (!ch.length) out.push('(sem acordes)');
  for (const c of ch) {
    out.push(`#${String(c.measure).padStart(3, '0')}  ${fmtClock(c.startTime).padStart(7)}–${fmtClock(c.endTime)}  ${c.chordName}${c.source === 'manual' ? '  (manual)' : ''}`);
  }
  out.push('');
  out.push('== Letra com cifras ==');
  const lines = lyrics
    .filter((l) => l.text && l.text.trim())
    .slice()
    .sort((a, b) => a.startTime - b.startTime)
    .map((l, i) => ({
      i,
      seq: l.seq,
      start: l.startTime,
      end: Math.max(l.endTime, l.startTime + 0.4),
      text: l.text.trim(),
      placed: [] as Array<{ name: string; charIndex: number }>,
    }));
  const loose: ChordLite[] = [];
  for (const c of ch) {
    let hit: (typeof lines)[number] | null = null;
    for (const l of lines) {
      if (c.startTime >= l.start - 0.15 && c.startTime <= l.end + 0.05) hit = l;
    }
    if (hit) {
      const span = Math.max(0.2, hit.end - hit.start);
      const frac = Math.max(0, Math.min(1, (c.startTime - hit.start) / span));
      let ci = Math.min(hit.text.length, Math.max(0, Math.round(frac * hit.text.length)));
      const prev = hit.placed[hit.placed.length - 1];
      if (prev && ci < prev.charIndex) ci = prev.charIndex;
      hit.placed.push({ name: c.chordName, charIndex: ci });
    } else loose.push(c);
  }
  // blocos soltos (intro/interlúdio) em ordem de tempo
  const looseBlocks: Array<{ start: number; chords: ChordLite[] }> = [];
  for (const c of loose) {
    const last = looseBlocks[looseBlocks.length - 1];
    if (last && c.startTime - last.chords[last.chords.length - 1]!.endTime <= 0.35) {
      last.chords.push(c);
    } else looseBlocks.push({ start: c.startTime, chords: [c] });
  }
  const items: Array<{ start: number; render: (o: string[]) => void }> = [];
  for (const l of lines) {
    items.push({
      start: l.start,
      render: (o) => {
        const chordLine = new Array(Math.max(l.text.length, 1) + 32).fill(' ');
        let minPos = 0;
        for (const p of l.placed) {
          const pos = Math.max(Math.min(p.charIndex, l.text.length), minPos);
          for (let k = 0; k < p.name.length; k++) chordLine[pos + k] = p.name[k] ?? ' ';
          minPos = pos + p.name.length + 1;
        }
        o.push(String(chordLine.join('')).replace(/\s+$/, ''));
        o.push(`${l.text}`);
        o.push(`  (${fmtClock(l.start)}–${fmtClock(l.end)})`);
        o.push('');
      },
    });
  }
  for (const b of looseBlocks) {
    items.push({
      start: b.start,
      render: (o) => {
        o.push(`[${fmtClock(b.start)}] ${b.chords.map((c) => c.chordName).join('  ')}`);
        o.push('');
      },
    });
  }
  items.sort((a, b) => a.start - b.start);
  if (!items.length) out.push('(sem letra)');
  for (const it of items) it.render(out);
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------- JSON completo

export function buildTabFor(song: SongLite, tr: TrLite, notes: NoteLite[]): { tab: TabJson; alphatex: string } {
  return buildTab({
    notes: notes as EditableNote[],
    beats: tr.beats,
    bpm: tr.bpm,
    timeSignature: tr.timeSignature,
    tuning: tr.tuning || song.tuning,
    capo: tr.capo ?? song.capo ?? 0,
    title: song.title,
    artist: song.artist,
    edited: notes.some((n) => n.source === 'manual'),
  });
}

export function buildExportJson(song: SongLite, tr: TrLite, notes: NoteLite[], chords: ChordLite[], lyrics: LyricLite[]): unknown {
  const { tab, alphatex } = buildTabFor(song, tr, notes);
  return {
    format: 'rocklab-study/1',
    exportedAt: new Date().toISOString(),
    song,
    transcription: {
      version: tr.version,
      engine: tr.engine,
      engineVersion: tr.engineVersion,
      model: tr.model,
      tuning: tr.tuning,
      capo: tr.capo,
      timeSignature: tr.timeSignature,
      bpm: tr.bpm,
      bpmMap: tr.bpmMap,
      beats: tr.beats,
      key: tr.key,
      params: tr.params,
      createdAt: tr.createdAt,
      notes,
      chords,
    },
    lyrics,
    tab,
    alphatex,
  };
}
