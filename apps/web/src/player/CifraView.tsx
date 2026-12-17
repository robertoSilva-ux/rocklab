// Aba Cifra (F3.3): letra grande com acordes posicionados em cima (por caractere, medido com
// Range no DOM), linha atual destacada + rolagem automática, acorde corrente com diagrama
// (digitação inferida das notas transcritas). Sem letra → cai para "só cifras".
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChordDiagram } from './ChordDiagram';
import {
  buildCifra,
  cifraStateAt,
  inferChordShape,
  type ChordShape,
  type CifraModel,
  type CifraState,
} from './cifraModel';
import { fmtDuration, type LyricLine, type TranscriptChord, type TranscriptNote } from '../api';

export interface CifraProbe {
  t: number;
  expected: { lineSeq: number | null; chordName: string | null; chordIndex: number; blockKey: string | null };
  dom: {
    activeLineSeq: number | null;
    activeLineText: string | null;
    activeLineCount: number;
    activeChordNames: string[];
    activeChordCount: number;
    panelChordName: string | null;
    activeBlockKey: string | null;
  };
  lineOk: boolean;
  chordOk: boolean;
  panelOk: boolean;
  shape: { name: string; frets: (number | null)[]; baseFret: number } | null;
  lineIndex: number;
  lineTotal: number;
}

export interface CifraProbeApi {
  getState: () => {
    ready: boolean;
    hasLyrics: boolean;
    lines: number;
    chords: number;
    blocks: number;
    activeLineSeq: number | null;
    activeChord: string | null;
    shapeFrets: string | null;
    domActiveChord: string | null;
  };
  probeCifra: () => CifraProbe | null;
  getRange: () => { start: number; end: number };
  getExpected: (t: number) => { lineSeq: number | null; chordName: string | null; blockKey: string | null };
  /** pontos de borda para o aceite: trecho instrumental (sem letra) e uma troca de acorde real */
  getChecks: () => {
    instrumental: { t: number; chordName: string } | null;
    chordChange: { t: number; chordName: string } | null;
  };
}

interface CifraViewProps {
  lyrics: LyricLine[];
  chords: TranscriptChord[];
  notes: TranscriptNote[];
  getTime: () => number;
  playing: boolean;
  apiRef: { current: CifraProbeApi | null };
}

const fmtSec = (s: number) => fmtDuration(Math.max(0, s));

export function CifraView({ lyrics, chords, notes, getTime, playing, apiRef }: CifraViewProps) {
  const model: CifraModel = useMemo(() => buildCifra(lyrics, chords), [lyrics, chords]);
  const [active, setActive] = useState<CifraState>({ line: null, chord: null, chordIndex: -1, block: null });
  const [chordX, setChordX] = useState<Record<string, number>>({});

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const blockEls = useRef<Map<string, HTMLElement>>(new Map());
  const lastKeyRef = useRef('');
  const lastStateRef = useRef<{ t: number; state: CifraState; shape: ChordShape | null }>({
    t: 0,
    state: { line: null, chord: null, chordIndex: -1, block: null },
    shape: null,
  });
  const shapeCache = useRef<Map<number, ChordShape | null>>(new Map());
  const lastScrollRef = useRef(0);

  // ---------------------------------------------------------------- acorde → digitação (cache por acorde)
  const shapeFor = useCallback(
    (chordIndex: number): ChordShape | null => {
      if (chordIndex < 0) return null;
      if (shapeCache.current.has(chordIndex)) return shapeCache.current.get(chordIndex)!;
      const c = model.chords[chordIndex];
      const sh = c ? inferChordShape(c.name, notes, c.start, c.end) : null;
      shapeCache.current.set(chordIndex, sh);
      return sh;
    },
    [model, notes],
  );

  useEffect(() => {
    shapeCache.current = new Map();
  }, [model, notes]);

  // ---------------------------------------------------------------- loop rAF: estado corrente
  useEffect(() => {
    let stop = false;
    let raf = 0;
    const tick = () => {
      if (stop) return;
      const t = getTime();
      const st = cifraStateAt(model, t);
      const key = `${st.line?.key ?? '-'}|${st.chord?.i ?? '-'}`;
      if (key !== lastKeyRef.current) {
        lastKeyRef.current = key;
        setActive(st);
      }
      lastStateRef.current = { t, state: st, shape: shapeFor(st.chordIndex) };
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => {
      stop = true;
      window.cancelAnimationFrame(raf);
    };
  }, [model, getTime, shapeFor]);

  // ---------------------------------------------------------------- posições dos acordes (por caractere)
  const measureChordPositions = useCallback(() => {
    const pos: Record<string, number> = {};
    let changed = false;
    for (const line of model.lines) {
      if (!line.chords.length) continue;
      const el = blockEls.current.get(line.key);
      if (!el) continue;
      const textEl = el.querySelector('.cifra-text') as HTMLElement | null;
      const node = textEl?.firstChild;
      if (!textEl || !node || node.nodeType !== Node.TEXT_NODE) continue;
      const text = node.textContent ?? '';
      const baseLeft = el.getBoundingClientRect().left;
      for (const pc of line.chords) {
        const idx = Math.min(Math.max(0, pc.charIndex), text.length);
        let x = 0;
        try {
          const range = document.createRange();
          if (idx >= text.length) {
            range.setStart(node, text.length);
            range.setEnd(node, text.length);
            x = range.getBoundingClientRect().left - baseLeft;
          } else {
            range.setStart(node, idx);
            range.setEnd(node, idx + 1);
            x = range.getBoundingClientRect().left - baseLeft;
          }
        } catch {
          x = 0;
        }
        pos[`${line.key}:${pc.chord.i}`] = Math.round(x);
      }
    }
    setChordX((prev) => {
      const keys = Object.keys(pos);
      if (keys.length === Object.keys(prev).length && keys.every((k) => prev[k] === pos[k])) return prev;
      changed = true;
      return pos;
    });
    void changed;
  }, [model]);

  useLayoutEffect(() => {
    measureChordPositions();
    const sc = scrollRef.current;
    let ro: ResizeObserver | null = null;
    if (sc && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measureChordPositions());
      ro.observe(sc);
    }
    const onResize = () => measureChordPositions();
    window.addEventListener('resize', onResize);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, [measureChordPositions]);

  // ---------------------------------------------------------------- rolagem automática do bloco atual
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) return;
    // letra: acompanha o bloco da linha ativa; sem letra: acompanha a pill do acorde ativo
    const chordEl = sc.querySelector('.cifra-chord.active, .cifra-bigchord.active') as HTMLElement | null;
    const el = active.line ? blockEls.current.get(active.line.key) : chordEl ?? (active.block ? blockEls.current.get(active.block.key) : null);
    if (!el) return;
    const now = performance.now();
    if (now - lastScrollRef.current < 260) return;
    const cr = sc.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    const rel = er.top - cr.top + sc.scrollTop;
    if (rel < sc.scrollTop + 16 || rel + er.height > sc.scrollTop + sc.clientHeight - 48) {
      lastScrollRef.current = now;
      sc.scrollTo({ top: Math.max(0, rel - sc.clientHeight * 0.32), behavior: 'smooth' });
    }
  }, [active]);

  // ---------------------------------------------------------------- API de diagnóstico/medição
  useEffect(() => {
    const probe = (): CifraProbe | null => {
      const last = lastStateRef.current;
      const st = last.state;
      const sc = scrollRef.current;
      const root: ParentNode = sc ?? document;
      const lineEls = [...root.querySelectorAll('.cifra-line.active')] as HTMLElement[];
      const lineEl = lineEls[0] ?? null;
      const chordEls = [...root.querySelectorAll('.cifra-chord.active, .cifra-bigchord.active')] as HTMLElement[];
      const blockEl = root.querySelector('.cifra-block.active') as HTMLElement | null;
      const panelEl = document.querySelector('.cifra-now-name') as HTMLElement | null;
      const domLineSeq = lineEl ? Number(lineEl.dataset.seq) : null;
      const domLineText = lineEl ? ((lineEl.querySelector('.cifra-text')?.textContent ?? '').trim()) : null;
      const domChordNames = chordEls.map((e) => (e.dataset.chord ?? e.textContent ?? '').trim());
      const expectedSeq = st.line?.seq ?? null;
      const expectedChord = st.chord?.name ?? null;
      const shape = last.shape;
      return {
        t: last.t,
        expected: {
          lineSeq: expectedSeq,
          chordName: expectedChord,
          chordIndex: st.chordIndex,
          blockKey: st.block?.key ?? null,
        },
        dom: {
          activeLineSeq: domLineSeq,
          activeLineText: domLineText,
          activeLineCount: lineEls.length,
          activeChordNames: domChordNames,
          activeChordCount: chordEls.length,
          panelChordName: panelEl ? panelEl.textContent.trim() : null,
          activeBlockKey: blockEl ? (blockEl.dataset.key ?? null) : null,
        },
        lineOk:
          lineEls.length <= 1 &&
          expectedSeq === domLineSeq &&
          (st.line ? domLineText === st.line.text : domLineText === null),
        chordOk:
          chordEls.length <= 1 &&
          (expectedChord === null ? chordEls.length === 0 : domChordNames.length === 1 && domChordNames[0] === expectedChord),
        panelOk: (expectedChord ?? '—') === (panelEl ? panelEl.textContent.trim() : null),
        shape: shape ? { name: shape.name, frets: shape.frets, baseFret: shape.baseFret } : null,
        lineIndex: st.line ? model.lines.indexOf(st.line) : -1,
        lineTotal: model.lines.length,
      };
    };
    apiRef.current = {
      getState: () => {
        const last = lastStateRef.current;
        const sc = scrollRef.current;
        const act = sc ? ([...sc.querySelectorAll('.cifra-chord.active, .cifra-bigchord.active')][0] as HTMLElement | undefined) : undefined;
        return {
          ready: true,
          hasLyrics: model.hasLyrics,
          lines: model.lines.length,
          chords: model.chords.length,
          blocks: model.blocks.length,
          activeLineSeq: last.state.line?.seq ?? null,
          activeChord: last.state.chord?.name ?? null,
          shapeFrets: last.shape ? last.shape.frets.map((f) => (f == null ? 'x' : String(f))).join(' ') : null,
          domActiveChord: act ? (act.dataset.chord ?? act.textContent ?? '').trim() : null,
        };
      },
      probeCifra: probe,
      getRange: () => ({ start: model.start, end: model.end }),
      getExpected: (t: number) => {
        const st = cifraStateAt(model, t);
        return { lineSeq: st.line?.seq ?? null, chordName: st.chord?.name ?? null, blockKey: st.block?.key ?? null };
      },
      getChecks: () => {
        const inst = model.chordBlocks[0]?.chords[0]
          ? { t: model.chordBlocks[0]!.chords[0]!.start + 0.08, chordName: model.chordBlocks[0]!.chords[0]!.name }
          : null;
        let chordChange: { t: number; chordName: string } | null = null;
        for (let i = 1; i < model.chords.length; i++) {
          const c = model.chords[i]!;
          const p = model.chords[i - 1]!;
          if (c.name !== p.name) {
            chordChange = { t: c.start + 0.08, chordName: c.name };
            break;
          }
        }
        return { instrumental: inst, chordChange };
      },
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, model]);

  const setBlockEl = useCallback((key: string) => {
    return (el: HTMLElement | null) => {
      if (el) blockEls.current.set(key, el);
      else blockEls.current.delete(key);
    };
  }, []);

  const st = active;
  const currentChord = st.chord;
  const shape = currentChord ? shapeFor(st.chordIndex) : null;
  const nextChord = currentChord ? model.chords[st.chordIndex + 1] ?? null : model.chords[0] ?? null;

  return (
    <div className={`cifra-view ${playing ? 'is-playing' : ''}`}>
      <div className="tab-head">
        <div className="tab-head-left">
          <strong>Cifra</strong>
          <span className="small muted">
            {model.hasLyrics ? `${model.lines.length} linhas` : 'sem letra'} · {model.chords.length} acordes · {model.blocks.length}{' '}
            blocos
          </span>
          {!model.hasLyrics && <span className="pill">modo só cifras (música sem letra)</span>}
        </div>
        <span className="small muted">linha destacada e acorde corrente pelo relógio do áudio</span>
      </div>

      <div className="cifra-layout">
        <div className="cifra-scroll" ref={scrollRef}>
          {model.blocks.map((b) =>
            b.kind === 'line' ? (
              <div
                key={b.key}
                ref={setBlockEl(b.key)}
                className={`cifra-block cifra-line ${st.line?.key === b.key ? 'active' : ''}`}
                data-key={b.key}
                data-seq={b.seq}
                data-start={b.start}
                data-end={b.end}
              >
                <div className="cifra-chordrow">
                  {b.chords.map((pc) => (
                    <span
                      key={pc.chord.i}
                      className={`cifra-chord ${st.chordIndex === pc.chord.i ? 'active' : ''}`}
                      data-chord={pc.chord.name}
                      style={{ left: `${chordX[`${b.key}:${pc.chord.i}`] ?? 0}px` }}
                    >
                      {pc.chord.name}
                    </span>
                  ))}
                </div>
                <div className="cifra-text">{b.text}</div>
                <div className="cifra-meta mono">{fmtSec(b.start)}</div>
              </div>
            ) : (
              <div
                key={b.key}
                ref={setBlockEl(b.key)}
                className={`cifra-block cifra-chords ${st.block?.key === b.key ? 'active' : ''}`}
                data-key={b.key}
              >
                <div className="cifra-meta mono">
                  {fmtSec(b.start)} · {b.chords.length} acorde{b.chords.length > 1 ? 's' : ''} (sem letra)
                </div>
                <div className="cifra-chords-row">
                  {b.chords.map((c) => (
                    <span
                      key={c.i}
                      className={`cifra-bigchord ${st.chordIndex === c.i ? 'active' : ''}`}
                      data-chord={c.name}
                    >
                      {c.name}
                      <small className="mono">{fmtSec(c.start)}</small>
                    </span>
                  ))}
                </div>
              </div>
            ),
          )}
          {!model.blocks.length && (
            <div className="small muted">Esta música não tem letra nem acordes para mostrar (rode CHORDS/LYRICS e reprocesse).</div>
          )}
        </div>

        <aside className="cifra-now">
          <div className="small muted">
            acorde atual
            {st.line ? ` · linha ${model.lines.indexOf(st.line) + 1}/${model.lines.length}` : model.hasLyrics ? ' (trecho sem letra)' : ''}
          </div>
          <div className="cifra-now-name">{currentChord?.name ?? '—'}</div>
          <ChordDiagram name={currentChord?.name ?? '—'} shape={shape} />
          {currentChord && (
            <div className="small muted">
              compasso {currentChord.measure} · {fmtSec(currentChord.start)}–{fmtSec(currentChord.end)}
              {currentChord.confidence != null ? ` · confiança ${currentChord.confidence.toFixed(2)}` : ''}
            </div>
          )}
          {shape && (
            <div className="small muted mono">
              cordas 6→1: {shape.frets.map((f) => (f == null ? 'x' : f === 0 ? 'o' : f)).join(' ')}
              {shape.barre ? ` · pestana casa ${shape.barre.fret}` : ''}
            </div>
          )}
          {nextChord && (
            <div className="small muted">
              próximo: <strong>{nextChord.name}</strong> em {fmtSec(nextChord.start)}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
