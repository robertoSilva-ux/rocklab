// F4.1/F4.2 — Editor humano: tablatura (notas em grade de 16avos, com desfazer/refazer, audição
// da nota e histórico de versões) e cifra & letra (linhas da letra com tempos/offset/dividir/juntar
// + revisões restauráveis, acordes com criar/editar/apagar).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NavProps } from '../App';
import { api, fmtDuration, type LyricLine, type SongDetail, type TranscriptChord, type TranscriptNote } from '../api';

interface EditableNote {
  startTime: number;
  endTime: number;
  midiNote: number;
  velocity: number | null;
  confidence: number | null;
  string: number;
  fret: number;
  technique: string | null;
}

interface TrVersion {
  id: string;
  version: number;
  parentId: string | null;
  engine: string;
  engineVersion: string | null;
  model: string | null;
  tuning: string;
  capo: number;
  edited: boolean;
  notesCount: number;
  chordsCount: number;
  current: boolean;
  createdAt: string;
}

interface LyricDraft {
  seq: number;
  startTime: number;
  endTime: number;
  text: string;
}

const r4 = (v: number) => Math.round(v * 10000) / 10000;
const TUNINGS: Record<string, number[]> = {
  EADGBE: [40, 45, 50, 55, 59, 64],
  HALF_DOWN: [39, 44, 49, 54, 58, 63],
  DROP_D: [38, 45, 50, 55, 59, 64],
};
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const midiName = (m: number) => `${NOTE_NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
const TECHNIQUES = ['', 'bend', 'slide', 'hammer-on', 'pull-off', 'ghost'];

function computeSlotTimes(beats: number[], bpm: number | null, tEnd: number, barOffsetBeats: number): { times: number[]; step: number; perBar: number } {
  const sub = 4;
  const times: number[] = [];
  const steps: number[] = [];
  if (beats.length >= 2) {
    for (let i = 0; i + 1 < beats.length; i++) {
      const a = beats[i]!;
      const b = beats[i + 1]!;
      const step = (b - a) / sub;
      if (step <= 0) continue;
      for (let k = 0; k < sub; k++) times.push(r4(a + k * step));
      steps.push(step);
    }
    if (beats.length) times.push(r4(beats[beats.length - 1]!));
  } else {
    const b = bpm && bpm > 0 ? bpm : 110;
    const step = 60 / b / sub;
    for (let t = 0; t < Math.max(tEnd, step); t += step) {
      times.push(r4(t));
      steps.push(step);
    }
  }
  const sorted = steps.slice().sort((a, b) => a - b);
  const step = sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0.125;
  let out = times;
  if (barOffsetBeats > 0) out = times.slice(barOffsetBeats * sub);
  return { times: out, step, perBar: 16 };
}

function tuningFor(tr: { tuning: string; capo: number }): { open: number[]; capo: number } {
  return { open: TUNINGS[tr.tuning] ?? TUNINGS['EADGBE']!, capo: tr.capo ?? 0 };
}

/** melhor dedilhado local para uma altura (custo: casa + distância aos vizinhos) */
function pickFingering(midi: number, open: number[], capo: number, neighbors: Array<{ string: number; fret: number }>): { string: number; fret: number } | null {
  let best: { string: number; fret: number; cost: number } | null = null;
  for (let s = 0; s < 6; s++) {
    const fret = midi - (open[s]! + capo);
    if (fret < 0 || fret > 22) continue;
    const strNum = 6 - s;
    let cost = 0.35 * fret + (fret === 0 ? -0.4 : 0);
    for (const nb of neighbors) {
      cost += 0.55 * Math.abs(fret - nb.fret) + 0.7 * Math.abs(strNum - nb.string);
    }
    if (!best || cost < best.cost) best = { string: strNum, fret, cost };
  }
  return best ? { string: best.string, fret: best.fret } : null;
}

// audição da nota (oscilador em Web Audio — serve para "ouvir a diferença" ao corrigir a altura)
let auditionCtx: AudioContext | null = null;
async function auditionMidi(midi: number): Promise<{ midi: number; freq: number; rms: number }> {
  if (!auditionCtx) auditionCtx = new AudioContext();
  const ctx = auditionCtx;
  await ctx.resume();
  const freq = 440 * Math.pow(2, (midi - 69) / 12);
  const osc = ctx.createOscillator();
  osc.type = 'triangle';
  osc.frequency.value = freq;
  const g = ctx.createGain();
  const an = ctx.createAnalyser();
  an.fftSize = 2048;
  g.connect(an);
  an.connect(ctx.destination);
  osc.connect(g);
  const t0 = ctx.currentTime;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(0.32, t0 + 0.015);
  g.gain.setValueAtTime(0.32, t0 + 0.28);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.5);
  osc.start(t0);
  osc.stop(t0 + 0.55);
  await new Promise((r) => window.setTimeout(r, 140));
  const buf = new Float32Array(an.fftSize);
  an.getFloatTimeDomainData(buf);
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i]! * buf[i]!;
  return { midi, freq, rms: Math.sqrt(s / buf.length) };
}

export function EditPage({ id, navigate }: NavProps & { id: string }) {
  const [song, setSong] = useState<SongDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [tabKind, setTabKind] = useState<'tab' | 'cifra'>('tab');
  const [barOffset, setBarOffset] = useState(0);
  const [bar, setBar] = useState(0);
  const [notes, setNotes] = useState<EditableNote[]>([]);
  const [selected, setSelected] = useState<number>(-1);
  const [dirty, setDirty] = useState(false);
  const [versions, setVersions] = useState<TrVersion[]>([]);
  const [saving, setSaving] = useState(false);
  const [insertFret, setInsertFret] = useState(0);
  const [pendingCell, setPendingCell] = useState<{ bar: number; slot: number; string: number } | null>(null);
  const [lines, setLines] = useState<LyricDraft[]>([]);
  const [lyricsDirty, setLyricsDirty] = useState(false);
  const [revisions, setRevisions] = useState<Array<{ version: number; note: string | null; linesCount: number; preview: string[]; createdAt: string }>>([]);
  const [lyricsMsg, setLyricsMsg] = useState<string | null>(null);
  const [chordEdits, setChordEdits] = useState<Record<string, { chordName: string; startTime: string; endTime: string }>>({});
  const [newChord, setNewChord] = useState({ startTime: '', chordName: '', endTime: '' });
  const [chordMsg, setChordMsg] = useState<string | null>(null);
  const [auditionInfo, setAuditionInfo] = useState<string | null>(null);
  const undoRef = useRef<string[]>([]);
  const redoRef = useRef<string[]>([]);
  const [undoDepth, setUndoDepth] = useState(0);

  const tr = song?.transcription ?? null;
  const grid = useMemo(() => {
    if (!song || !tr) return null;
    const tEnd = tr.notes.length ? Math.max(...tr.notes.map((n) => n.endTime)) + 1 : 10;
    return computeSlotTimes(tr.beats ?? [], tr.bpm, tEnd, barOffset);
  }, [song, tr, barOffset]);

  const initNotes = useCallback(
    (d: SongDetail, open: number[], capo: number) => {
      const notesIn = d.transcription?.notes ?? [];
      const out: EditableNote[] = notesIn.map((n) => {
        if (n.string != null && n.fret != null) {
          return {
            startTime: n.startTime,
            endTime: n.endTime,
            midiNote: n.midiNote,
            velocity: n.velocity,
            confidence: n.confidence,
            string: n.string,
            fret: n.fret,
            technique: n.technique,
          };
        }
        const f = pickFingering(n.midiNote, open, capo, []) ?? { string: 6, fret: 0 };
        return {
          startTime: n.startTime,
          endTime: n.endTime,
          midiNote: n.midiNote,
          velocity: n.velocity,
          confidence: n.confidence,
          string: f.string,
          fret: f.fret,
          technique: n.technique,
        };
      });
      return out;
    },
    [],
  );

  const refreshLists = useCallback(async () => {
    try {
      const [list, revs] = await Promise.all([api.listTranscriptions(id), api.listLyricRevisions(id)]);
      setVersions(list.transcriptions);
      setRevisions(revs.revisions);
    } catch {
      /* listas são auxiliares */
    }
  }, [id]);

  const loadAll = useCallback(
    async (reloadNotes = true, whichVersion?: number) => {
      try {
        const d = await api.getSong(id);
        setSong(d);
        setError(null);
        let tabOffset = 0;
        try {
          const tabData = await api.getTab(id);
          tabOffset = tabData.tab.barOffsetBeats ?? 0;
        } catch {
          /* sem tab ainda */
        }
        setBarOffset(tabOffset);
        if (reloadNotes && d.transcription) {
          const { open, capo } = tuningFor(d.transcription);
          const ns = initNotes(d, open, capo);
          setNotes(ns);
          setDirty(false);
          undoRef.current = [];
          redoRef.current = [];
          setUndoDepth(0);
          setSelected(ns.length ? 0 : -1);
          setBar(whichVersion != null || d.transcription ? Math.max(0, Math.min(Math.floor((ns[0]?.startTime ?? 0) / Math.max(0.1, ns[0] ? ns[0].startTime + 1 : 1)), 9999)) : 0);
          setBar(0);
        }
        setLines((d.lyrics ?? []).map((l) => ({ seq: l.seq, startTime: l.startTime, endTime: l.endTime, text: l.text })));
        setLyricsDirty(false);
        setChordEdits({});
        await refreshLists();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [id, initNotes, refreshLists],
  );

  useEffect(() => {
    void loadAll(true);
  }, [loadAll]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(t);
  }, [toast]);

  // ------------------------------------------------ tablatura: utilidades
  const slotOfTime = useCallback(
    (t: number): number => {
      const times = grid?.times ?? [];
      if (!times.length) return 0;
      let lo = 0;
      let hi = times.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (times[mid]! < t) lo = mid + 1;
        else hi = mid;
      }
      const cand = [Math.max(0, lo - 1), lo].filter((j) => j >= 0 && j < times.length);
      let best = cand[0]!;
      for (const j of cand) if (Math.abs(times[j]! - t) < Math.abs(times[best]! - t)) best = j;
      return best;
    },
    [grid],
  );

  const pushUndo = useCallback(
    (current: EditableNote[]) => {
      undoRef.current.push(JSON.stringify(current));
      if (undoRef.current.length > 100) undoRef.current.shift();
      redoRef.current = [];
      setUndoDepth(undoRef.current.length);
    },
    [],
  );

  // (updater puro: nada de efeitos colaterais dentro de setState — o StrictMode executa o updater 2×)
  const mutate = useCallback(
    (fn: (draft: EditableNote[]) => void, nextSelected?: number) => {
      const draft = notes.map((n) => ({ ...n }));
      fn(draft);
      pushUndo(notes);
      setNotes(draft);
      setDirty(true);
      if (nextSelected !== undefined) setSelected(nextSelected);
    },
    [notes, pushUndo],
  );

  const neighborsOf = (arr: EditableNote[], idx: number): Array<{ string: number; fret: number }> => {
    const cur = arr[idx]!;
    const out: Array<{ string: number; fret: number }> = [];
    for (let j = idx - 1; j >= 0 && out.length < 2; j--) if (arr[j]!.startTime < cur.startTime - 0.01 || Math.abs(arr[j]!.startTime - cur.startTime) > 0.05) out.push({ string: arr[j]!.string, fret: arr[j]!.fret });
    for (let j = idx + 1; j < arr.length && out.length < 4; j++) if (Math.abs(arr[j]!.startTime - cur.startTime) > 0.05) out.push({ string: arr[j]!.string, fret: arr[j]!.fret });
    return out;
  };

  const applyPitchChange = useCallback(
    (delta: number) => {
      if (selected < 0 || !notes[selected] || !tr || !grid) return;
      mutate((draft) => {
        const n = draft[selected]!;
        const newMidi = Math.max(0, Math.min(127, n.midiNote + delta));
        const { open, capo } = tuningFor(tr);
        const f = pickFingering(newMidi, open, capo, neighborsOf(draft, selected));
        if (!f) return;
        n.midiNote = newMidi;
        n.string = f.string;
        n.fret = f.fret;
      });
    },
    [selected, notes, tr, grid, mutate],
  );

  const setNoteString = useCallback(
    (s: number) => {
      if (selected < 0 || !notes[selected] || !tr) return;
      mutate((draft) => {
        const n = draft[selected]!;
        const { open, capo } = tuningFor(tr);
        n.string = Math.max(1, Math.min(6, s));
        n.midiNote = Math.max(0, Math.min(127, open[6 - n.string]! + capo + n.fret));
      });
    },
    [selected, notes, tr, mutate],
  );

  const setNoteFret = useCallback(
    (f: number) => {
      if (selected < 0 || !notes[selected] || !tr) return;
      mutate((draft) => {
        const n = draft[selected]!;
        const { open, capo } = tuningFor(tr);
        n.fret = Math.max(0, Math.min(22, Math.round(f)));
        n.midiNote = Math.max(0, Math.min(127, open[6 - n.string]! + capo + n.fret));
      });
    },
    [selected, notes, tr, mutate],
  );

  const moveNoteSlot = useCallback(
    (delta: number) => {
      if (selected < 0 || !notes[selected] || !grid || !grid.times.length) return;
      mutate((draft) => {
        const n = draft[selected]!;
        const dur = Math.max(0.05, n.endTime - n.startTime);
        const cur = slotOfTime(n.startTime);
        const target = Math.max(0, Math.min(grid.times.length - 1, cur + delta));
        const t = grid.times[target]!;
        const collision = draft.some((o, j) => j !== selected && o.string === n.string && Math.abs(o.startTime - t) < grid.step * 0.4);
        if (collision) return;
        n.startTime = t;
        n.endTime = Math.max(t + grid.step * 0.25, t + dur);
      });
    },
    [selected, notes, grid, slotOfTime, mutate],
  );

  const changeDurationSlots = useCallback(
    (delta: number) => {
      if (selected < 0 || !notes[selected] || !grid) return;
      mutate((draft) => {
        const n = draft[selected]!;
        const curSlots = Math.max(1, Math.round((n.endTime - n.startTime) / grid.step));
        const next = Math.max(1, Math.min(16, curSlots + delta));
        n.endTime = n.startTime + next * grid.step;
      });
    },
    [selected, notes, grid, mutate],
  );

  const setNoteTechnique = useCallback(
    (t: string) => {
      if (selected < 0 || !notes[selected]) return;
      mutate((draft) => {
        draft[selected]!.technique = t ? t : null;
      });
    },
    [selected, notes, mutate],
  );

  const removeNote = useCallback(() => {
    if (selected < 0 || !notes[selected]) return;
    mutate((draft) => {
      draft.splice(selected, 1);
    }, Math.max(0, selected - 1));
  }, [selected, notes, mutate]);

  const insertNote = useCallback(
    (barIdx: number, slotInBar: number, string: number, fret: number) => {
      if (!grid || !tr || !grid.times.length) return;
      const slot = Math.max(0, Math.min(grid.times.length - 1, barIdx * grid.perBar + slotInBar));
      const t = grid.times[slot]!;
      const { open, capo } = tuningFor(tr);
      const s = Math.max(1, Math.min(6, string));
      const f = Math.max(0, Math.min(22, Math.round(fret)));
      mutate((draft) => {
        const exists = draft.findIndex((o) => o.string === s && Math.abs(o.startTime - t) < grid.step * 0.4);
        if (exists >= 0) draft.splice(exists, 1);
        draft.push({
          startTime: t,
          endTime: t + grid.step,
          midiNote: Math.max(0, Math.min(127, open[6 - s]! + capo + f)),
          velocity: null,
          confidence: null,
          string: s,
          fret: f,
          technique: null,
        });
      });
    },
    [grid, tr, mutate],
  );

  const undo = useCallback(() => {
    const prev = undoRef.current.pop();
    if (prev == null) return;
    redoRef.current.push(JSON.stringify(notes));
    setNotes(JSON.parse(prev));
    setUndoDepth(undoRef.current.length);
    setDirty(true);
  }, [notes]);

  const redo = useCallback(() => {
    const next = redoRef.current.pop();
    if (next == null) return;
    undoRef.current.push(JSON.stringify(notes));
    setNotes(JSON.parse(next));
    setUndoDepth(undoRef.current.length);
    setDirty(true);
  }, [notes]);

  const audition = useCallback(async (midi?: number) => {
    const idx = selected;
    const m = midi ?? (idx >= 0 ? notes[idx]?.midiNote : undefined);
    if (m == null) return null;
    const r = await auditionMidi(m);
    setAuditionInfo(`${midiName(r.midi)} (MIDI ${r.midi}) · ${r.freq.toFixed(1)} Hz · RMS ${r.rms.toFixed(3)}`);
    return r;
  }, [selected, notes]);

  const saveTab = useCallback(async () => {
    if (!song || !tr) return null;
    setSaving(true);
    try {
      const payload = notes
        .slice()
        .sort((a, b) => a.startTime - b.startTime || b.string - a.string)
        .map((n) => ({
          startTime: n.startTime,
          endTime: n.endTime,
          midiNote: n.midiNote,
          velocity: n.velocity,
          confidence: n.confidence,
          string: n.string,
          fret: n.fret,
          technique: n.technique,
        }));
      const res = await api.saveTab(id, tr.version, payload as Array<Omit<TranscriptNote, 'source'>>);
      setSong(res.detail);
      setDirty(false);
      setToast(`Nova versão v${res.version} salva (anterior v${res.previousVersion} continua no histórico).`);
      await refreshLists();
      return res;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setSaving(false);
    }
  }, [song, tr, notes, id, refreshLists]);

  const activateVersion = useCallback(
    async (v: number) => {
      try {
        const res = await api.activateTranscription(id, v);
        setSong(res.detail);
        await loadAll(true);
        setToast(`Versão v${v} ativada — o player e as exportações passam a usá-la.`);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [id, loadAll],
  );

  // ------------------------------------------------ letra & acordes
  const saveLyrics = useCallback(async () => {
    try {
      const res = await api.saveLyrics(
        id,
        lines.map((l) => ({ seq: l.seq, startTime: l.startTime, endTime: l.endTime, text: l.text })),
        'edição no editor',
      );
      setLyricsDirty(false);
      setLyricsMsg(`Letra salva · revisão v${res.revision} (as anteriores ficam em Revisões).`);
      setSong((s) => (s ? { ...s, lyrics: res.lyrics as LyricLine[] } : s));
      await refreshLists();
      return res;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, [id, lines, refreshLists]);

  const restoreRevision = useCallback(
    async (v: number) => {
      try {
        const res = await api.restoreLyricRevision(id, v);
        setLines(res.lyrics.map((l) => ({ seq: l.seq, startTime: l.startTime, endTime: l.endTime, text: l.text })));
        setLyricsDirty(false);
        setLyricsMsg(`Restaurado de v${v} → salvo como revisão v${res.revision}.`);
        setSong((s) => (s ? { ...s, lyrics: res.lyrics } : s));
        await refreshLists();
        return res;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return null;
      }
    },
    [id, refreshLists],
  );

  const reloadSong = useCallback(async () => {
    const d = await api.getSong(id);
    setSong(d);
  }, [id]);

  const applyChordEdit = useCallback(
    async (c: TranscriptChord) => {
      if (!c.id) return;
      const e = chordEdits[c.id];
      if (!e) return;
      try {
        await api.patchChord(c.id, {
          chordName: e.chordName.trim() || c.chordName,
          startTime: Number(e.startTime),
          endTime: Number(e.endTime),
        });
        setChordMsg(`Acorde ${e.chordName} salvo (${Number(e.startTime).toFixed(2)} s) — já vale na aba Cifra e nas exportações.`);
        setChordEdits((prev) => {
          const cp = { ...prev };
          delete cp[c.id!];
          return cp;
        });
        await reloadSong();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [chordEdits, id, reloadSong],
  );

  const addChord = useCallback(async () => {
    const st = Number(newChord.startTime);
    const name = newChord.chordName.trim();
    if (!Number.isFinite(st) || st < 0 || !name) {
      setChordMsg('informe tempo (s) e nome do acorde (ex.: Am, F#m7)');
      return;
    }
    try {
      const body: { startTime: number; chordName: string; endTime?: number } = { startTime: st, chordName: name };
      if (newChord.endTime.trim() && Number.isFinite(Number(newChord.endTime))) body.endTime = Number(newChord.endTime);
      const res = await api.createChord(id, body);
      setNewChord({ startTime: '', chordName: '', endTime: '' });
      setChordMsg(`Acorde ${res.chord.chordName} criado no compasso ${res.chord.measure} (${res.chord.startTime.toFixed(2)} s).`);
      await reloadSong();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [id, newChord, reloadSong]);

  const deleteChord = useCallback(
    async (chordId: string) => {
      try {
        await api.deleteChord(chordId);
        setChordMsg('Acorde removido.');
        await reloadSong();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [id, reloadSong],
  );

  // atalhos: Ctrl+Z / Ctrl+Shift+Z
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  // helpers para verificação/DOM externo
  useEffect(() => {
    (window as any).rocklabEditor = {
      getState: () => ({
        version: tr?.version ?? null,
        tabKind,
        bar,
        selected,
        dirty,
        notesCount: notes.length,
        selectedNote: selected >= 0 ? notes[selected] ?? null : null,
        undoDepth,
        lyricsDirty,
        linesCount: lines.length,
        chordsCount: tr?.chords.length ?? 0,
        auditionInfo,
      }),
      notes: () => notes,
      select: (i: number) => setSelected(i),
      selectCell: (string: number, barIdx: number, slot: number) => {
        if (!grid) return -1;
        const t = grid.times[barIdx * grid.perBar + slot];
        if (t == null) return -1;
        const idx = notes.findIndex((n) => n.string === string && Math.abs(n.startTime - t) < grid.step * 0.45);
        if (idx >= 0) {
          setSelected(idx);
          setPendingCell(null);
        } else setPendingCell({ bar: barIdx, slot, string });
        return idx;
      },
      moveSlot: (d: number) => moveNoteSlot(d),
      pitch: (d: number) => applyPitchChange(d),
      setFret: (f: number) => setNoteFret(f),
      setString: (s: number) => setNoteString(s),
      tech: (t: string) => setNoteTechnique(t),
      remove: () => removeNote(),
      insert: (barIdx: number, slot: number, string: number, fret: number) => insertNote(barIdx, slot, string, fret),
      undo: () => undo(),
      redo: () => redo(),
      audition: (midi?: number) => audition(midi),
      save: () => saveTab(),
      activate: (v: number) => activateVersion(v),
      setTab: (k: 'tab' | 'cifra') => setTabKind(k),
      editLine: (i: number, patch: Partial<LyricDraft>) =>
        setLines((prev) => prev.map((l, j) => (j === i ? { ...l, ...patch } : l))),
      saveLyrics: () => saveLyrics(),
      restoreLyric: (v: number) => restoreRevision(v),
      lines: () => lines,
      reviseChord: (chordId: string, patch: Partial<{ chordName: string; startTime: string; endTime: string }>) => {
        const c = tr?.chords.find((x) => x.id === chordId);
        if (!c) return;
        setChordEdits((prev) => {
          const base = { chordName: c.chordName, startTime: c.startTime.toFixed(2), endTime: c.endTime.toFixed(2) };
          return { ...prev, [chordId]: { ...base, ...(prev[chordId] ?? {}), ...patch } };
        });
      },
      applyChord: (chordId: string) => {
        const c = tr?.chords.find((x) => x.id === chordId);
        if (c) return applyChordEdit(c);
      },
      addChord: (body: { startTime: string; chordName: string; endTime?: string }) => {
        setNewChord({ startTime: body.startTime, chordName: body.chordName, endTime: body.endTime ?? '' });
      },
      submitChord: async () => {
        const st = Number(newChord.startTime);
        const name = newChord.chordName.trim();
        if (!Number.isFinite(st) || !name) return null;
        const b: { startTime: number; chordName: string; endTime?: number } = { startTime: st, chordName: name };
        if (newChord.endTime.trim()) b.endTime = Number(newChord.endTime);
        const res = await api.createChord(id, b);
        await reloadSong();
        return res;
      },
      deleteChord: (chordId: string) => deleteChord(chordId),
    };
    return () => {
      delete (window as any).rocklabEditor;
    };
  });

  if (!song || !tr || !grid) {
    return (
      <section>
        <a className="back" href={`/songs/${id}`} onClick={(e) => { e.preventDefault(); navigate(`/songs/${id}`); }}>
          ← Ficha da música
        </a>
        {error ? <div className="banner error">{error}</div> : <p className="muted">Carregando editor…</p>}
      </section>
    );
  }

  const sel = selected >= 0 ? notes[selected] ?? null : null;
  const barsTotal = Math.max(1, Math.ceil(grid.times.length / grid.perBar));
  const totalBars = Math.max(barsTotal, ...notes.map((n) => Math.floor(slotOfTime(n.startTime) / grid.perBar) + 1));
  const barStart = bar * grid.perBar;
  const cellNotes = new Map<string, Array<{ idx: number; note: EditableNote }>>();
  notes.forEach((n, idx) => {
    const slot = slotOfTime(n.startTime);
    if (slot >= barStart && slot < barStart + grid.perBar) {
      const k = `${n.string}:${slot - barStart}`;
      const arr = cellNotes.get(k) ?? [];
      arr.push({ idx, note: n });
      cellNotes.set(k, arr);
    }
  });
  const selDurSlots = sel ? Math.max(1, Math.round((sel.endTime - sel.startTime) / grid.step)) : 1;

  return (
    <section className="edit-page">
      <a className="back" href={`/songs/${id}`} onClick={(e) => { e.preventDefault(); navigate(`/songs/${id}`); }}>
        ← Ficha da música
      </a>
      <header className="song-head">
        <h1>
          ✎ Editor — {song.title}
        </h1>
        <div className="song-meta">
          <span>
            versão corrente: <b>v{tr.version}</b>
          </span>
          <span>·</span>
          <span>{notes.length} notas</span>
          <span>·</span>
          <span>{tr.chords.length} acordes</span>
          <span>·</span>
          <span>{song.lyrics.length} linhas de letra</span>
          <span>·</span>
          <button className="btn" type="button" onClick={() => navigate(`/songs/${id}/player`)}>
            ▶ Player
          </button>
        </div>
      </header>
      {error && <div className="banner error">{error}</div>}
      {toast && <div className="banner ok">{toast}</div>}
      <div className="tabbar edit-tabbar">
        <button className={`tab-btn ${tabKind === 'tab' ? 'active' : ''}`} type="button" onClick={() => setTabKind('tab')}>
          Tablatura
        </button>
        <button className={`tab-btn ${tabKind === 'cifra' ? 'active' : ''}`} type="button" onClick={() => setTabKind('cifra')}>
          Cifra &amp; Letra
        </button>
      </div>

      {tabKind === 'tab' ? (
        <div className="tab-pane edit-tab">
          <div className="edit-toolbar">
            <div className="bar-nav">
              <button className="btn" type="button" onClick={() => setBar((b) => Math.max(0, b - 1))} disabled={bar <= 0}>
                ‹ compasso
              </button>
              <span className="mono small">
                compasso {bar + 1} / {totalBars}
              </span>
              <button className="btn" type="button" onClick={() => setBar((b) => Math.min(totalBars - 1, b + 1))} disabled={bar >= totalBars - 1}>
                compasso ›
              </button>
              <input
                type="number"
                min={1}
                max={totalBars}
                value={bar + 1}
                onChange={(e) => setBar(Math.max(0, Math.min(totalBars - 1, Number(e.target.value) - 1)))}
                className="num-input"
                title="ir para compasso"
              />
            </div>
            <div className="edit-actions">
              <button className="btn" type="button" onClick={undo} disabled={undoDepth === 0} title="Ctrl+Z">
                ↶ desfazer ({undoDepth})
              </button>
              <button className="btn" type="button" onClick={redo} disabled={!redoRef.current.length}>
                ↷ refazer
              </button>
              <button className="btn primary" type="button" disabled={!dirty || saving} onClick={() => void saveTab()}>
                {saving ? 'salvando…' : dirty ? 'Salvar nova versão' : 'Versão salva'}
              </button>
            </div>
          </div>

          <div className="card edit-grid-card">
            <div className="grid-scroll">
              <table className="fret-grid mono">
                <thead>
                  <tr>
                    <th className="str-label">corda</th>
                    {Array.from({ length: grid.perBar }).map((_, s) => (
                      <th key={s} className={s % 4 === 0 ? 'beat-mark' : ''}>
                        {s + 1}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[1, 2, 3, 4, 5, 6].map((str) => (
                    <tr key={str}>
                      <th className="str-label">c{str}</th>
                      {Array.from({ length: grid.perBar }).map((_, slot) => {
                        const cell = cellNotes.get(`${str}:${slot}`);
                        const isPending = pendingCell && pendingCell.bar === bar && pendingCell.slot === slot && pendingCell.string === str;
                        const isSel = cell?.some((c) => c.idx === selected);
                        return (
                          <td key={slot} className={`grid-cell ${cell ? 'has-note' : ''} ${isSel ? 'sel' : ''} ${isPending ? 'pending' : ''} ${slot % 4 === 0 ? 'beat-mark' : ''}`}>
                            <button
                              type="button"
                              className="cell-btn"
                              onClick={() => {
                                if (cell && cell.length) {
                                  setSelected(cell[0]!.idx);
                                  setPendingCell(null);
                                } else {
                                  setPendingCell({ bar, slot, string: str });
                                  setInsertFret(0);
                                }
                              }}
                              title={cell ? `nota(s) em c${str} slot ${slot + 1}` : `inserir nota em c${str} slot ${slot + 1}`}
                            >
                              {cell && cell.length
                                ? cell.map((c) => (
                                    <span key={c.idx} className={`fret-chip ${c.note.technique ? `tech-${c.note.technique}` : ''}`}>
                                      {c.note.technique === 'ghost' ? 'x' : c.note.fret}
                                      {c.note.technique && c.note.technique !== 'ghost' ? <em>{c.note.technique === 'hammer-on' ? 'h' : c.note.technique === 'pull-off' ? 'p' : c.note.technique === 'slide' ? 'sl' : 'b'}</em> : null}
                                    </span>
                                  ))
                                : ''}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="small muted">
              Grade: linhas = cordas (1 = mais aguda), colunas = 16 avos do compasso (marcas a cada tempo). Clique numa
              célula com nota para selecionar; numa vazia para inserir.
            </p>
          </div>

          <div className="edit-panels">
            <div className="card note-panel">
              <h3>Nota selecionada</h3>
              {sel ? (
                <>
                  <div className="mono small note-info">
                    MIDI {sel.midiNote} ({midiName(sel.midiNote)}) · corda {sel.string} · casa {sel.fret} · t={sel.startTime.toFixed(2)} s ·{' '}
                    {selDurSlots} slot{selDurSlots > 1 ? 's' : ''} · slot {slotOfTime(sel.startTime) % grid.perBar + 1}
                    {sel.technique ? ` · ${sel.technique}` : ''}
                  </div>
                  <div className="panel-row">
                    <span className="small muted">Altura (recalcula dedilhado local)</span>
                    <button className="btn" type="button" onClick={() => applyPitchChange(-1)}>
                      −1 semitom
                    </button>
                    <button className="btn" type="button" onClick={() => applyPitchChange(1)}>
                      +1 semitom
                    </button>
                    <button className="btn" type="button" onClick={() => applyPitchChange(-12)}>
                      −1 oitava
                    </button>
                    <button className="btn" type="button" onClick={() => applyPitchChange(12)}>
                      +1 oitava
                    </button>
                    <button className="btn primary" type="button" onClick={() => void audition()}>
                      ♪ Ouvir nota
                    </button>
                  </div>
                  {auditionInfo && <div className="small muted mono">audição: {auditionInfo}</div>}
                  <div className="panel-row">
                    <label className="small muted">
                      Corda{' '}
                      <select value={sel.string} onChange={(e) => setNoteString(Number(e.target.value))}>
                        {[1, 2, 3, 4, 5, 6].map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="small muted">
                      Casa{' '}
                      <input
                        type="number"
                        min={0}
                        max={22}
                        value={sel.fret}
                        className="num-input"
                        onChange={(e) => setNoteFret(Number(e.target.value))}
                      />
                    </label>
                    <span className="small muted">Mover</span>
                    <button className="btn" type="button" onClick={() => moveNoteSlot(-1)}>
                      ← slot
                    </button>
                    <button className="btn" type="button" onClick={() => moveNoteSlot(1)}>
                      slot →
                    </button>
                    <span className="small muted">Duração</span>
                    <button className="btn" type="button" onClick={() => changeDurationSlots(-1)}>
                      −
                    </button>
                    <button className="btn" type="button" onClick={() => changeDurationSlots(1)}>
                      +
                    </button>
                  </div>
                  <div className="panel-row">
                    <label className="small muted">
                      Técnica{' '}
                      <select value={sel.technique ?? ''} onChange={(e) => setNoteTechnique(e.target.value)}>
                        {TECHNIQUES.map((t) => (
                          <option key={t} value={t}>
                            {t || '(nenhuma)'}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button className="btn danger" type="button" onClick={removeNote}>
                      🗑 Apagar nota
                    </button>
                  </div>
                </>
              ) : (
                <p className="muted small">Nenhuma nota selecionada — clique numa nota na grade.</p>
              )}
            </div>

            <div className="card insert-panel">
              <h3>Inserir nota</h3>
              <p className="small muted">
                Célula:{' '}
                {pendingCell ? (
                  <span className="mono">
                    compasso {pendingCell.bar + 1}, corda {pendingCell.string}, slot {pendingCell.slot + 1}
                  </span>
                ) : (
                  'clique numa célula vazia na grade'
                )}
              </p>
              <div className="panel-row">
                <label className="small muted">
                  Casa{' '}
                  <input
                    type="number"
                    min={0}
                    max={22}
                    value={insertFret}
                    className="num-input"
                    onChange={(e) => setInsertFret(Number(e.target.value))}
                  />
                </label>
                <button
                  className="btn primary"
                  type="button"
                  disabled={!pendingCell}
                  onClick={() => {
                    if (pendingCell) {
                      insertNote(pendingCell.bar, pendingCell.slot, pendingCell.string, insertFret);
                      setPendingCell(null);
                    }
                  }}
                >
                  ＋ Inserir
                </button>
              </div>
              <p className="small muted">Salvar cria uma NOVA versão (v{tr.version + 1}); a anterior fica no histórico abaixo.</p>
            </div>

            <div className="card versions-panel">
              <h3>Versões da tablatura</h3>
              <ul className="versions-list">
                {versions.map((v) => (
                  <li key={v.id} className={v.current ? 'current' : ''}>
                    <span>
                      <b>v{v.version}</b> {v.current ? '· corrente' : ''} {v.edited ? '· editada' : '· automática'} · {v.notesCount} notas ·{' '}
                      {new Date(v.createdAt).toLocaleString('pt-BR')}
                    </span>
                    {!v.current && (
                      <button className="btn" type="button" onClick={() => void activateVersion(v.version)}>
                        Ativar v{v.version}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      ) : (
        <div className="tab-pane edit-cifra">
          {lyricsMsg && <div className="banner ok">{lyricsMsg}</div>}
          <div className="card lyrics-panel">
            <div className="panel-head">
              <h3>Letra (linhas, tempos e revisões)</h3>
              <div className="edit-actions">
                <button className="btn" type="button" onClick={() => { setLines((prev) => [...prev, { seq: (prev[prev.length - 1]?.seq ?? 0) + 1, startTime: (prev[prev.length - 1]?.endTime ?? 0) + 0.2, endTime: (prev[prev.length - 1]?.endTime ?? 0) + 3.2, text: '' }]); setLyricsDirty(true); }}>
                  ＋ nova linha
                </button>
                <button className="btn primary" type="button" disabled={!lyricsDirty} onClick={() => void saveLyrics()}>
                  {lyricsDirty ? 'Salvar letra (nova revisão)' : 'Letra salva'}
                </button>
              </div>
            </div>
            <div className="lyrics-editor">
              {lines.map((l, i) => (
                <div className="lyric-row" key={`${l.seq}-${i}`}>
                  <span className="mono small seq">#{l.seq}</span>
                  <input
                    type="number"
                    step="0.01"
                    className="num-input time-input"
                    value={l.startTime.toFixed(2)}
                    onChange={(e) => { const v = Number(e.target.value); setLines((prev) => prev.map((x, j) => (j === i ? { ...x, startTime: v } : x))); setLyricsDirty(true); }}
                    title="início (s)"
                  />
                  <input
                    type="number"
                    step="0.01"
                    className="num-input time-input"
                    value={l.endTime.toFixed(2)}
                    onChange={(e) => { const v = Number(e.target.value); setLines((prev) => prev.map((x, j) => (j === i ? { ...x, endTime: v } : x))); setLyricsDirty(true); }}
                    title="fim (s)"
                  />
                  <span className="offset-btns">
                    {[-500, -100, 100, 500].map((ms) => (
                      <button
                        key={ms}
                        type="button"
                        className="btn tiny"
                        onClick={() => {
                          setLines((prev) =>
                            prev.map((x, j) =>
                              j === i
                                ? { ...x, startTime: Math.max(0, r4(x.startTime + ms / 1000)), endTime: Math.max(0.05, r4(x.endTime + ms / 1000)) }
                                : x,
                            ),
                          );
                          setLyricsDirty(true);
                        }}
                        title={`deslocar a linha ${ms > 0 ? '+' : ''}${ms} ms`}
                      >
                        {ms > 0 ? '+' : ''}
                        {ms}
                      </button>
                    ))}
                  </span>
                  <input
                    type="text"
                    className="lyric-text-input"
                    value={l.text}
                    onChange={(e) => { const v = e.target.value; setLines((prev) => prev.map((x, j) => (j === i ? { ...x, text: v } : x))); setLyricsDirty(true); }}
                  />
                  <span className="row-btns">
                    <button
                      type="button"
                      className="btn tiny"
                      title="dividir a linha no meio"
                      onClick={() => {
                        setLines((prev) => {
                          const cur = prev[i]!;
                          const mid = r4((cur.startTime + cur.endTime) / 2);
                          const words = cur.text.split(/\s+/);
                          const half = Math.ceil(words.length / 2);
                          const first = words.slice(0, half).join(' ');
                          const second = words.slice(half).join(' ');
                          const copy = prev.slice();
                          copy.splice(i, 1, { ...cur, endTime: mid, text: first }, { ...cur, seq: cur.seq + 0.5, startTime: mid, text: second });
                          return copy.map((x, k) => ({ ...x, seq: k + 1 }));
                        });
                        setLyricsDirty(true);
                      }}
                    >
                      ✂ dividir
                    </button>
                    <button
                      type="button"
                      className="btn tiny"
                      title="juntar com a próxima"
                      disabled={i >= lines.length - 1}
                      onClick={() => {
                        setLines((prev) => {
                          const cur = prev[i]!;
                          const nxt = prev[i + 1]!;
                          const copy = prev.slice();
                          copy.splice(i, 2, { ...cur, endTime: nxt.endTime, text: `${cur.text} ${nxt.text}`.trim() });
                          return copy.map((x, k) => ({ ...x, seq: k + 1 }));
                        });
                        setLyricsDirty(true);
                      }}
                    >
                      ⇩ juntar
                    </button>
                    <button
                      type="button"
                      className="btn tiny danger"
                      onClick={() => {
                        setLines((prev) => prev.filter((_, j) => j !== i).map((x, k) => ({ ...x, seq: k + 1 })));
                        setLyricsDirty(true);
                      }}
                    >
                      ✕
                    </button>
                  </span>
                </div>
              ))}
            </div>
            <p className="small muted">
              Cada salvamento guarda uma revisão (snapshot). A letra editada é a que o player (aba Cifra), o LRC e o txt usam.
            </p>
          </div>

          <div className="card revisions-panel">
            <h3>Revisões da letra</h3>
            {revisions.length === 0 ? (
              <p className="muted small">Nenhuma revisão salva ainda — o save da letra cria a primeira.</p>
            ) : (
              <ul className="versions-list">
                {revisions.map((r) => (
                  <li key={r.version}>
                    <span>
                      <b>v{r.version}</b> · {r.note ?? '—'} · {r.linesCount} linhas · {new Date(r.createdAt).toLocaleString('pt-BR')}
                      <span className="muted"> — “{r.preview[0] ?? ''}”</span>
                    </span>
                    <button className="btn" type="button" onClick={() => void restoreRevision(r.version)}>
                      Restaurar v{r.version}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {chordMsg && <div className="banner ok">{chordMsg}</div>}
          <div className="card chords-panel">
            <h3>Acordes (valem na aba Cifra e nas exportações)</h3>
            <div className="panel-row add-chord-row">
              <label className="small muted">
                início (s){' '}
                <input type="number" step="0.01" className="num-input" value={newChord.startTime} onChange={(e) => setNewChord((p) => ({ ...p, startTime: e.target.value }))} />
              </label>
              <label className="small muted">
                fim (s, opcional){' '}
                <input type="number" step="0.01" className="num-input" value={newChord.endTime} onChange={(e) => setNewChord((p) => ({ ...p, endTime: e.target.value }))} />
              </label>
              <label className="small muted">
                acorde{' '}
                <input type="text" className="chord-name-input" placeholder="Am, F#m7…" value={newChord.chordName} onChange={(e) => setNewChord((p) => ({ ...p, chordName: e.target.value }))} />
              </label>
              <button className="btn primary" type="button" onClick={() => void addChord()}>
                ＋ adicionar acorde
              </button>
            </div>
            <div className="chords-table-wrap">
              <table className="sync-table chords-edit-table small">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>compasso</th>
                    <th>início (s)</th>
                    <th>fim (s)</th>
                    <th>acorde</th>
                    <th>conf.</th>
                    <th>fonte</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {tr.chords.map((c, i) => {
                    const id = c.id!;
                    const e = chordEdits[id];
                    return (
                      <tr key={id ?? i}>
                        <td>{i + 1}</td>
                        <td>{c.measure}</td>
                        <td>
                          <input
                            type="number"
                            step="0.01"
                            className="num-input"
                            value={e?.startTime ?? c.startTime.toFixed(2)}
                            onChange={(ev) => setChordEdits((prev) => ({ ...prev, [id]: { chordName: e?.chordName ?? c.chordName, endTime: e?.endTime ?? c.endTime.toFixed(2), startTime: ev.target.value } }))}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            step="0.01"
                            className="num-input"
                            value={e?.endTime ?? c.endTime.toFixed(2)}
                            onChange={(ev) => setChordEdits((prev) => ({ ...prev, [id]: { chordName: e?.chordName ?? c.chordName, startTime: e?.startTime ?? c.startTime.toFixed(2), endTime: ev.target.value } }))}
                          />
                        </td>
                        <td>
                          <input
                            type="text"
                            className="chord-name-input"
                            value={e?.chordName ?? c.chordName}
                            onChange={(ev) => setChordEdits((prev) => ({ ...prev, [id]: { chordName: ev.target.value, startTime: e?.startTime ?? c.startTime.toFixed(2), endTime: e?.endTime ?? c.endTime.toFixed(2) } }))}
                          />
                        </td>
                        <td className="mono">{c.confidence != null ? c.confidence.toFixed(2) : '—'}</td>
                        <td>{c.source === 'manual' ? 'manual' : 'auto'}</td>
                        <td className="chord-row-actions">
                          <button className="btn tiny" type="button" disabled={!e} onClick={() => void applyChordEdit(c)}>
                            aplicar
                          </button>
                          <button className="btn tiny danger" type="button" onClick={() => void deleteChord(id)}>
                            ✕
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
