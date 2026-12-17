// F4.1/F4.3 — grade de 16avos + tab.json + tab.alphatex gerados a partir das notas da
// Transcription (espelha engine/rocklab_engine/arrange.py para manter o mesmo formato).
export const TUNINGS: Record<string, number[]> = {
  EADGBE: [40, 45, 50, 55, 59, 64],
  HALF_DOWN: [39, 44, 49, 54, 58, 63],
  DROP_D: [38, 45, 50, 55, 59, 64],
};
export const TUNING_ALPHATEX: Record<string, string> = {
  EADGBE: 'E4 B3 G3 D3 A2 E2',
  HALF_DOWN: 'Eb4 Bb3 Gb3 Db3 Ab2 Eb2',
  DROP_D: 'E4 B3 G3 D3 A2 D2',
};
export const MAX_FRET = 22;
export const SUB = 4;

export interface EditableNote {
  startTime: number;
  endTime: number;
  midiNote: number;
  velocity?: number | null;
  confidence?: number | null;
  string?: number | null;
  fret?: number | null;
  technique?: string | null;
  source?: string;
}

export interface TabNoteJson {
  startTime: number;
  slot: number;
  bar: number;
  midiNote: number;
  string: number;
  fret: number;
  confidence: number | null;
  technique: string | null;
}

export interface TabJson {
  stage: string;
  tuning: string;
  capo: number;
  tuningMidi: number[];
  timeSignature: string;
  bpm: number;
  stepSeconds: number;
  gridAnchor: number;
  barOffsetBeats: number;
  beatsPerBar: number;
  subdivision: number;
  bars: number;
  notes: TabNoteJson[];
  droppedOutOfRange: number;
  edited?: boolean;
}

const r4 = (v: number) => Math.round(v * 10000) / 10000;

/** Grade de 16avos (mesma fórmula de arrange.py::_grid). */
export function computeGrid(beats: number[] | null | undefined, bpm: number | null | undefined, tEnd: number, sub = SUB): { grid: number[]; step: number } {
  const grid: number[] = [];
  const steps: number[] = [];
  if (beats && beats.length >= 2) {
    for (let i = 0; i + 1 < beats.length; i++) {
      const a = beats[i]!;
      const b = beats[i + 1]!;
      const step = (b - a) / sub;
      if (step <= 0) continue;
      for (let k = 0; k < sub; k++) {
        grid.push(r4(a + k * step));
        steps.push(step);
      }
    }
    grid.push(r4(beats[beats.length - 1]!));
    steps.push(steps.length ? steps[steps.length - 1]! : 0.125);
  } else {
    const b = bpm && bpm > 0 ? bpm : 110;
    const step = 60 / b / sub;
    let t = 0;
    while (t < tEnd) {
      grid.push(r4(t));
      steps.push(step);
      t += step;
    }
  }
  steps.sort((a, b) => a - b);
  const step = steps.length ? steps[Math.floor(steps.length / 2)]! : 0.125;
  return { grid, step };
}

export function tuningMidiFor(tuning: string): number[] {
  return TUNINGS[String(tuning || '').toUpperCase()] ?? TUNINGS['EADGBE']!;
}

function snapFingering(midi: number, tuningMidi: number[], capo: number): { string: number; fret: number } | null {
  let best: { string: number; fret: number } | null = null;
  for (let s = 0; s < 6; s++) {
    const fret = midi - (tuningMidi[s]! + capo);
    if (fret < 0 || fret > MAX_FRET) continue;
    if (!best || fret < best.fret) best = { string: 6 - s, fret };
  }
  return best;
}

export interface BuildTabInput {
  notes: EditableNote[];
  beats: number[] | null | undefined;
  bpm: number | null | undefined;
  timeSignature?: string;
  tuning: string;
  capo?: number;
  title?: string | null;
  artist?: string | null;
  barOffsetBeats?: number;
  edited?: boolean;
}

export function buildTab(inp: BuildTabInput): { tab: TabJson; alphatex: string } {
  const tuningKey = TUNINGS[String(inp.tuning || '').toUpperCase()] ? String(inp.tuning).toUpperCase() : 'EADGBE';
  const open = TUNINGS[tuningKey]!;
  const capo = inp.capo ?? 0;
  const ts = inp.timeSignature || '4/4';
  const num = Number(ts.split('/')[0]) || 4;
  const den = Number(ts.split('/')[1]) || 4;
  const bpm = inp.bpm && inp.bpm > 0 ? inp.bpm : 110;
  const tEnd = inp.notes.length ? Math.max(...inp.notes.map((n) => n.endTime || n.startTime)) : 1;
  let { grid, step } = computeGrid(inp.beats, bpm, tEnd);
  const barOffset = Math.max(0, Math.min(3, Math.floor(inp.barOffsetBeats ?? 0)));
  if (barOffset) {
    const skip = barOffset * SUB;
    if (skip < grid.length - 1) grid = grid.slice(skip);
  }
  const slotsPerBar = num * SUB;
  const low = Math.min(...open) + capo;
  const high = Math.max(...open) + capo + MAX_FRET;

  // agrupa ataques (tolerância 0,045 s como o arrange) e encaixa no slot mais próximo da grade
  const sorted = inp.notes
    .filter((n) => Number.isFinite(n.startTime) && Number.isFinite(n.midiNote))
    .slice()
    .sort((a, b) => a.startTime - b.startTime);
  const groups: Array<{ start: number; notes: EditableNote[] }> = [];
  for (const n of sorted) {
    const last = groups[groups.length - 1];
    if (last && n.startTime - last.start <= 0.045) last.notes.push(n);
    else groups.push({ start: n.startTime, notes: [n] });
  }
  const lower = (arr: number[], x: number): number => {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const bySlot = new Map<number, TabNoteJson[]>();
  let dropped = 0;
  for (const g of groups) {
    if (!grid.length) continue;
    const i = lower(grid, g.start);
    const cands = [i - 1, i].filter((j) => j >= 0 && j < grid.length);
    let slot = cands[0]!;
    for (const j of cands) if (Math.abs(grid[j]! - g.start) < Math.abs(grid[slot]! - g.start)) slot = j;
    for (const n of g.notes) {
      if (n.midiNote < low || n.midiNote > high) {
        dropped++;
        continue;
      }
      let s = n.string ?? null;
      let f = n.fret ?? null;
      if (s == null || f == null || s < 1 || s > 6 || f < 0 || f > MAX_FRET) {
        const cand = snapFingering(n.midiNote, open, capo);
        if (!cand) {
          dropped++;
          continue;
        }
        s = cand.string;
        f = cand.fret;
      }
      const list = bySlot.get(slot) ?? [];
      list.push({
        startTime: grid[slot]!,
        slot,
        bar: Math.floor(slot / slotsPerBar),
        midiNote: n.midiNote,
        string: s,
        fret: f,
        confidence: n.confidence ?? null,
        technique: n.technique ?? null,
      });
      bySlot.set(slot, list);
    }
  }
  const tabNotes: TabNoteJson[] = [];
  for (const slot of [...bySlot.keys()].sort((a, b) => a - b)) {
    const list = bySlot.get(slot)!.sort((a, b) => a.string - b.string);
    tabNotes.push(...list);
  }
  const maxSlot = tabNotes.length ? tabNotes[tabNotes.length - 1]!.slot : -1;
  const totalBars = maxSlot >= 0 ? Math.floor(maxSlot / slotsPerBar) + 1 : 0;

  // ---- AlphaTex ----
  const noteToken = (n: TabNoteJson): string => {
    const base = `${n.fret}.${n.string}`;
    const t = n.technique;
    if (!t) return base;
    if (t === 'ghost') return `${base}{x}`;
    if (t === 'bend') return `${base}{b (0 2)}`;
    if (t === 'slide') return `${base}{sl}`;
    if (t === 'hammer-on') return `${base}{h}`;
    if (t === 'pull-off') return `${base}{p}`;
    return base;
  };
  const title = (inp.title || 'RockLab').replace(/"/g, "'");
  const artist = (inp.artist || '').replace(/"/g, "'");
  const lines: string[] = [];
  lines.push(`\\title "${title}"`);
  if (artist) lines.push(`\\artist "${artist}"`);
  lines.push(`\\tempo ${Math.round(bpm)}`);
  lines.push(`\\track "Guitar"`);
  lines.push(`\\tuning (${TUNING_ALPHATEX[tuningKey]})`);
  lines.push(`\\ts (${num} ${den})`);
  lines.push('');
  const perBar = slotsPerBar;
  for (let bar = 0; bar < totalBars; bar++) {
    const base = bar * perBar;
    const tokens: string[] = [`:${SUB * 4}`];
    for (let k = 0; k < perBar; k++) {
      const ns = bySlot.get(base + k);
      if (!ns || !ns.length) tokens.push('r');
      else if (ns.length === 1) tokens.push(noteToken(ns[0]!));
      else tokens.push('(' + ns.map(noteToken).join(' ') + ')');
    }
    tokens.push('|');
    lines.push(tokens.join(' '));
  }
  const alphatex = lines.join('\n') + '\n';

  const tab: TabJson = {
    stage: 'arrange',
    tuning: tuningKey,
    capo,
    tuningMidi: open,
    timeSignature: ts,
    bpm: Math.round(bpm),
    stepSeconds: r4(step),
    gridAnchor: grid[0] ?? 0,
    barOffsetBeats: barOffset,
    beatsPerBar: num,
    subdivision: SUB,
    bars: totalBars,
    notes: tabNotes,
    droppedOutOfRange: dropped,
    edited: Boolean(inp.edited),
  };
  return { tab, alphatex };
}
