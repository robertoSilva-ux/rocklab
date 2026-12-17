// Modelo de tempo da tablatura (F3.2): liga o relógio do áudio (s) à grade de 16avos do
// tab.alphatex/tab.json e às notas da transcrição (com endTime/confidence).
// Funções puras (sem React/AlphaTab) — dá para testar com node e raciocinar sobre o tempo.
import type { TabData, TabJson, TranscriptNote } from '../api';

export interface PlayNote {
  slot: number;
  bar: number;
  string: number; // 1 = corda mais aguda (convenção alphaTab)
  fret: number;
  midi: number;
  start: number; // s (tempo quantizado à grade)
  end: number; // s (sustain vindo do events.json)
  confidence: number;
}

export interface Attack {
  slot: number;
  time: number;
  notes: PlayNote[];
}

export interface TabTimeline {
  tab: TabJson;
  totalSlots: number;
  slotsPerBar: number;
  subdivision: number;
  slotTimes: number[]; // tempo (s) do início de cada slot; monotônico
  attacks: Attack[]; // ataques com notas, ordenados por slot
  attackTimes: number[];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function slotTime(tab: TabJson, beats: number[], gIdx: number): number {
  const sub = tab.subdivision || 4;
  const step = tab.stepSeconds > 0 ? tab.stepSeconds : 60 / Math.max(30, tab.bpm || 110) / sub;
  if (beats && beats.length >= 2) {
    const beatIdx = Math.floor(gIdx / sub);
    const subIdx = gIdx % sub;
    if (beatIdx + 1 < beats.length) {
      const a = beats[beatIdx]!;
      const b = beats[beatIdx + 1]!;
      return a + ((b - a) * subIdx) / sub;
    }
    // além do último beat: extrapola com o último intervalo
    const n = beats.length;
    const dur = beats[n - 1]! - beats[n - 2]!;
    const extra = (beatIdx - (n - 1)) * dur;
    return beats[n - 1]! + extra + (dur * subIdx) / sub;
  }
  const base = beats && beats.length === 1 ? beats[0]! : 0;
  return base + gIdx * step;
}

export function buildTimeline(data: TabData, transcriptNotes: TranscriptNote[], beats: number[]): TabTimeline {
  const tab = data.tab;
  const sub = tab.subdivision || 4;
  const bpb = tab.beatsPerBar || 4;
  const slotsPerBar = bpb * sub;
  const totalSlots = Math.max(1, (tab.bars || 0) * slotsPerBar);
  const skip = Math.max(0, tab.barOffsetBeats || 0) * sub; // arrange deslocou a grade (F2.5)
  const slotTimes: number[] = new Array(totalSlots);
  for (let s = 0; s < totalSlots; s++) slotTimes[s] = slotTime(tab, beats, s + skip);

  // endTime/confidence mais completos vêm da transcrição (NoteEvent); tab.notes só tem o ataque.
  const tol = Math.max(0.08, tab.stepSeconds || 0.125);
  const tIndex = transcriptNotes.map((n) => ({ n, key: `${n.string}:${n.fret}` }));
  const findEnd = (string: number, fret: number, start: number): { end: number; confidence: number } => {
    const key = `${string}:${fret}`;
    let best: TranscriptNote | null = null;
    let bestD = tol;
    for (const it of tIndex) {
      if (it.key !== key) continue;
      const d = Math.abs(it.n.startTime - start);
      if (d <= bestD) {
        bestD = d;
        best = it.n;
      }
    }
    if (best) {
      return {
        end: Math.max(best.endTime, start + 0.06),
        confidence: best.confidence ?? 0.8,
      };
    }
    return { end: start + Math.min(0.25, tab.stepSeconds || 0.2), confidence: 0.8 };
  };

  const bySlot = new Map<number, PlayNote[]>();
  for (const tn of tab.notes) {
    const slot = clamp(tn.slot, 0, totalSlots - 1);
    const start = slotTimes[slot]!;
    const meta = findEnd(tn.string, tn.fret, tn.startTime);
    const pn: PlayNote = {
      slot,
      bar: Math.floor(slot / slotsPerBar),
      string: tn.string,
      fret: tn.fret,
      midi: tn.midiNote,
      start,
      end: meta.end,
      confidence: tn.confidence ?? meta.confidence,
    };
    const list = bySlot.get(slot);
    if (list) list.push(pn);
    else bySlot.set(slot, [pn]);
  }
  const attackSlots = [...bySlot.keys()].sort((a, b) => a - b);
  const attacks: Attack[] = attackSlots.map((slot) => ({
    slot,
    time: slotTimes[slot]!,
    notes: bySlot.get(slot)!.sort((a, b) => a.string - b.string),
  }));
  return {
    tab,
    totalSlots,
    slotsPerBar,
    subdivision: sub,
    slotTimes,
    attacks,
    attackTimes: attacks.map((a) => a.time),
  };
}

/** último índice i com arr[i] <= x (ou -1). Busca binária. */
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

/** Posição contínua (em slots, fracionária) correspondente ao tempo t (s). */
export function slotPosAt(tl: TabTimeline, t: number): number {
  const st = tl.slotTimes;
  const n = st.length;
  if (t <= st[0]!) return 0;
  const i = Math.max(0, upperIndex(st, t));
  const t0 = st[i]!;
  const t1 = i + 1 < n ? st[i + 1]! : t0 + (tl.tab.stepSeconds || 0.2);
  const frac = t1 > t0 ? clamp((t - t0) / (t1 - t0), 0, 1) : 0;
  return i + frac;
}

/** Inversa de slotPosAt: tempo (s) de uma posição contínua de slots. */
export function timeAtSlotPos(tl: TabTimeline, p: number): number {
  const st = tl.slotTimes;
  const n = st.length;
  const pc = clamp(p, 0, n);
  const i = Math.min(n - 1, Math.floor(pc));
  const frac = pc - Math.floor(pc);
  const t0 = st[i]!;
  const t1 = i + 1 < n ? st[i + 1]! : t0 + (tl.tab.stepSeconds || 0.2);
  return t0 + (t1 - t0) * (i === n - 1 ? 0 : frac);
}

export interface ActiveState {
  attack: Attack | null;
  notes: PlayNote[];
  bar: number;
  slot: number;
  solo: boolean;
}

/** Notas soando em t (ataque mais recente cujo sustain ainda não acabou). */
export function stateAt(tl: TabTimeline, t: number, chordBars?: Set<number>): ActiveState {
  const idx = upperIndex(tl.attackTimes, t + 0.03);
  const attack = idx >= 0 ? tl.attacks[idx]! : null;
  const notes = attack ? attack.notes.filter((n) => t <= n.end + 0.08) : [];
  const slot = Math.max(0, upperIndex(tl.slotTimes, t));
  const bar = Math.floor(slot / tl.slotsPerBar);
  const solo = chordBars ? !chordBars.has(bar) : false;
  return { attack, notes, bar, slot, solo };
}

/** 0..1 de opacidade a partir da confidence heurística (0,2..0,8). */
export function confOpacity(conf: number): number {
  return clamp(0.35 + 0.8 * conf, 0.35, 1);
}

export const TUNING_LABELS: Record<string, string[]> = {
  // índice 0 = corda mais grave (6) → 5 = mais aguda (1)
  EADGBE: ['E2', 'A2', 'D3', 'G3', 'B3', 'E4'],
  HALF_DOWN: ['Eb2', 'Ab2', 'Db3', 'Gb3', 'Bb3', 'Eb4'],
  DROP_D: ['D2', 'A2', 'D3', 'G3', 'B3', 'E4'],
};
