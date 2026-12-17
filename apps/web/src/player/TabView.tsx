// Aba Tablatura (F3.2): renderiza tab.alphatex com AlphaTab (MPL-2.0, biblioteca não modificada)
// e desenha por cima cursor + destaque de notas próprios, derivados do relógio do áudio
// (PlayerPage). Braço virtual SVG (Fretboard) acompanha as notas ativas.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlphaTabApi, LayoutMode, LogLevel, Settings, StaveProfile } from '@coderline/alphatab';
import { Fretboard } from './Fretboard';
import {
  buildTimeline,
  confOpacity,
  slotPosAt,
  stateAt,
  timeAtSlotPos,
  type ActiveState,
  type TabTimeline,
} from './tabModel';
import { fmtDuration, type LyricLine, type TabData, type TranscriptChord, type Transcription } from '../api';

export interface CursorProbe {
  t: number; // tempo do áudio no instante da leitura
  cursorSlotPos: number; // posição contínua (slots) usada para desenhar
  inverseTime: number; // tempo reconstruído a partir do pixel do cursor (via âncoras por sistema)
  driftMs: number; // inverseTime - t
  x: number;
  y: number;
  slot: number;
  bar: number;
  solo: boolean;
  active: { string: number; fret: number; confidence: number }[];
  highlighted: number; // quantos retângulos de destaque estão no DOM
  hlInBeatBounds: boolean; // todos os destaques caem dentro de algum noteHeadBounds renderizado
  missing?: string[];
}

export interface TabProbeApi {
  getSoloCandidate: () => { bar: number; t: number } | null;
  getTimeRange: () => { start: number; end: number };
  getState: () => {
    ready: boolean;
    cursorSlot: number;
    cursorBar: number;
    cursorX: number;
    cursorY: number;
    inverseTime: number;
    activeCount: number;
    highlighted: number;
    solo: boolean;
    anchors: number;
    beats: number;
    bars: number;
  };
  probeCursor: () => CursorProbe | null;
}

interface BeatInfo {
  beat: any;
  barIdx: number;
  startSlot: number;
  span: number;
  bounds: any | null;
}

interface Anchor {
  slot: number; // slot inicial do beat
  span: number;
  x: number; // onNotesX
  y: number; // topo do staff (barBounds.realBounds.y)
  h: number;
  system: number;
  rowEndX: number;
}

interface NoteRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface TabViewProps {
  data: TabData;
  transcription: Transcription;
  chords: TranscriptChord[];
  /** relógio mestre: posição do áudio em segundos (mesmo relógio do vídeo). */
  getTime: () => number;
  playing: boolean;
  /** publicado para diagnóstico/medição (PlayerPage). */
  apiRef: { current: TabProbeApi | null };
  lyrics?: LyricLine[];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function chordBarsFor(tl: TabTimeline, chords: TranscriptChord[]): Set<number> {
  const set = new Set<number>();
  for (const c of chords) {
    if (!Number.isFinite(c.startTime)) continue;
    const slot = tl.slotTimes.findIndex((t) => t >= c.startTime);
    const s = slot < 0 ? tl.totalSlots - 1 : slot;
    set.add(Math.floor(s / tl.slotsPerBar));
  }
  return set;
}

export function TabView({ data, transcription, chords, getTime, playing, apiRef }: TabViewProps) {
  const [timeline] = useState<TabTimeline>(() => buildTimeline(data, transcription.notes, transcription.beats));
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [renderError, setRenderError] = useState<string | null>(null);
  const [active, setActive] = useState<ActiveState>({ attack: null, notes: [], bar: 0, slot: 0, solo: false });
  const [soloBar, setSoloBar] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const hlLayerRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const chordBarsRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    chordBarsRef.current = chordBarsFor(timeline, chords);
  }, [timeline, chords]);

  const anchorsRef = useRef<Anchor[]>([]);
  const beatInfosRef = useRef<BeatInfo[]>([]);
  const beatBySlotRef = useRef<BeatInfo[]>([]);
  const noteRectsRef = useRef<Map<string, NoteRect>>(new Map());
  const surfaceOffsetRef = useRef({ ox: 0, oy: 0, sw: 0, sh: 0 });
  const lastKeyRef = useRef<string>('');
  const lastScrollRef = useRef(0);
  const lastProbeRef = useRef<{ x: number; y: number; h: number; slotPos: number; slot: number; bar: number; time: number }>({
    x: 0,
    y: 0,
    h: 0,
    slotPos: 0,
    slot: 0,
    bar: 0,
    time: 0,
  });
  const soloRef = useRef(false);

  const readyRef = useRef(false);

  // ---------------------------------------------------------------- render AlphaTab
  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;
    let dead = false;
    let api: AlphaTabApi | null = null;
    setStatus('loading');
    setRenderError(null);
    readyRef.current = false;
    anchorsRef.current = [];
    beatInfosRef.current = [];
    beatBySlotRef.current = [];
    noteRectsRef.current = new Map();
    lastKeyRef.current = '';

    const settings = new Settings();
    settings.core.fontDirectory = '/font/';
    settings.core.includeNoteBounds = true;
    settings.core.enableLazyLoading = false;
    settings.core.useWorkers = true;
    settings.core.logLevel = LogLevel.Error;
    settings.player.enablePlayer = false;
    settings.player.enableCursor = false;
    settings.player.enableElementHighlighting = false;
    settings.player.enableUserInteraction = false;
    settings.display.layoutMode = LayoutMode.Page;
    settings.display.staveProfile = StaveProfile.Tab;
    settings.display.scale = 1.0;

    const buildBeatMap = (score: any) => {
      const bars: any[] = score?.tracks?.[0]?.staves?.[0]?.bars ?? [];
      const infos: BeatInfo[] = [];
      const bySlot: BeatInfo[] = new Array(timeline.totalSlots);
      for (let barIdx = 0; barIdx < bars.length; barIdx++) {
        const voice = bars[barIdx].voices?.[0];
        const beats: any[] = voice?.beats ?? [];
        const totalTicks = beats.reduce((s, b) => s + (Number(b.displayDuration) || 0), 0);
        const perSlot = totalTicks > 0 ? totalTicks / timeline.slotsPerBar : 240;
        let cursor = 0;
        for (const beat of beats) {
          const span = Math.max(1, Math.round((Number(beat.displayDuration) || perSlot) / perSlot));
          const startSlot = barIdx * timeline.slotsPerBar + cursor;
          const info: BeatInfo = { beat, barIdx, startSlot, span, bounds: null };
          infos.push(info);
          for (let k = 0; k < span; k++) {
            const s = startSlot + k;
            if (s >= 0 && s < timeline.totalSlots) bySlot[s] = info;
          }
          cursor += span;
        }
      }
      beatInfosRef.current = infos;
      beatBySlotRef.current = bySlot;
    };

    const buildBounds = (a: AlphaTabApi) => {
      const lookup: any = a.boundsLookup;
      const hostEl = containerRef.current;
      const wrapEl = wrapRef.current;
      if (!lookup || !hostEl || !wrapEl) return;
      const surface: HTMLElement = (hostEl.querySelector('.at-surface') as HTMLElement | null) ?? hostEl;
      const sr = surface.getBoundingClientRect();
      const wr = wrapEl.getBoundingClientRect();
      surfaceOffsetRef.current = {
        ox: sr.left - wr.left + wrapEl.scrollLeft,
        oy: sr.top - wr.top + wrapEl.scrollTop,
        sw: surface.scrollWidth || sr.width,
        sh: surface.scrollHeight || sr.height,
      };
      const anchors: Anchor[] = [];
      const rects = new Map<string, NoteRect>();
      let lastSystem = -1;
      for (const info of beatInfosRef.current) {
        const bb: any = lookup.findBeat(info.beat);
        if (!bb) continue;
        const barR = bb.barBounds?.realBounds ?? bb.realBounds;
        const system =
          bb.barBounds?.masterBarBounds?.staffSystemBounds?.index ?? (barR ? Math.floor(barR.y / 20) : 0);
        lastSystem = Math.max(lastSystem, system);
        const x = Number.isFinite(bb.onNotesX) ? bb.onNotesX : (bb.realBounds.x ?? 0) + (bb.realBounds.w ?? 0) / 2;
        const y = barR?.y ?? bb.realBounds.y ?? 0;
        const h = barR?.h ?? bb.realBounds.h ?? 0;
        const rowEndX = barR ? barR.x + barR.w : x + 10;
        info.bounds = bb;
        anchors.push({ slot: info.startSlot, span: info.span, x, y, h, system, rowEndX });
        const notes: any[] = bb.notes ?? [];
        for (const nb of notes) {
          const n: any = nb?.note;
          const nhb = nb?.noteHeadBounds;
          if (!n || !nhb) continue;
          // num beat multi-slot (usualmente só rests) a nota ainda é do início do beat
          // AlphaTab indexa a corda 1 = mais GRAVE (ao contrário do alphaTex e do nosso modelo,
          // onde 1 = mais aguda): converte para a numeração do modelo.
          rects.set(`${info.startSlot}:${7 - Number(n.string)}:${n.fret}`, { x: nhb.x, y: nhb.y, w: nhb.w, h: nhb.h });
        }
      }
      anchors.sort((p, q) => p.slot - q.slot);
      anchorsRef.current = anchors;
      noteRectsRef.current = rects;
    };

    try {
      api = new AlphaTabApi(host, settings);
      api.scoreLoaded.on((score: any) => {
        if (dead) return;
        buildBeatMap(score);
      });
      api.renderFinished.on(() => {
        if (dead || !api) return;
        buildBounds(api);
        lastKeyRef.current = ''; // força refazer o destaque com os retângulos novos (renders parciais)
        readyRef.current = true;
        setStatus('ready');
      });
      api.error.on((e: any) => {
        if (dead) return;
        setRenderError(String(e?.message ?? e));
        setStatus('error');
      });
      api.tex(data.alphatex);
    } catch (e) {
      setRenderError(e instanceof Error ? e.message : String(e));
      setStatus('error');
    }
    return () => {
      dead = true;
      readyRef.current = false;
      try {
        api?.destroy();
      } catch {
        /* já destruído */
      }
    };
  }, [data.alphatex, timeline]);

  // ---------------------------------------------------------------- posição do cursor (função pura sobre âncoras)
  const cursorXY = useCallback((slotPos: number): { x: number; y: number; h: number } => {
    const anchors = anchorsRef.current;
    if (!anchors.length) return { x: 0, y: 0, h: 0 };
    // última âncora com slot <= slotPos
    let lo = 0;
    let hi = anchors.length - 1;
    let i = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (anchors[mid]!.slot <= slotPos) {
        i = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    const a = anchors[i]!;
    const b = anchors[i + 1];
    let x = a.x;
    if (b && b.slot > a.slot) {
      const frac = clamp((slotPos - a.slot) / (b.slot - a.slot), 0, 1);
      if (b.system === a.system) {
        x = a.x + (b.x - a.x) * frac;
      } else {
        // quebra de sistema: anda dentro do último beat até o fim da linha; o salto para a
        // próxima acontece ao alcançar b.slot (a inversa usa a mesma fórmula — ver abaixo)
        const rowEnd = Math.max(a.x + 4, a.rowEndX - 6);
        const inner = clamp((slotPos - a.slot) / Math.max(1e-6, a.span), 0, 1);
        x = a.x + (rowEnd - a.x) * inner;
      }
    }
    return { x, y: a.y, h: a.h };
  }, []);

  // inversa: dado o pixel do cursor, reconstrói o tempo (para a medição de aceite)
  const inverseTimeFromCursor = useCallback((x: number, y: number): { time: number; slotPos: number } | null => {
    const anchors = anchorsRef.current;
    if (!anchors.length) return null;
    // âncoras do mesmo sistema (y próximo)
    const same = anchors.filter((a) => Math.abs(a.y - y) < 8);
    if (!same.length) return null;
    // âncoras do sistema em ordem de x; achado o último anchor com x <= cursorX
    const byX = same.slice().sort((p, q) => p.x - q.x);
    let idx = -1;
    for (let i = 0; i < byX.length; i++) {
      if (byX[i]!.x <= x + 0.01) idx = i;
      else break;
    }
    if (idx < 0) {
      const first = byX[0]!;
      return { slotPos: first.slot, time: timeAtSlotPos(timeline, first.slot) };
    }
    const a = byX[idx]!;
    const b = byX[idx + 1];
    if (!b) {
      // último beat do sistema: mesma fórmula do cursorXY (quadra pelo fim da linha)
      const rowEnd = Math.max(a.x + 4, a.rowEndX - 6);
      const frac = clamp((x - a.x) / Math.max(1e-6, rowEnd - a.x), 0, 1);
      const sp = a.slot + a.span * frac;
      return { slotPos: sp, time: timeAtSlotPos(timeline, sp) };
    }
    const frac = clamp((x - a.x) / Math.max(1e-6, b.x - a.x), 0, 1);
    const slotPos = a.slot + (b.slot - a.slot) * frac;
    return { slotPos, time: timeAtSlotPos(timeline, slotPos) };
  }, [timeline]);

  // ---------------------------------------------------------------- loop: cursor + destaque + fretboard
  useEffect(() => {
    let stop = false;
    let raf = 0;
    const tick = () => {
      if (stop) return;
      if (readyRef.current) {
        const t = getTime();
        const slotPos = slotPosAt(timeline, t);
        const { x, y, h } = cursorXY(slotPos);
        const cur = cursorRef.current;
        if (cur) {
          cur.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
          cur.style.height = `${Math.max(10, h).toFixed(2)}px`;
        }
        const st = stateAt(timeline, t, chordBarsRef.current);
        const key =
          (st.attack ? `${st.attack.slot}:${st.notes.map((n) => `${n.string}-${n.fret}`).join(',')}:${st.solo ? 's' : ''}` : 'none');
        if (key !== lastKeyRef.current) {
          lastKeyRef.current = key;
          setActive(st);
          if (st.solo !== soloRef.current) {
            soloRef.current = st.solo;
            setSoloBar(st.solo);
          }
          const layer = hlLayerRef.current;
          if (layer) {
            const off = surfaceOffsetRef.current;
            const rects = noteRectsRef.current;
            const parts: string[] = [];
            if (st.attack) {
              for (const n of st.notes) {
                const r = rects.get(`${st.attack.slot}:${n.string}:${n.fret}`);
                if (!r) continue;
                const pad = 3;
                const cls = st.solo ? 'tab-hl solo' : 'tab-hl';
                parts.push(
                  `<div class="${cls}" style="left:${(r.x - pad).toFixed(1)}px;top:${(r.y - pad).toFixed(1)}px;width:${(r.w + pad * 2).toFixed(1)}px;height:${(r.h + pad * 2).toFixed(1)}px;opacity:${confOpacity(n.confidence).toFixed(2)}"></div>`,
                );
              }
            }
            void off;
            layer.innerHTML = parts.join('');
          }
        }
        // rolagem automática para o sistema atual
        const scrollEl = scrollRef.current;
        if (scrollEl && scrollEl.scrollHeight > scrollEl.clientHeight + 8) {
          const topWithin = y; // coordenadas do wrapper (que cresce; scrollEl contém o wrapper)
          const viewTop = scrollEl.scrollTop;
          const viewBottom = viewTop + scrollEl.clientHeight;
          const now = performance.now();
          if ((topWithin < viewTop + 24 || topWithin > viewBottom - 110) && now - lastScrollRef.current > 350) {
            lastScrollRef.current = now;
            scrollEl.scrollTo({ top: Math.max(0, y - scrollEl.clientHeight * 0.35), behavior: 'smooth' });
          }
        }
        lastProbeRef.current = { x, y, h, slotPos, slot: st.slot, bar: st.bar, time: t };
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => {
      stop = true;
      window.cancelAnimationFrame(raf);
    };
  }, [timeline, cursorXY, getTime]);

  // ---------------------------------------------------------------- API de diagnóstico
  useEffect(() => {
    const probe = (): CursorProbe | null => {
      if (!readyRef.current) return null;
      const lp = lastProbeRef.current;
      const inv = inverseTimeFromCursor(lp.x, lp.y);
      const st = stateAt(timeline, lp.time, chordBarsRef.current);
      const layer = hlLayerRef.current;
      const highlighted = layer ? layer.children.length : 0;
      let hlInBeatBounds = highlighted === 0 ? true : false;
      if (highlighted > 0) {
        // confere que cada destaque cai dentro de algum noteHeadBounds renderizado
        const rects = [...noteRectsRef.current.values()];
        hlInBeatBounds = [...(layer?.children ?? [])].every((el) => {
          const e = el as HTMLElement;
          const lx = parseFloat(e.style.left) + 3; // desconta o padding usado ao desenhar
          const ly = parseFloat(e.style.top) + 3;
          const lw = parseFloat(e.style.width) - 6;
          const lh = parseFloat(e.style.height) - 6;
          return rects.some((r) => lx >= r.x - 4 && ly >= r.y - 4 && lx + lw <= r.x + r.w + 4 && ly + lh <= r.y + r.h + 4);
        });
      }
      const expectedKeys: string[] = [];
      const missing: string[] = [];
      if (st.attack) {
        for (const n of st.notes) {
          const k = `${st.attack.slot}:${n.string}:${n.fret}`;
          expectedKeys.push(k);
          if (!noteRectsRef.current.has(k)) missing.push(k);
        }
      }
      return {
        t: lp.time,
        missing,
        cursorSlotPos: lp.slotPos,
        inverseTime: inv ? inv.time : NaN,
        driftMs: inv ? (inv.time - lp.time) * 1000 : NaN,
        x: lp.x,
        y: lp.y,
        slot: lp.slot,
        bar: lp.bar,
        solo: st.solo,
        active: st.notes.map((n) => ({ string: n.string, fret: n.fret, confidence: n.confidence })),
        highlighted,
        hlInBeatBounds,
      };
    };
    apiRef.current = {
      getTimeRange: () => ({
        start: timeline.slotTimes[0] ?? 0,
        end: (timeline.slotTimes[timeline.totalSlots - 1] ?? 0) + (timeline.tab.stepSeconds || 0.2),
      }),
      getSoloCandidate: () => {
        // primeiro compasso sem acorde (definição de "solo" do cartão F3.2) que tenha notas
        const chordBars = chordBarsRef.current;
        for (let bar = 0; bar < timeline.tab.bars; bar++) {
          if (chordBars.has(bar)) continue;
          const slot0 = bar * timeline.slotsPerBar;
          const atk = timeline.attacks.find((a) => a.slot >= slot0 && a.slot < slot0 + timeline.slotsPerBar);
          if (atk) return { bar, t: atk.time + 0.02 };
        }
        return null;
      },
      getState: () => {
        const lp = lastProbeRef.current;
        const inv = inverseTimeFromCursor(lp.x, lp.y);
        return {
          ready: readyRef.current,
          cursorSlot: lp.slot,
          cursorBar: lp.bar,
          cursorX: lp.x,
          cursorY: lp.y,
          inverseTime: inv ? inv.time : NaN,
          activeCount: active.notes.length,
          highlighted: hlLayerRef.current ? hlLayerRef.current.children.length : 0,
          solo: soloRef.current,
          anchors: anchorsRef.current.length,
          beats: beatInfosRef.current.length,
          bars: beatInfosRef.current.length ? Math.max(...beatInfosRef.current.map((b) => b.barIdx)) + 1 : 0,
        };
      },
      probeCursor: probe,
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, inverseTimeFromCursor, timeline, active.notes.length]);

  const beats = beatInfosRef.current.length;

  return (
    <div className={`tab-view ${playing ? 'is-playing' : ''}`}>
      <div className="tab-head">
        <div className="tab-head-left">
          <strong>Tablatura</strong>
          <span className="small muted">
            {timeline.tab.tuning} · {timeline.tab.timeSignature} · {timeline.tab.bpm} BPM · {timeline.tab.bars} compassos ·{' '}
            {timeline.tab.notes.length} notas · {timeline.subdivision}/tempo · notação até{' '}
            {fmtDuration((timeline.slotTimes[timeline.totalSlots - 1] ?? 0) + (timeline.tab.stepSeconds || 0.2))}
          </span>
          {soloBar && <span className="pill solo-pill">solo (sem acorde)</span>}
        </div>
        <span className="small muted">cursor e destaque próprios (relógio do áudio) · AlphaTab 1.9.0 MPL-2.0</span>
      </div>

      <div className="tab-scroll" ref={scrollRef}>
        <div className="tab-rel" ref={wrapRef}>
          <div className="tab-at" ref={containerRef} />
          {/* camada de destaque das notas ativas (coordenadas AlphaTab) */}
          <div className="tab-hl-layer" ref={hlLayerRef} aria-hidden />
          {/* cursor vertical */}
          <div className="tab-cursor" ref={cursorRef} aria-hidden />
        </div>
      </div>

      {status === 'loading' && <div className="player-overlay">renderizando a tablatura (AlphaTab)…</div>}
      {status === 'error' && (
        <div className="banner error" role="alert">
          Falha ao renderizar a tablatura: {renderError}
        </div>
      )}
      {status === 'ready' && beats === 0 && (
        <div className="banner error" role="alert">
          AlphaTab não indexou beats (score vazio ou formato inesperado).
        </div>
      )}

      <Fretboard
        tuning={timeline.tab.tuning}
        openMidi={timeline.tab.tuningMidi}
        active={active.notes}
        capo={timeline.tab.capo}
      />
    </div>
  );
}
