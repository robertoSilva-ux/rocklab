// Modelo da aba Cifra (F3.3): monta os blocos (letra com acordes em cima + trechos só de
// acordes), acha linha/acorde correntes por busca binária no tempo e infere a digitação
// (diagrama) do acorde a partir das notas transcritas no compasso.
import type { LyricLine, TranscriptChord, TranscriptNote } from '../api';

export interface CifraChord {
  i: number; // índice na lista ordenada por tempo
  name: string;
  start: number;
  end: number;
  measure: number;
  confidence: number | null;
}

export interface PlacedChord {
  chord: CifraChord;
  charIndex: number;
}

export interface CifraLineBlock {
  kind: 'line';
  key: string;
  seq: number;
  start: number;
  end: number;
  text: string;
  chords: PlacedChord[];
}

export interface CifraChordsBlock {
  kind: 'chords';
  key: string;
  start: number;
  end: number;
  chords: CifraChord[];
}

export type CifraBlock = CifraLineBlock | CifraChordsBlock;

export interface CifraModel {
  blocks: CifraBlock[];
  lines: CifraLineBlock[];
  lineStarts: number[];
  chordBlocks: CifraChordsBlock[];
  chords: CifraChord[];
  chordTimes: number[];
  hasLyrics: boolean;
  start: number;
  end: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function upperIndex(arr: number[], x: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid]! <= x) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

export function buildCifra(lyrics: LyricLine[], chordEvents: TranscriptChord[]): CifraModel {
  const sortedCh = chordEvents
    .filter((c) => Number.isFinite(c.startTime) && c.chordName)
    .slice()
    .sort((a, b) => a.startTime - b.startTime);
  const chords: CifraChord[] = sortedCh.map((c, i) => {
    const next = sortedCh[i + 1];
    const start = c.startTime;
    let end = Number.isFinite(c.endTime) && c.endTime > start ? c.endTime : (next ? next.startTime : start + 2);
    if (next && next.startTime < end) end = next.startTime;
    return {
      i,
      name: c.chordName,
      start,
      end,
      measure: c.measure,
      confidence: c.confidence ?? null,
    };
  });

  const lines: CifraLineBlock[] = lyrics
    .filter((l) => l.text && l.text.trim().length > 0)
    .slice()
    .sort((a, b) => a.startTime - b.startTime)
    .map((l, i) => ({
      kind: 'line' as const,
      key: `L${i}`,
      seq: l.seq,
      start: l.startTime,
      end: Math.max(l.endTime, l.startTime + 0.4),
      text: l.text.trim(),
      chords: [],
    }));
  const lineStarts = lines.map((l) => l.start);

  // posiciona cada acorde na linha cuja janela temporal o contém; sobras viram blocos "só acordes"
  const loose: CifraChord[] = [];
  for (const c of chords) {
    const li = upperIndex(lineStarts, c.start + 0.15);
    const line = li >= 0 ? lines[li]! : null;
    if (line && c.start >= line.start - 0.15 && c.start <= line.end + 0.05) {
      const span = Math.max(0.2, line.end - line.start);
      const frac = clamp((c.start - line.start) / span, 0, 1);
      let charIndex = clamp(Math.round(frac * line.text.length), 0, line.text.length);
      const prev = line.chords[line.chords.length - 1];
      if (prev && charIndex < prev.charIndex) charIndex = prev.charIndex;
      line.chords.push({ chord: c, charIndex });
    } else {
      loose.push(c);
    }
  }

  // agrupa acordes soltos consecutivos (intro, interlúdios, final) em blocos só de cifras
  const chordBlocks: CifraChordsBlock[] = [];
  for (const c of loose) {
    const last = chordBlocks[chordBlocks.length - 1];
    if (last && c.start - last.end <= 0.35) {
      last.chords.push(c);
      last.end = c.end;
    } else {
      chordBlocks.push({ kind: 'chords', key: `C${chordBlocks.length}`, start: c.start, end: c.end, chords: [c] });
    }
  }

  const blocks: CifraBlock[] = [...lines, ...chordBlocks].sort((a, b) => a.start - b.start);
  const hasLyrics = lines.length > 0;
  let start = Infinity;
  let end = -Infinity;
  for (const c of chords) {
    start = Math.min(start, c.start);
    end = Math.max(end, c.end);
  }
  for (const l of lines) {
    start = Math.min(start, l.start);
    end = Math.max(end, l.end);
  }
  if (!Number.isFinite(start)) start = 0;
  if (!Number.isFinite(end)) end = 0;

  return {
    blocks,
    lines,
    lineStarts,
    chordBlocks,
    chords,
    chordTimes: chords.map((c) => c.start),
    hasLyrics,
    start,
    end,
  };
}

export interface CifraState {
  line: CifraLineBlock | null;
  chord: CifraChord | null;
  chordIndex: number;
  block: CifraBlock | null;
}

export function cifraStateAt(m: CifraModel, t: number): CifraState {
  // linha destacada: a linha cujo intervalo [start, end] contém t
  let line: CifraLineBlock | null = null;
  const li = upperIndex(m.lineStarts, t + 0.001);
  if (li >= 0) {
    const cand = m.lines[li]!;
    if (t >= cand.start - 0.02 && t <= cand.end + 0.02) line = cand;
  }
  // acorde corrente: último acorde que já começou e cujo compasso ainda não terminou
  let chord: CifraChord | null = null;
  let chordIndex = -1;
  const ci = upperIndex(m.chordTimes, t + 0.001);
  if (ci >= 0) {
    const cand = m.chords[ci]!;
    if (t <= cand.end + 0.4) {
      chord = cand;
      chordIndex = ci;
    }
  }
  // bloco corrente (para auto-scroll): linha, senão bloco de acordes que contém o acorde
  let block: CifraBlock | null = line;
  if (!block) {
    if (chord) {
      block = m.chordBlocks.find((b) => chord!.i >= b.chords[0]!.i && chord!.i <= b.chords[b.chords.length - 1]!.i) ?? null;
    }
    if (!block) {
      // em trechos sem acorde (ex.: após o fim da cifra) fica no último bloco que já começou
      const starts = m.blocks.map((b) => b.start);
      const bi = upperIndex(starts, t);
      if (bi >= 0) block = m.blocks[bi]!;
    }
  }
  return { line, chord, chordIndex, block };
}

// ------------------------------------------------------------------ acordes: nomes → classes de altura

const ROOT_PC: Record<string, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  'E#': 5,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

const QUALITY_INTERVALS: Record<string, number[]> = {
  '': [0, 4, 7],
  m: [0, 3, 7],
  '7': [0, 4, 7, 10],
  m7: [0, 3, 7, 10],
  sus4: [0, 5, 7],
};

export interface ParsedChord {
  root: string;
  quality: string;
  pcs: number[];
}

export function parseChord(name: string): ParsedChord | null {
  const m = /^([A-G][#b]?)(m7|m|7|sus4)?$/.exec(name.trim());
  if (!m) return null;
  const root = m[1]!;
  const quality = m[2] ?? '';
  if (ROOT_PC[root] === undefined || !QUALITY_INTERVALS[quality]) return null;
  return {
    root,
    quality,
    pcs: QUALITY_INTERVALS[quality]!.map((iv) => (ROOT_PC[root]! + iv) % 12),
  };
}

export interface ChordShape {
  name: string;
  pcs: number[];
  /** índice 0 = corda 6 (grave) … 5 = corda 1 (aguda); null = corda sem nota no período */
  frets: (number | null)[];
  baseFret: number;
  barre: { fret: number; from: number; to: number } | null; // índices 0..5 (cordas 6..1)
  notesUsed: number;
}

/** Infere a digitação do acorde pelas notas transcritas no compasso (corda/casa do Viterbi). */
export function inferChordShape(name: string, notes: TranscriptNote[], start: number, end: number): ChordShape | null {
  const parsed = parseChord(name);
  if (!parsed) return null;
  const pcs = new Set(parsed.pcs);
  const winNotes = notes.filter(
    (n) => n.string != null && n.fret != null && n.startTime >= start - 0.06 && n.startTime < end + 0.06 && pcs.has(n.midiNote % 12),
  );
  if (!winNotes.length) return null;
  // peso por (corda, casa): soma do sustain; empate fica com a casa mais baixa
  const weight = new Map<string, number>();
  for (const n of winNotes) {
    const k = `${n.string}:${n.fret}`;
    weight.set(k, (weight.get(k) ?? 0) + Math.max(0.1, n.endTime - n.startTime));
  }
  const bestPerString = new Map<number, { fret: number; w: number }>();
  for (const [k, w] of weight) {
    const [sStr, fStr] = k.split(':');
    const s = Number(sStr);
    const fret = Number(fStr);
    if (fret < 0 || fret > 22) continue;
    const cur = bestPerString.get(s);
    if (!cur || w > cur.w + 1e-9 || (Math.abs(w - cur.w) <= 1e-9 && fret < cur.fret)) {
      bestPerString.set(s, { fret, w });
    }
  }
  if (!bestPerString.size) return null;
  // array: índice 0 = corda 6 … índice 5 = corda 1 (string do modelo: 1 = aguda)
  const frets: (number | null)[] = [null, null, null, null, null, null];
  for (const [s, v] of bestPerString) {
    if (s < 1 || s > 6) continue;
    frets[6 - s] = v.fret;
  }
  const positives = frets.filter((f): f is number => f != null && f > 0);
  if (!positives.length) return null;
  const minP = Math.min(...positives);
  const maxP = Math.max(...positives);
  let base = minP <= 2 ? 1 : minP;
  if (maxP - base > 4) {
    // digitação espalhada demais para uma caixa de 5 casas: mantém as casas mais graves
    for (let i = 0; i < frets.length; i++) {
      const f = frets[i];
      if (f != null && f > 0 && (f < base || f > base + 4)) frets[i] = null;
    }
  }
  const kept = frets.filter((f): f is number => f != null && f > 0);
  if (!kept.length) return null;
  base = Math.min(...kept) <= 2 ? 1 : Math.min(...kept);
  // pestana: >=3 cordas na mesma casa cobrindo >=3 posições de corda
  let barre: ChordShape['barre'] = null;
  const byFret = new Map<number, number[]>();
  frets.forEach((f, idx) => {
    if (f != null && f > 0) {
      const arr = byFret.get(f) ?? [];
      arr.push(idx);
      byFret.set(f, arr);
    }
  });
  for (const [fret, idxs] of byFret) {
    if (idxs.length >= 3) {
      const from = Math.min(...idxs);
      const to = Math.max(...idxs);
      if (to - from >= 2) {
        barre = { fret, from, to };
        break;
      }
    }
  }
  return {
    name,
    pcs: parsed.pcs,
    frets,
    baseFret: base,
    barre,
    notesUsed: winNotes.length,
  };
}
