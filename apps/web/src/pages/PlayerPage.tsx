// Player sincronizado (F3.1): vídeo mudo + áudio Web Audio no mesmo relógio.
// Relógio mestre = posição do áudio (PlayerAudio); o vídeo é corrigido se |Δ| > 40 ms.
// Expõe window.rocklabPlayer para diagnóstico/medição automática (aceite da F3.1).
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import WaveSurfer from 'wavesurfer.js';
import type { NavProps } from '../App';
import { api, fmtDuration, type SongDetail, type TabData } from '../api';
import { PlayerAudio } from '../player/audioEngine';
import { TabView, type TabProbeApi } from '../player/TabView';
import { CifraView, type CifraProbeApi } from '../player/CifraView';

interface SyncPoint {
  t: number;
  audio: number;
  video: number;
  driftMs: number;
}
interface MeasureResult {
  points: SyncPoint[];
  maxAbsMs: number;
  ok: boolean;
  offsetMs: number;
}
interface LiveState {
  audio: number;
  video: number;
  driftMs: number;
  corrections: number;
}
interface TabPoint {
  t: number;
  cursorTime: number;
  driftMs: number;
  slot: number;
  bar: number;
  solo: boolean;
  active: number;
  highlighted: number;
  hlOk: boolean;
}
interface TabMeasureResult {
  points: TabPoint[];
  maxAbsMs: number;
  ok: boolean;
  soloCheck: { bar: number; t: number; active: number; highlighted: number; ok: boolean } | null;
  hlMismatch: number;
  pointsOk: number;
}
interface CifraPoint {
  t: number;
  expLine: number | null;
  domLine: number | null;
  expChord: string | null;
  domChord: string | null;
  panelChord: string | null;
  lineOk: boolean;
  chordOk: boolean;
  panelOk: boolean;
}
interface CifraMeasureResult {
  points: CifraPoint[];
  ok: boolean;
  lineOkCount: number;
  chordOkCount: number;
  instrumentalCheck: { t: number; chordName: string; domChord: string | null; domLine: number | null; ok: boolean } | null;
  chordChangeCheck: { t: number; chordName: string; domChord: string | null; ok: boolean } | null;
  shapeNow: string | null;
}

type PlayerTabKind = 'cifra' | 'tab';
const TAB_PREF_KEY = 'rocklab.playerTab';

interface MixerState {
  mix: number;
  guitar: number;
  vocals: number;
}
interface StretchPoint {
  t: number;
  audio: number;
  wall: number;
  scaledRate: number;
  tabInverse: number | null;
  tabDriftMs: number | null;
  videoDriftMs: number;
  cifraLineOk: boolean;
  cifraChordOk: boolean;
}
interface StretchMeasureResult {
  points: StretchPoint[];
  ok: boolean;
  tabMounted: boolean;
  maxTabDriftMs: number | null;
  maxVideoDriftMs: number;
  rateMin: number;
  rateMax: number;
  cifraOkCount: number;
}
interface LoopMeasureResult {
  ok: boolean;
  bpm: number;
  loopASec: number;
  loopBSec: number;
  loopLenSec: number;
  wraps: number;
  expectedMs: number;
  intervalsMs: number[];
  maxIntervalErrMs: number;
  totalDriftMs: number;
  sampleRate: number;
}

type SourceKind = 'mix' | 'guitar';

const DRIFT_LIMIT_MS = 40;
// correção do vídeo durante a reprodução: busca dura acima de 300 ms; senão ajuste suave de velocidade
const HARD_SEEK_S = 0.4;
const DEAD_ZONE_S = 0.025;
// o vídeo do player é video_mute.mp4 (sem faixa de áudio): mexer na velocidade não afeta o som nem
// reconfigura resampler, então dá para alcançar rápido após um seek durante a reprodução.
const MAX_RATE_DELTA = 0.25;
const RATE_GAIN = 2.0;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function seekVideo(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    const vd = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : t;
    const target = clamp(t, 0, vd);
    if (Math.abs(v.currentTime - target) < 0.001) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      v.removeEventListener('seeked', finish);
      resolve();
    };
    v.addEventListener('seeked', finish);
    v.currentTime = target;
    window.setTimeout(finish, 600);
  });
}

export function PlayerPage({ id, navigate }: NavProps & { id: string }) {
  const [song, setSong] = useState<SongDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMsg, setLoadingMsg] = useState<string | null>('carregando música…');
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [duration, setDuration] = useState(0);
  const [offsetMs, setOffsetMs] = useState(0);
  const [hasGuitar, setHasGuitar] = useState(false);
  const [source, setSource] = useState<SourceKind>('mix');
  const [debugOpen, setDebugOpen] = useState(false);
  const [live, setLive] = useState<LiveState>({ audio: 0, video: 0, driftMs: 0, corrections: 0 });
  const [measure, setMeasure] = useState<MeasureResult | null>(null);
  const [measuringBusy, setMeasuringBusy] = useState(false);
  const [tabData, setTabData] = useState<TabData | null>(null);
  const [tabError, setTabError] = useState<string | null>(null);
  const [tabMeasure, setTabMeasure] = useState<TabMeasureResult | null>(null);
  const [tabMeasuring, setTabMeasuring] = useState(false);
  const [cifraMeasure, setCifraMeasure] = useState<CifraMeasureResult | null>(null);
  const [cifraMeasuring, setCifraMeasuring] = useState(false);
  // F3.4: estudo ativo — velocidade, loop A–B, mixer
  const [speed, setSpeed] = useState(1);
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [mixer, setMixer] = useState<MixerState>({ mix: 1, guitar: 0, vocals: 0 });
  const [hasVocals, setHasVocals] = useState(false);
  const [stretchMeasure, setStretchMeasure] = useState<StretchMeasureResult | null>(null);
  const [stretchBusy, setStretchBusy] = useState(false);
  const [loopMeasure, setLoopMeasure] = useState<LoopMeasureResult | null>(null);
  const [loopBusy, setLoopBusy] = useState(false);
  const [engInfo, setEngInfo] = useState<{ mode: string; speed: number; rawPos: number; loops: number; loop: string; rms: number }>({
    mode: 'direct',
    speed: 1,
    rawPos: 0,
    loops: 0,
    loop: '—',
    rms: 0,
  });
  const [playerTab, setPlayerTabState] = useState<PlayerTabKind>(() => {
    const saved = typeof window !== 'undefined' ? window.localStorage.getItem(TAB_PREF_KEY) : null;
    return saved === 'tab' || saved === 'cifra' ? saved : 'cifra';
  });
  // Cifra sempre montada (barata); Tablatura monta na primeira vez que é aberta (AlphaTab é pesado)
  const [mountedTabs, setMountedTabs] = useState<{ cifra: boolean; tab: boolean }>(() => ({
    cifra: true,
    tab: playerTab === 'tab',
  }));

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const waveRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const audioRef = useRef<PlayerAudio | null>(null);
  const rafRef = useRef(0);
  const offsetRef = useRef(0);
  const sourceRef = useRef<SourceKind>('mix');
  const debugRef = useRef(false);
  const liveRef = useRef<LiveState>({ audio: 0, video: 0, driftMs: 0, corrections: 0 });
  const lastUiRef = useRef(0);
  const lastCorrectionRef = useRef(0);
  const patchTimer = useRef<number | null>(null);
  const actionsRef = useRef<Record<string, (...args: never[]) => unknown>>({});
  const seekResumeRef = useRef(0); // token: busca durante a reprodução pausa os dois e retoma alinhado
  const tabApiRef = useRef<TabProbeApi | null>(null);
  const cifraApiRef = useRef<CifraProbeApi | null>(null);
  const playerTabRef = useRef<PlayerTabKind>(playerTab);
  const speedRef = useRef(1);
  const loopARef = useRef<number | null>(null);
  const loopBRef = useRef<number | null>(null);
  const loopEnabledRef = useRef(false);
  const mixerRef = useRef<MixerState>({ mix: 1, guitar: 0, vocals: 0 });
  const prevAudioRef = useRef(0);
  const waveWrapRef = useRef<HTMLDivElement | null>(null);
  const engInfoRef = useRef(engInfo);
  engInfoRef.current = engInfo;
  const tabPrefSavedRef = useRef<boolean>(
    typeof window !== 'undefined' && window.localStorage.getItem(TAB_PREF_KEY) !== null,
  );

  // ---------------------------------------------------------------- abas Cifra ↔ Tablatura (F3.3)
  // A troca só muda qual painel aparece: o relógio/áudio vive aqui e não é tocado.
  const applyTab = useCallback((k: PlayerTabKind, save = true) => {
    playerTabRef.current = k;
    setPlayerTabState(k);
    setMountedTabs((m) => (m[k] ? m : { ...m, [k]: true }));
    if (save) {
      tabPrefSavedRef.current = true;
      try {
        window.localStorage.setItem(TAB_PREF_KEY, k);
      } catch {
        /* armazenamento indisponível */
      }
    }
  }, []);

  // ---------------------------------------------------------------- carga do áudio + waveform
  useEffect(() => {
    let cancelled = false;
    let ws: WaveSurfer | null = null;
    let eng: PlayerAudio | null = null;
    (async () => {
      try {
        // F3.2: tablatura em paralelo com o decode do áudio
        const tabPromise = api
          .getTab(id)
          .then((t) => {
            if (!cancelled) {
              setTabData(t);
              setTabError(null);
            }
          })
          .catch((e) => {
            if (!cancelled) setTabError(e instanceof Error ? e.message : String(e));
          });
        const s = await api.getSong(id);
        if (cancelled) return;
        setSong(s);
        setOffsetMs(s.offsetMs);
        offsetRef.current = s.offsetMs;
        // F3.3: sem preferência salva, abre na Cifra quando há letra; senão na Tablatura
        if (!tabPrefSavedRef.current) {
          applyTab(s.lyrics.length > 0 ? 'cifra' : 'tab', false);
        }
        const hasMix = s.assets.some((a) => a.kind === 'MIX');
        const hasVideo = s.assets.some((a) => a.kind === 'VIDEO' || a.kind === 'VIDEO_MUTE');
        const guitar = s.assets.some((a) => a.kind === 'GUITAR');
        setHasGuitar(guitar);
        const vocals = s.assets.some((a) => a.kind === 'VOCALS');
        setHasVocals(vocals);
        if (s.status !== 'ready' || !hasMix || !hasVideo) {
          setError('Esta música ainda não tem VIDEO/MIX em cache (ou não está pronta). Abra a ficha da música e reprocesse.');
          setLoadingMsg(null);
          return;
        }
        eng = new PlayerAudio();
        audioRef.current = eng;
        setLoadingMsg('decodificando o mix (Web Audio)…');
        await eng.loadTrack('mix', `/api/songs/${id}/stream/mix`);
        if (cancelled) {
          eng.dispose();
          return;
        }
        if (guitar) {
          setLoadingMsg('decodificando o stem da guitarra…');
          await eng.loadTrack('guitar', `/api/songs/${id}/stream/guitar`);
          if (cancelled) {
            eng.dispose();
            return;
          }
        }
        if (vocals) {
          setLoadingMsg('decodificando o stem da voz…');
          await eng.loadTrack('vocals', `/api/songs/${id}/stream/vocals`);
          if (cancelled) {
            eng.dispose();
            return;
          }
        }
        const initMixer: MixerState = { mix: 1, guitar: 0, vocals: 0 };
        mixerRef.current = initMixer;
        setMixer(initMixer);
        eng.setTrackGains({ mix: initMixer.mix, guitar: initMixer.guitar, vocals: initMixer.vocals });
        eng.onEnded = () => setPlaying(false);
        setDuration(eng.duration);
        setLoadingMsg('desenhando a waveform…');
        if (waveRef.current) {
          const peaks = eng.peaks('mix', 1600);
          ws = WaveSurfer.create({
            container: waveRef.current,
            peaks: [peaks],
            duration: eng.duration,
            height: 84,
            normalize: true,
            fillParent: true,
            waveColor: '#98a2b3',
            progressColor: '#e0392b',
            cursorColor: '#ff6a3d',
            cursorWidth: 2,
            interact: true,
            dragToSeek: true,
          });
          wsRef.current = ws;
          ws.on('interaction', (newTime: number) => {
            const fn = actionsRef.current['seek'] as ((t: number) => void) | undefined;
            fn?.(newTime);
          });
        }
        setReady(true);
        setLoadingMsg(null);
        void tabPromise;
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setLoadingMsg(null);
        }
      }
    })();
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafRef.current);
      ws?.destroy();
      wsRef.current = null;
      audioRef.current?.dispose();
      audioRef.current = null;
    };
  }, [id]);

  // ---------------------------------------------------------------- ações do transporte
  const doSeek = useCallback((t: number) => {
    const eng = audioRef.current;
    if (!eng) return;
    const clamped = clamp(t, 0, eng.duration);
    const v = videoRef.current;
    const wasPlaying = eng.isPlaying();
    const token = ++seekResumeRef.current;
    if (wasPlaying) {
      eng.pause(); // pausa junto: durante o seek o vídeo leva ~100 ms para retomar o decode
      setPlaying(false);
    }
    eng.seek(clamped);
    setPos(clamped);
    const targetV = (() => {
      if (!v) return 0;
      const vd = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : clamped;
      return clamp(clamped + offsetRef.current / 1000, 0, vd);
    })();
    if (v) {
      if (wasPlaying) {
        void seekVideo(v, targetV).then(() => {
          if (token === seekResumeRef.current && audioRef.current && !audioRef.current.isPlaying()) {
            const fn = actionsRef.current['play'] as (() => void) | undefined;
            fn?.();
          }
        });
      } else {
        v.currentTime = targetV;
      }
    }
    wsRef.current?.setTime(clamped);
    lastCorrectionRef.current = performance.now();
  }, []);

  const pauseAll = useCallback(() => {
    seekResumeRef.current++;
    const eng = audioRef.current;
    if (eng?.isPlaying()) eng.pause();
    videoRef.current?.pause();
    setPlaying(false);
  }, []);

  const playAll = useCallback(async () => {
    const eng = audioRef.current;
    if (!eng) return;
    await eng.play();
    setPlaying(true);
    const v = videoRef.current;
    if (v) {
      try {
        await v.play();
      } catch {
        /* autoplay bloqueado: o loop tenta de novo */
      }
    }
  }, []);

  const togglePlay = useCallback(async () => {
    const eng = audioRef.current;
    if (!eng) return;
    if (eng.isPlaying()) pauseAll();
    else await playAll();
  }, [pauseAll, playAll]);

  // F3.4: mixer (faders mix/guitarra/voz), velocidade e loop A–B
  const applyMixer = useCallback((next: Partial<MixerState>) => {
    const cur = mixerRef.current;
    const merged: MixerState = {
      mix: clamp(next.mix ?? cur.mix, 0, 1),
      guitar: clamp(next.guitar ?? cur.guitar, 0, 1),
      vocals: clamp(next.vocals ?? cur.vocals, 0, 1),
    };
    mixerRef.current = merged;
    setMixer(merged);
    audioRef.current?.setTrackGains({ mix: merged.mix, guitar: merged.guitar, vocals: merged.vocals });
    // compat: "fonte" para o diagnóstico (mix / guitarra / mistura)
    const kind: SourceKind = merged.mix >= 0.5 && merged.guitar < 0.25 ? 'mix' : merged.guitar >= 0.5 && merged.mix < 0.25 ? 'guitar' : 'mix';
    sourceRef.current = kind;
    setSource(kind);
  }, []);

  const applySource = useCallback(
    (kind: SourceKind) => {
      const eng = audioRef.current;
      if (!eng) return;
      if (kind === 'guitar' && !eng.hasTrack('guitar')) return;
      applyMixer(kind === 'guitar' ? { mix: 0, guitar: 1, vocals: 0 } : { mix: 1, guitar: 0, vocals: 0 });
    },
    [applyMixer],
  );

  const applySpeed = useCallback((v: number) => {
    const s = clamp(Math.round(v * 100) / 100, 0.5, 1);
    speedRef.current = s;
    setSpeed(s);
    audioRef.current?.setSpeed(s);
  }, []);

  const applyLoop = useCallback((a: number | null, b: number | null, enabled: boolean) => {
    const dur = audioRef.current?.duration ?? 0;
    let na = a == null ? null : clamp(a, 0, dur);
    let nb = b == null ? null : clamp(b, 0, dur);
    if (na != null && nb != null && nb <= na + 0.05) nb = null;
    const en = enabled && na != null && nb != null;
    loopARef.current = na;
    loopBRef.current = nb;
    loopEnabledRef.current = en;
    setLoopA(na);
    setLoopB(nb);
    setLoopEnabled(en);
    audioRef.current?.setLoop(na, nb, en);
  }, []);

  /** atualiza só o estado dos marcadores (arrasto na waveform); o motor recebe no pointerup */
  const previewLoop = useCallback((a: number | null, b: number | null) => {
    loopARef.current = a;
    loopBRef.current = b;
    setLoopA(a);
    setLoopB(b);
  }, []);

  const twoBarsSec = useCallback(() => {
    const bpm = song?.transcription?.bpm ?? 110;
    const ts = song?.transcription?.timeSignature ?? '4/4';
    const beats = Number(ts.split('/')[0]) || 4;
    return (2 * beats * 60) / Math.max(30, bpm);
  }, [song]);

  const markLoopA = useCallback(() => {
    const eng = audioRef.current;
    if (!eng) return;
    const p = Math.round(eng.getPosition() * 100) / 100;
    const b = loopBRef.current;
    if (b != null && b <= p + 0.1) applyLoop(p, null, false);
    else applyLoop(p, b, b != null);
  }, [applyLoop]);

  const markLoopB = useCallback(() => {
    const eng = audioRef.current;
    if (!eng) return;
    const p = Math.round(eng.getPosition() * 100) / 100;
    let a = loopARef.current;
    if (a == null) a = Math.max(0, Math.round((p - twoBarsSec()) * 100) / 100);
    if (p <= a + 0.2) return;
    applyLoop(a, p, true);
  }, [applyLoop, twoBarsSec]);

  const toggleLoop = useCallback(() => {
    applyLoop(loopARef.current, loopBRef.current, !loopEnabledRef.current);
  }, [applyLoop]);

  const clearLoop = useCallback(() => {
    applyLoop(null, null, false);
  }, [applyLoop]);

  const startLoopDrag = (which: 'a' | 'b') => (e: ReactPointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    const pid = e.pointerId;
    try {
      el.setPointerCapture(pid);
    } catch {
      /* ok */
    }
    const onMove = (ev: PointerEvent) => {
      const w = waveWrapRef.current;
      if (!w) return;
      const r = w.getBoundingClientRect();
      const frac = clamp((ev.clientX - r.left) / Math.max(1, r.width), 0, 1);
      const t = Math.round(frac * (audioRef.current?.duration ?? 0) * 100) / 100;
      const a = loopARef.current;
      const b = loopBRef.current;
      if (which === 'a') previewLoop(clamp(t, 0, (b ?? duration) - 0.05), b);
      else previewLoop(a ?? 0, clamp(t, (a ?? 0) + 0.05, duration));
    };
    const onUp = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      applyLoop(loopARef.current, loopBRef.current, loopEnabledRef.current);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  };

  const applyOffset = useCallback(
    (ms: number) => {
      const v = Math.round(clamp(ms, -5000, 5000));
      offsetRef.current = v;
      setOffsetMs(v);
      if (patchTimer.current) window.clearTimeout(patchTimer.current);
      patchTimer.current = window.setTimeout(() => {
        api.updateSong(id, { offsetMs: v }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
      }, 350);
    },
    [id],
  );

  // ---------------------------------------------------------------- loop rAF: relógio + correção do vídeo
  useEffect(() => {
    if (!ready) return;
    let stop = false;
    const tick = () => {
      if (stop) return;
      const eng = audioRef.current;
      const v = videoRef.current;
      if (eng && v) {
        const audioPos = eng.getPosition();
        const off = offsetRef.current / 1000;
        const sp = speedRef.current; // velocidade base do vídeo acompanha o time-stretch
        const vdFull = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : Math.max(0, eng.duration + off);
        const target = clamp(audioPos + off, 0, vdFull);
        const drift = v.currentTime - target;
        const now = performance.now();
        let wrapped = false;
        if (eng.isPlaying() && audioPos < prevAudioRef.current - 0.25) wrapped = true; // loop A–B voltou para A
        prevAudioRef.current = audioPos;
        if (eng.isPlaying()) {
          if (v.paused && !v.ended && v.readyState >= 2) void v.play().catch(() => {});
          if (wrapped) {
            // loop voltou para A: reposiciona o vídeo imediatamente (sem pausar o áudio)
            if (v.readyState >= 1) {
              v.currentTime = target;
              lastCorrectionRef.current = 0;
              eng.countCorrection();
            }
          } else if (Math.abs(drift) > HARD_SEEK_S) {
            // erro grande (ex.: depois de pausa longa/aba oculta): busca dura, com cooldown
            if (now - lastCorrectionRef.current > 800 && v.readyState >= 2) {
              v.currentTime = target;
              lastCorrectionRef.current = now;
              eng.countCorrection();
            }
            v.playbackRate = sp;
          } else if (Math.abs(drift) > DEAD_ZONE_S) {
            // erro pequeno: alcança sem buscar (buscar trava o decoder do vídeo ~50 ms e realimenta o erro).
            const rate = clamp(sp * (1 - drift * RATE_GAIN), 0.25, 2);
            if (Math.abs(v.playbackRate - rate) > 0.002) v.playbackRate = rate;
          } else if (Math.abs(v.playbackRate - sp) > 0.002) {
            v.playbackRate = sp;
          }
        } else {
          if (!v.paused) v.pause();
          if (Math.abs(v.playbackRate - sp) > 0.002) v.playbackRate = sp;
          if (Math.abs(drift) > 0.010 && now - lastCorrectionRef.current > 120 && v.readyState >= 1) {
            v.currentTime = target;
            lastCorrectionRef.current = now;
          }
        }
        liveRef.current = { audio: audioPos, video: v.currentTime, driftMs: drift * 1000, corrections: eng.getCorrections() };
        if (now - lastUiRef.current > 80) {
          lastUiRef.current = now;
          setPos(audioPos);
          wsRef.current?.setTime(audioPos);
          if (debugRef.current) {
            setLive({ ...liveRef.current });
            const info = eng.getEngineInfo();
            const lp = eng.getLoop();
            setEngInfo({
              mode: info.mode,
              speed: info.speed,
              rawPos: info.rawPos,
              loops: info.loops,
              loop: lp.a != null && lp.b != null ? `${lp.a.toFixed(2)}–${lp.b.toFixed(2)}${lp.enabled ? '' : ' (off)'}` : '—',
              rms: eng.getRms(),
            });
          }
        }
      }
      rafRef.current = window.requestAnimationFrame(tick);
    };
    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      stop = true;
      window.cancelAnimationFrame(rafRef.current);
    };
  }, [ready]);

  // ---------------------------------------------------------------- medição de sincronia (aceite)
  const runMeasure = useCallback(async (): Promise<MeasureResult | null> => {
    const eng = audioRef.current;
    const v = videoRef.current;
    if (!eng || !v) return null;
    setMeasuringBusy(true);
    const savedPos = eng.getPosition();
    const wasPlaying = eng.isPlaying();
    if (wasPlaying) pauseAll();
    await new Promise((r) => window.setTimeout(r, 150));
    const off = offsetRef.current / 1000;
    const vd = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : eng.duration;
    const total = Math.min(eng.duration, vd - Math.max(0, off));
    const points: SyncPoint[] = [];
    for (let i = 0; i < 10; i++) {
      const t = (total * (i + 0.5)) / 10;
      eng.seek(t);
      await seekVideo(v, t + off);
      await new Promise((r) => window.setTimeout(r, 90));
      const audio = eng.getPosition();
      const video = v.currentTime;
      points.push({ t, audio, video, driftMs: (video - (audio + off)) * 1000 });
    }
    eng.seek(savedPos);
    await seekVideo(v, savedPos + off);
    if (wasPlaying) await playAll();
    const maxAbsMs = Math.max(...points.map((p) => Math.abs(p.driftMs)));
    const res: MeasureResult = { points, maxAbsMs, ok: maxAbsMs <= DRIFT_LIMIT_MS, offsetMs: offsetRef.current };
    setMeasure(res);
    setMeasuringBusy(false);
    return res;
  }, [pauseAll, playAll]);

  // ---------------------------------------------------------------- medição do cursor da tablatura (aceite F3.2)
  const runMeasureTab = useCallback(async (): Promise<TabMeasureResult | null> => {
    const eng = audioRef.current;
    const tabApi = tabApiRef.current;
    if (!eng || !tabApi) return null;
    setTabMeasuring(true);
    const savedPos = eng.getPosition();
    const wasPlaying = eng.isPlaying();
    if (wasPlaying) pauseAll();
    await new Promise((r) => window.setTimeout(r, 150));
    // amostra ao longo do trecho NOTADO (o áudio pode continuar além da tablatura, ex.: outro ao vivo)
    const range = tabApi.getTimeRange();
    const start = Math.max(0, range.start);
    const total = Math.max(0.5, Math.min(eng.duration, range.end) - start);
    const points: TabPoint[] = [];
    for (let i = 0; i < 10; i++) {
      const t = start + (total * (i + 0.5)) / 10;
      eng.seek(t);
      await new Promise((r) => window.setTimeout(r, 170));
      const p = tabApi.probeCursor();
      if (!p) continue;
      points.push({
        t,
        cursorTime: p.inverseTime,
        driftMs: p.driftMs,
        slot: p.slot,
        bar: p.bar,
        solo: p.solo,
        active: p.active.length,
        highlighted: p.highlighted,
        hlOk: p.hlInBeatBounds,
      });
    }
    // trecho de solo (compasso sem acorde): o destaque tem de continuar correto
    let soloCheck: TabMeasureResult['soloCheck'] = null;
    const cand = tabApi.getSoloCandidate();
    if (cand) {
      eng.seek(cand.t);
      await new Promise((r) => window.setTimeout(r, 200));
      const p = tabApi.probeCursor();
      if (p) {
        soloCheck = {
          bar: p.bar,
          t: cand.t,
          active: p.active.length,
          highlighted: p.highlighted,
          ok: p.solo && p.active.length > 0 && p.highlighted === p.active.length && p.hlInBeatBounds,
        };
      }
    }
    eng.seek(savedPos);
    if (wasPlaying) await playAll();
    const maxAbsMs = points.length ? Math.max(...points.map((p) => Math.abs(p.driftMs))) : Infinity;
    const hlMismatch = points.filter((p) => p.active > 0 && p.highlighted !== p.active).length;
    const pointsOk = points.filter((p) => p.hlOk && (p.active === 0 || p.highlighted > 0)).length;
    const res: TabMeasureResult = {
      points,
      maxAbsMs,
      ok: points.length === 10 && maxAbsMs <= DRIFT_LIMIT_MS && hlMismatch === 0 && (soloCheck ? soloCheck.ok : true),
      soloCheck,
      hlMismatch,
      pointsOk,
    };
    setTabMeasure(res);
    setTabMeasuring(false);
    return res;
  }, [pauseAll, playAll]);

  // ---------------------------------------------------------------- medição da aba Cifra (aceite F3.3)
  const runMeasureCifra = useCallback(async (): Promise<CifraMeasureResult | null> => {
    const eng = audioRef.current;
    const cifra = cifraApiRef.current;
    if (!eng || !cifra) return null;
    setCifraMeasuring(true);
    const savedPos = eng.getPosition();
    const wasPlaying = eng.isPlaying();
    if (wasPlaying) pauseAll();
    await new Promise((r) => window.setTimeout(r, 150));
    const range = cifra.getRange();
    const start = Math.max(0, range.start);
    const end = Math.min(eng.duration, Math.max(range.end, range.start + 1));
    const total = Math.max(0.5, end - start);
    const points: CifraPoint[] = [];
    const readAt = async (t: number) => {
      eng.seek(t);
      await new Promise((r) => window.setTimeout(r, 190));
      return cifra.probeCifra();
    };
    for (let i = 0; i < 10; i++) {
      const t = start + (total * (i + 0.5)) / 10;
      const pr = await readAt(t);
      if (!pr) continue;
      points.push({
        t,
        expLine: pr.expected.lineSeq,
        domLine: pr.dom.activeLineSeq,
        expChord: pr.expected.chordName,
        domChord:
          pr.dom.activeChordCount === 0
            ? null
            : pr.dom.activeChordCount === 1
              ? pr.dom.activeChordNames[0]!
              : pr.dom.activeChordNames.join('|'),
        panelChord: pr.dom.panelChordName,
        lineOk: pr.lineOk,
        chordOk: pr.chordOk,
        panelOk: pr.panelOk,
      });
    }
    const checks = cifra.getChecks();
    let instrumentalCheck: CifraMeasureResult['instrumentalCheck'] = null;
    if (checks.instrumental) {
      const c = checks.instrumental;
      const pr = await readAt(c.t);
      if (pr) {
        instrumentalCheck = {
          t: c.t,
          chordName: c.chordName,
          domChord: pr.dom.activeChordCount === 1 ? pr.dom.activeChordNames[0]! : null,
          domLine: pr.dom.activeLineSeq,
          ok:
            pr.lineOk &&
            pr.chordOk &&
            pr.panelOk &&
            pr.dom.activeLineCount === 0 &&
            pr.dom.activeChordCount === 1 &&
            pr.dom.activeChordNames[0] === c.chordName,
        };
      }
    }
    let chordChangeCheck: CifraMeasureResult['chordChangeCheck'] = null;
    if (checks.chordChange) {
      const c = checks.chordChange;
      const pr = await readAt(c.t);
      if (pr) {
        chordChangeCheck = {
          t: c.t,
          chordName: c.chordName,
          domChord: pr.dom.activeChordCount === 1 ? pr.dom.activeChordNames[0]! : null,
          ok: pr.lineOk && pr.chordOk && pr.panelOk && pr.dom.activeChordCount === 1 && pr.dom.activeChordNames[0] === c.chordName,
        };
      }
    }
    eng.seek(savedPos);
    if (wasPlaying) await playAll();
    const lineOkCount = points.filter((q) => q.lineOk).length;
    const chordOkCount = points.filter((q) => q.chordOk && q.panelOk).length;
    const res: CifraMeasureResult = {
      points,
      ok:
        points.length === 10 &&
        lineOkCount === 10 &&
        chordOkCount === 10 &&
        (instrumentalCheck ? instrumentalCheck.ok : true) &&
        (chordChangeCheck ? chordChangeCheck.ok : true),
      lineOkCount,
      chordOkCount,
      instrumentalCheck,
      chordChangeCheck,
      shapeNow: cifra.getState().shapeFrets,
    };
    setCifraMeasure(res);
    setCifraMeasuring(false);
    return res;
  }, [pauseAll, playAll]);

  // ---------------------------------------------------------------- medição em 50% (aceite F3.4)
  // Toca a 50% em 10 pontos (seek → play 650 ms → lê relógio do worklet): compara o cursor da tab
  // (tempo reconstruído do pixel), a linha/acorde da cifra no DOM, o vídeo e a taxa do relógio
  // (avanço em tempo-fonte por segundo de parede ≈ 0,5).
  const runMeasureStretch = useCallback(async (): Promise<StretchMeasureResult | null> => {
    const eng = audioRef.current;
    if (!eng) return null;
    setStretchBusy(true);
    const savedPos = eng.getPosition();
    const wasPlaying = eng.isPlaying();
    const savedSpeed = speedRef.current;
    const prevTab = playerTabRef.current;
    if (wasPlaying) pauseAll();
    // garante a aba Tablatura montada/medida (AlphaTab leva ~4 s na primeira vez)
    if (!tabApiRef.current?.getState().ready) {
      applyTab('tab', false);
      for (let i = 0; i < 120 && !tabApiRef.current?.getState().ready; i++) await new Promise((r) => window.setTimeout(r, 100));
    }
    await new Promise((r) => window.setTimeout(r, 150));
    // amostra no trecho em que a tablatura ANDA (no Simple Man a cifra/letra vai até 7:05 e a tab até 6:12)
    const cRange = cifraApiRef.current?.getRange() ?? { start: 0, end: eng.duration };
    const tRange = tabApiRef.current?.getTimeRange();
    let start = Math.max(0, cRange.start, tRange ? tRange.start : 0);
    let end = Math.min(eng.duration, Math.max(cRange.end, start + 1), tRange ? tRange.end : eng.duration);
    if (end <= start + 0.5) {
      start = Math.max(0, tRange ? tRange.start : 0);
      end = Math.min(eng.duration, tRange ? tRange.end : eng.duration);
    }
    const total = Math.max(0.5, end - start);
    applySpeed(0.5);
    const points: StretchPoint[] = [];
    for (let i = 0; i < 10; i++) {
      const t = start + (total * (i + 0.5)) / 10;
      eng.seek(t);
      await new Promise((r) => window.setTimeout(r, 100));
      const wallStart = performance.now();
      await playAll();
      await new Promise((r) => window.setTimeout(r, 650));
      const audio = eng.getPosition();
      const wall = (performance.now() - wallStart) / 1000;
      pauseAll();
      await new Promise((r) => window.setTimeout(r, 50));
      const scaled = (audio - t) / Math.max(0.05, wall);
      const tp = tabApiRef.current?.probeCursor();
      const tabInverse = tp && Number.isFinite(tp.inverseTime) ? tp.inverseTime : null;
      const tabDriftMs = tabInverse == null ? null : (tabInverse - audio) * 1000;
      const cp = cifraApiRef.current?.probeCifra();
      const v = videoRef.current;
      const videoDriftMs = v ? (v.currentTime - (audio + offsetRef.current / 1000)) * 1000 : 0;
      points.push({
        t,
        audio,
        wall,
        scaledRate: scaled,
        tabInverse,
        tabDriftMs,
        videoDriftMs,
        cifraLineOk: cp ? cp.lineOk : true,
        cifraChordOk: cp ? cp.chordOk && cp.panelOk : true,
      });
    }
    applySpeed(savedSpeed);
    eng.seek(savedPos);
    if (wasPlaying) await playAll();
    if (prevTab !== playerTabRef.current) applyTab(prevTab, false);
    setStretchBusy(false);
    const tabDrifts = points.map((q) => q.tabDriftMs).filter((x): x is number => x != null);
    const maxTabDriftMs = tabDrifts.length ? Math.max(...tabDrifts.map(Math.abs)) : null;
    const maxVideoDriftMs = Math.max(...points.map((q) => Math.abs(q.videoDriftMs)));
    const rates = points.map((q) => q.scaledRate);
    const rateMin = Math.min(...rates);
    const rateMax = Math.max(...rates);
    const cifraOkCount = points.filter((q) => q.cifraLineOk && q.cifraChordOk).length;
    const res: StretchMeasureResult = {
      points,
      ok:
        points.length === 10 &&
        maxTabDriftMs != null &&
        maxTabDriftMs <= DRIFT_LIMIT_MS &&
        cifraOkCount === 10 &&
        rateMin >= 0.42 &&
        rateMax <= 0.58,
      tabMounted: maxTabDriftMs != null,
      maxTabDriftMs,
      maxVideoDriftMs,
      rateMin,
      rateMax,
      cifraOkCount,
    };
    setStretchMeasure(res);
    return res;
  }, [pauseAll, playAll, applyTab, applySpeed]);

  // ---------------------------------------------------------------- loop A–B: 10 repetições de 2 compassos (aceite F3.4)
  const runMeasureLoop = useCallback(async (): Promise<LoopMeasureResult | null> => {
    const eng = audioRef.current;
    if (!eng) return null;
    setLoopBusy(true);
    const bpm = song?.transcription?.bpm ?? 110;
    const ts = song?.transcription?.timeSignature ?? '4/4';
    const beatsPerBar = Number(ts.split('/')[0]) || 4;
    const barSec = (beatsPerBar * 60) / bpm;
    const loopLen = 2 * barSec;
    const dur = eng.duration;
    let a = Math.min(20, Math.max(1, dur * 0.1));
    let b = a + loopLen;
    if (b > dur - 1) {
      a = Math.max(1, dur - loopLen - 2);
      b = a + loopLen;
    }
    const savedPos = eng.getPosition();
    const wasPlaying = eng.isPlaying();
    const savedSpeed = speedRef.current;
    const savedLoop = { a: loopARef.current, b: loopBRef.current, enabled: loopEnabledRef.current };
    if (wasPlaying) pauseAll();
    await new Promise((r) => window.setTimeout(r, 100));
    applySpeed(1);
    applyLoop(a, b, true);
    eng.clearWrapEvents();
    eng.seek(a);
    await new Promise((r) => window.setTimeout(r, 120));
    const sr = eng.context?.sampleRate ?? 48000;
    const loopFrames = Math.round(b * sr) - Math.round(a * sr);
    const targetWraps = 11;
    await playAll();
    const deadline = performance.now() + (loopLen * (targetWraps + 1) + 6) * 1000;
    while (eng.getLoopCount() < targetWraps && performance.now() < deadline) {
      await new Promise((r) => window.setTimeout(r, 150));
    }
    pauseAll();
    const evs = eng
      .getWrapEvents()
      .filter((e) => e.loopIndex >= 1 && e.loopIndex <= targetWraps + 1)
      .sort((x, y) => x.outSamples - y.outSamples);
    const cuts = [0, ...evs.map((e) => e.outSamples)];
    const intervalsMs: number[] = [];
    for (let i = 1; i < cuts.length; i++) intervalsMs.push(((cuts[i]! - cuts[i - 1]!) / sr) * 1000);
    const expectedMs = (loopFrames / sr) * 1000;
    const maxIntervalErrMs = intervalsMs.length ? Math.max(...intervalsMs.map((v) => Math.abs(v - expectedMs))) : Infinity;
    const totalDriftMs = cuts.length >= 3 ? ((cuts[cuts.length - 1]! - cuts[0]!) / sr) * 1000 - (cuts.length - 1) * expectedMs : Infinity;
    const res: LoopMeasureResult = {
      ok: evs.length >= targetWraps && maxIntervalErrMs <= 2 && Math.abs(totalDriftMs) <= 2,
      bpm,
      loopASec: a,
      loopBSec: b,
      loopLenSec: loopLen,
      wraps: evs.length,
      expectedMs,
      intervalsMs,
      maxIntervalErrMs,
      totalDriftMs,
      sampleRate: sr,
    };
    setLoopMeasure(res);
    applyLoop(savedLoop.a, savedLoop.b, savedLoop.enabled);
    applySpeed(savedSpeed);
    eng.seek(savedPos);
    if (wasPlaying) await playAll();
    setLoopBusy(false);
    return res;
  }, [song, pauseAll, playAll, applySpeed, applyLoop]);

  const getTimeCb = useCallback(() => audioRef.current?.getPosition() ?? 0, []);

  // ações mais recentes para o loop/window/teclado
  actionsRef.current = {
    seek: doSeek,
    togglePlay: () => {
      void togglePlay();
    },
    pause: pauseAll,
    play: () => {
      void playAll();
    },
    measureSync: () => runMeasure(),
    measureTabSync: () => runMeasureTab(),
    getTabState: () => tabApiRef.current?.getState() ?? null,
    probeTab: () => tabApiRef.current?.probeCursor() ?? null,
    measureCifraSync: () => runMeasureCifra(),
    getCifraState: () => cifraApiRef.current?.getState() ?? null,
    probeCifra: () => cifraApiRef.current?.probeCifra() ?? null,
    setPlayerTab: (k: string) => applyTab(k === 'tab' ? 'tab' : 'cifra'),
    getPlayerTab: () => playerTabRef.current,
    measureStretchSync: () => runMeasureStretch(),
    measureLoopReps: () => runMeasureLoop(),
    setSpeed: (v: number) => applySpeed(Number(v)),
    getSpeed: () => speedRef.current,
    setLoop: (a: number | null, b: number | null, enabled?: boolean) => applyLoop(a, b, enabled ?? true),
    getLoop: () => audioRef.current?.getLoop() ?? { a: null, b: null, enabled: false },
    setMixer: (m: Partial<MixerState>) => applyMixer(m),
    getMixer: () => mixerRef.current,
    getEngineInfo: () => audioRef.current?.getEngineInfo() ?? null,
    getRms: () => audioRef.current?.getRms() ?? 0,
    getWrapEvents: () => audioRef.current?.getWrapEvents() ?? [],
    setOffsetMs: applyOffset,
    setSource: applySource,
    getState: () => ({
      ...liveRef.current,
      playing: audioRef.current?.isPlaying() ?? false,
      offsetMs: offsetRef.current,
      source: sourceRef.current,
      duration: audioRef.current?.duration ?? 0,
      hasGuitar,
    }),
  } as unknown as Record<string, (...args: never[]) => unknown>;

  // API de diagnóstico no window (console / automação)
  useEffect(() => {
    if (!ready) return;
    const w = window as unknown as { rocklabPlayer?: unknown };
    w.rocklabPlayer = {
      seek: (t: number) => doSeek(t),
      play: () => actionsRef.current['play']?.(),
      pause: () => actionsRef.current['pause']?.(),
      togglePlay: () => actionsRef.current['togglePlay']?.(),
      getState: () => actionsRef.current['getState']?.(),
      setOffsetMs: (ms: number) => actionsRef.current['setOffsetMs']?.(ms as never),
      setSource: (k: string) => actionsRef.current['setSource']?.(k as never),
      measureSync: () => actionsRef.current['measureSync']?.(),
      measureTabSync: () => actionsRef.current['measureTabSync']?.(),
      getTabState: () => actionsRef.current['getTabState']?.(),
      probeTab: () => actionsRef.current['probeTab']?.(),
      measureCifraSync: () => actionsRef.current['measureCifraSync']?.(),
      getCifraState: () => actionsRef.current['getCifraState']?.(),
      probeCifra: () => actionsRef.current['probeCifra']?.(),
      setPlayerTab: (k: string) => actionsRef.current['setPlayerTab']?.(k as never),
      getPlayerTab: () => actionsRef.current['getPlayerTab']?.(),
      measureStretchSync: () => actionsRef.current['measureStretchSync']?.(),
      measureLoopReps: () => actionsRef.current['measureLoopReps']?.(),
      setSpeed: (v: number) => actionsRef.current['setSpeed']?.(v as never),
      getSpeed: () => actionsRef.current['getSpeed']?.(),
      setLoop: (a: number | null, b: number | null, enabled?: boolean) =>
        actionsRef.current['setLoop']?.(a as never, b as never, enabled as never),
      getLoop: () => actionsRef.current['getLoop']?.(),
      setMixer: (m: Partial<MixerState>) => actionsRef.current['setMixer']?.(m as never),
      getMixer: () => actionsRef.current['getMixer']?.(),
      getEngineInfo: () => actionsRef.current['getEngineInfo']?.(),
      getRms: () => actionsRef.current['getRms']?.(),
      getWrapEvents: () => actionsRef.current['getWrapEvents']?.(),
    };
    return () => {
      delete w.rocklabPlayer;
    };
  }, [ready, doSeek]);

  // atalhos: espaço = play/pause, ←/→ = ±5 s, D = diagnóstico
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName ?? '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return;
      if (e.code === 'Space') {
        e.preventDefault();
        actionsRef.current['togglePlay']?.();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const eng = audioRef.current;
        if (eng) doSeek(eng.getPosition() - 5);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const eng = audioRef.current;
        if (eng) doSeek(eng.getPosition() + 5);
      } else if (e.key === 'd' || e.key === 'D') {
        debugRef.current = !debugRef.current;
        setDebugOpen(debugRef.current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doSeek]);

  // ---------------------------------------------------------------- render
  if (error) {
    return (
      <section>
        <a
          className="back"
          href={`/songs/${id}`}
          onClick={(e) => {
            e.preventDefault();
            navigate(`/songs/${id}`);
          }}
        >
          ← Ficha da música
        </a>
        <div className="banner error" role="alert">
          {error}
        </div>
      </section>
    );
  }

  const tr = song?.transcription ?? null;
  // F3.1: preferir o vídeo SEM áudio (video_mute.mp4) — o player é mudo e a correção fina via
  // playbackRate não trava o pipeline do decoder como acontece com faixa de áudio presente.
  const videoAsset = song?.assets.find((a) => a.kind === 'VIDEO_MUTE') ?? song?.assets.find((a) => a.kind === 'VIDEO');
  const srcUrl = videoAsset?.url ?? `/api/songs/${id}/stream/video`;
  const waveCursorPct = duration > 0 ? (pos / duration) * 100 : 0;

  return (
    <section className="player-page">
      <a
        className="back"
        href={`/songs/${id}`}
        onClick={(e) => {
          e.preventDefault();
          navigate(`/songs/${id}`);
        }}
      >
        ← {song?.title ?? 'Ficha da música'}
      </a>

      <header className="song-head">
        <h1>{song?.title ?? '…'}</h1>
        <div className="song-meta">
          <span>{song?.artist ?? '—'}</span>
          {tr && (
            <>
              <span>·</span>
              <span>
                {tr.key.root ?? '—'} {tr.key.mode ?? ''}
              </span>
              <span>·</span>
              <span>{tr.bpm ?? '—'} BPM</span>
              <span>·</span>
              <span>afinação {tr.tuning}</span>
            </>
          )}
        </div>
      </header>

      <div className="player-media">
        <video
          ref={videoRef}
          src={srcUrl}
          muted
          playsInline
          preload="auto"
          onClick={() => {
            void togglePlay();
          }}
        />
        {loadingMsg && <div className="player-overlay">{loadingMsg}</div>}
      </div>

      <div className="wave-wrap" ref={waveWrapRef}>
        <div ref={waveRef} className="wave" />
        {/* F3.4: região e marcadores do loop A–B (arraste para ajustar) */}
        {loopA != null && loopB != null && duration > 0 && (
          <div
            className={`loop-cover ${loopEnabled ? 'on' : ''}`}
            style={{ left: `${(loopA / duration) * 100}%`, width: `${((loopB - loopA) / duration) * 100}%` }}
            aria-hidden
          />
        )}
        {loopA != null && (
          <div
            className={`loop-mark a ${loopEnabled ? 'on' : ''}`}
            style={{ left: `${duration > 0 ? (loopA / duration) * 100 : 0}%` }}
            onPointerDown={startLoopDrag('a')}
            title="Loop A (arraste para ajustar)"
          >
            <span>A</span>
          </div>
        )}
        {loopB != null && (
          <div
            className={`loop-mark b ${loopEnabled ? 'on' : ''}`}
            style={{ left: `${duration > 0 ? (loopB / duration) * 100 : 0}%` }}
            onPointerDown={startLoopDrag('b')}
            title="Loop B (arraste para ajustar)"
          >
            <span>B</span>
          </div>
        )}
        {/* cursor próprio (o do WaveSurfer é o do backend dele; este é o do nosso relógio) */}
        <div className="wave-playhead" style={{ left: `${waveCursorPct}%` }} aria-hidden />
        {ready && <div className="wave-peaks-note small muted">clique/arraste na waveform para buscar</div>}
      </div>

      <div className="transport">
        <button
          className="btn"
          type="button"
          disabled={!ready}
          onClick={() => {
            const eng = audioRef.current;
            if (eng) doSeek(eng.getPosition() - 5);
          }}
          title="−5 s (←)"
        >
          ⏪ 5 s
        </button>
        <button className="btn primary play-btn" type="button" disabled={!ready} onClick={() => void togglePlay()} title="espaço">
          {playing ? '⏸ Pausar' : '▶ Tocar'}
        </button>
        <button
          className="btn"
          type="button"
          disabled={!ready}
          onClick={() => {
            const eng = audioRef.current;
            if (eng) doSeek(eng.getPosition() + 5);
          }}
          title="+5 s (→)"
        >
          5 s ⏩
        </button>
        <span className="time mono">
          {fmtDuration(pos)} / {fmtDuration(duration)}
        </span>
        <span className="spacer" />
        <span className="seg" role="group" aria-label="fonte de áudio">
          <button type="button" className={`btn seg-btn ${source === 'mix' ? 'active' : ''}`} disabled={!ready} onClick={() => applySource('mix')}>
            Mix
          </button>
          <button
            type="button"
            className={`btn seg-btn ${source === 'guitar' ? 'active' : ''}`}
            disabled={!ready || !hasGuitar}
            onClick={() => applySource('guitar')}
            title={hasGuitar ? 'só a guitarra isolada (Demucs)' : 'sem stem de guitarra'}
          >
            Guitarra
          </button>
        </span>
      </div>

      <div className="transport offset-row">
        <label htmlFor="offset-ms" className="small muted">
          Offset vídeo ↔ áudio (ms)
        </label>
        <button className="btn" type="button" disabled={!ready} onClick={() => applyOffset(offsetMs - 50)}>
          −50
        </button>
        <button className="btn" type="button" disabled={!ready} onClick={() => applyOffset(offsetMs - 10)}>
          −10
        </button>
        <input
          id="offset-ms"
          type="number"
          className="offset-input mono"
          value={offsetMs}
          step={10}
          min={-5000}
          max={5000}
          onChange={(e) => applyOffset(Number(e.target.value) || 0)}
        />
        <button className="btn" type="button" disabled={!ready} onClick={() => applyOffset(offsetMs + 10)}>
          +10
        </button>
        <button className="btn" type="button" disabled={!ready} onClick={() => applyOffset(offsetMs + 50)}>
          +50
        </button>
        <span className="small muted">positivo = vídeo adiantado · salvo no banco ao parar de mexer</span>
      </div>

      {/* F3.4: estudo ativo — velocidade (time-stretch), loop A–B e mixer */}
      <div className="transport study-row">
        <label htmlFor="speed-range" className="small muted">
          Velocidade
        </label>
        <input
          id="speed-range"
          type="range"
          min={50}
          max={100}
          step={5}
          value={Math.round(speed * 100)}
          onChange={(e) => applySpeed(Number(e.target.value) / 100)}
          disabled={!ready}
          className="speed-range"
        />
        <span className="mono small speed-val">{Math.round(speed * 100)}%</span>
        {[100, 75, 50].map((v) => (
          <button
            key={v}
            type="button"
            className={`btn seg-btn ${Math.round(speed * 100) === v ? 'active' : ''}`}
            onClick={() => applySpeed(v / 100)}
            disabled={!ready}
          >
            {v}%
          </button>
        ))}
        <span className="small muted">50–100% sem mudar o tom (WSOLA no AudioWorklet) · vídeo, letra e cifra seguem o relógio do worklet</span>
      </div>

      <div className="transport loop-row">
        <label className="small muted">Loop A–B</label>
        <button type="button" className="btn" onClick={markLoopA} disabled={!ready} title="marcar A na posição atual">
          A
        </button>
        <button type="button" className="btn" onClick={markLoopB} disabled={!ready} title="marcar B na posição atual (sem A, cria 2 compassos para trás)">
          B
        </button>
        <button
          type="button"
          className={`btn seg-btn ${loopEnabled ? 'active' : ''}`}
          onClick={toggleLoop}
          disabled={!ready || loopA == null || loopB == null}
        >
          {loopEnabled ? '⟲ loop ligado' : '⟲ loop desligado'}
        </button>
        <button type="button" className="btn" onClick={clearLoop} disabled={!ready || (loopA == null && loopB == null)}>
          limpar
        </button>
        <span className="mono small loop-info">
          {loopA != null && loopB != null
            ? `A ${fmtDuration(loopA)} – B ${fmtDuration(loopB)} · ${(loopB - loopA).toFixed(2)} s · ≈ ${((loopB - loopA) / Math.max(0.1, twoBarsSec() / 2)).toFixed(2)} compassos`
            : loopA != null
              ? `A em ${fmtDuration(loopA)} — marque B`
              : 'marque A e B (arraste os marcadores na waveform; B sem A cria 2 compassos antes)'}
        </span>
      </div>

      <div className="transport mixer-row">
        <label className="small muted">Mixer</label>
        <label className="fader">
          Mix
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(mixer.mix * 100)}
            onChange={(e) => applyMixer({ mix: Number(e.target.value) / 100 })}
            disabled={!ready}
          />
          <span className="mono small">{Math.round(mixer.mix * 100)}</span>
        </label>
        <label className="fader">
          Guitarra
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(mixer.guitar * 100)}
            onChange={(e) => applyMixer({ guitar: Number(e.target.value) / 100 })}
            disabled={!ready || !hasGuitar}
          />
          <span className="mono small">{Math.round(mixer.guitar * 100)}</span>
        </label>
        {hasVocals && (
          <label className="fader">
            Voz
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round(mixer.vocals * 100)}
              onChange={(e) => applyMixer({ vocals: Number(e.target.value) / 100 })}
              disabled={!ready}
            />
            <span className="mono small">{Math.round(mixer.vocals * 100)}</span>
          </label>
        )}
        <button type="button" className="btn" onClick={() => applyMixer({ mix: 1, guitar: 0, vocals: 0 })} disabled={!ready}>
          Mix original
        </button>
        <button type="button" className="btn" onClick={() => applyMixer({ mix: 0, guitar: 1, vocals: 0 })} disabled={!ready || !hasGuitar}>
          Só guitarra
        </button>
        <span className="small muted">volumes com rampa de ~12 ms no worklet (sem cortar o som)</span>
      </div>

      <p className="small muted hints">
        espaço = play/pause · ←/→ = ±5 s · D = diagnóstico &amp; medição de sincronia
      </p>

      {/* F3.3: abas Cifra ↔ Tablatura — trocar de aba não toca no relógio do áudio */}
      <div className="card player-tab">
        <div className="tabbar" role="tablist" aria-label="modo de visualização">
          <button
            type="button"
            role="tab"
            aria-selected={playerTab === 'cifra'}
            className={`tab-btn ${playerTab === 'cifra' ? 'active' : ''}`}
            onClick={() => applyTab('cifra')}
          >
            Cifra
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={playerTab === 'tab'}
            className={`tab-btn ${playerTab === 'tab' ? 'active' : ''}`}
            onClick={() => applyTab('tab')}
          >
            Tablatura
          </button>
          <span className="spacer" />
          <span className="small muted">trocar de aba mantém o tempo do áudio</span>
        </div>

        {song && (
          <div className="tab-pane" style={{ display: playerTab === 'cifra' ? 'block' : 'none' }}>
            <CifraView
              lyrics={song.lyrics}
              chords={song.transcription?.chords ?? []}
              notes={song.transcription?.notes ?? []}
              getTime={getTimeCb}
              playing={playing}
              apiRef={cifraApiRef}
            />
          </div>
        )}

        {mountedTabs.tab && (
          <div className="tab-pane" style={{ display: playerTab === 'tab' ? 'block' : 'none' }}>
            {tabData && song?.transcription ? (
              <TabView
                data={tabData}
                transcription={song.transcription}
                chords={song.transcription.chords}
                getTime={getTimeCb}
                playing={playing}
                apiRef={tabApiRef}
              />
            ) : tabError ? (
              <div className="banner error" role="alert">
                Tablatura indisponível: {tabError}
              </div>
            ) : (
              <div className="small muted">carregando tablatura…</div>
            )}
          </div>
        )}
      </div>

      {debugOpen && (
        <div className="card debug-panel">
          <div className="debug-grid mono small">
            <span>áudio</span>
            <span>{live.audio.toFixed(3)} s</span>
            <span>vídeo</span>
            <span>{live.video.toFixed(3)} s</span>
            <span>Δ (vídeo − áudio − offset)</span>
            <span className={Math.abs(live.driftMs) <= DRIFT_LIMIT_MS ? 'ok-text' : 'error-text'}>{live.driftMs.toFixed(1)} ms</span>
            <span>correções de vídeo</span>
            <span>{live.corrections}</span>
            <span>fonte</span>
            <span>{source}</span>
          </div>
          <div className="debug-grid mono small tab-debug-grid">
            <span>tab: cursor (slot / compasso)</span>
            <span>
              {tabApiRef.current?.getState
                ? (() => {
                    const ts = tabApiRef.current?.getState();
                    return ts ? `${ts.cursorSlot} / ${ts.cursorBar} · x=${ts.cursorX.toFixed(1)} y=${ts.cursorY.toFixed(1)}` : '—';
                  })()
                : '—'}
            </span>
            <span>tab: notas ativas / destacadas</span>
            <span>
              {(() => {
                const ts = tabApiRef.current?.getState();
                return ts ? `${ts.activeCount} / ${ts.highlighted}${ts.solo ? ' · solo' : ''}` : '—';
              })()}
            </span>
            <span>motor (worklet)</span>
            <span>
              {engInfo.mode} · speed {engInfo.speed.toFixed(2)} · loops {engInfo.loops} · pos bruta {engInfo.rawPos.toFixed(3)} s
            </span>
            <span>loop A–B</span>
            <span>{engInfo.loop}</span>
            <span>RMS da saída</span>
            <span>{engInfo.rms.toFixed(4)}</span>
          </div>
          <div className="card-actions">
            <button className="btn primary" type="button" disabled={!ready || measuringBusy} onClick={() => void runMeasure()}>
              {measuringBusy ? 'medindo…' : 'Medir sincronia (10 pontos)'}
            </button>
            {measure && (
              <span className={`pill ${measure.ok ? 'ready' : 'failed'}`}>
                máx |Δ| = {measure.maxAbsMs.toFixed(1)} ms {measure.ok ? '✓ ≤ 40 ms' : '✗ > 40 ms'}
              </span>
            )}
            <button
              className="btn"
              type="button"
              disabled={!ready || tabMeasuring || !tabData || !mountedTabs.tab}
              onClick={() => void runMeasureTab()}
            >
              {tabMeasuring ? 'medindo tab…' : 'Medir cursor da tablatura (10 pontos)'}
            </button>
            <button
              className="btn"
              type="button"
              disabled={!ready || cifraMeasuring || !song}
              onClick={() => void runMeasureCifra()}
            >
              {cifraMeasuring ? 'medindo cifra…' : 'Medir cifra (10 pontos)'}
            </button>
            {cifraMeasure && (
              <span className={`pill ${cifraMeasure.ok ? 'ready' : 'failed'}`}>
                cifra: linha {cifraMeasure.lineOkCount}/10 · acorde {cifraMeasure.chordOkCount}/10
                {cifraMeasure.instrumentalCheck ? (cifraMeasure.instrumentalCheck.ok ? ' · instrumental ✓' : ' · instrumental ✗') : ''}
                {cifraMeasure.chordChangeCheck ? (cifraMeasure.chordChangeCheck.ok ? ' · troca ✓' : ' · troca ✗') : ''}
                {cifraMeasure.ok ? ' ✓' : ' ✗'}
              </span>
            )}
            {tabMeasure && (
              <span className={`pill ${tabMeasure.ok ? 'ready' : 'failed'}`}>
                tab: máx |Δ| = {tabMeasure.maxAbsMs.toFixed(1)} ms
                {tabMeasure.ok ? ' ✓' : ' ✗'} · destaque ok {tabMeasure.pointsOk}/10 · diverge {tabMeasure.hlMismatch}
                {tabMeasure.soloCheck ? (tabMeasure.soloCheck.ok ? ' · solo ✓' : ' · solo ✗') : ''}
              </span>
            )}
            <button className="btn" type="button" disabled={!ready || stretchBusy} onClick={() => void runMeasureStretch()}>
              {stretchBusy ? 'medindo 50%…' : 'Medir em 50% (10 pontos)'}
            </button>
            <button
              className="btn"
              type="button"
              disabled={!ready || loopBusy}
              onClick={() => void runMeasureLoop()}
              title="toca o loop 11 vezes em tempo real (pode levar ~1 min)"
            >
              {loopBusy ? 'rodando loop…' : 'Loop A–B (10 repetições de 2 compassos)'}
            </button>
            {stretchMeasure && (
              <span className={`pill ${stretchMeasure.ok ? 'ready' : 'failed'}`}>
                50%: tab{' '}
                {stretchMeasure.maxTabDriftMs != null ? `máx |Δ| ${stretchMeasure.maxTabDriftMs.toFixed(1)} ms` : 'n/d'} · cifra{' '}
                {stretchMeasure.cifraOkCount}/10 · relógio {stretchMeasure.rateMin.toFixed(2)}–{stretchMeasure.rateMax.toFixed(2)}×
                {stretchMeasure.ok ? ' ✓' : ' ✗'}
              </span>
            )}
            {loopMeasure && (
              <span className={`pill ${loopMeasure.ok ? 'ready' : 'failed'}`}>
                loop: {loopMeasure.wraps} voltas · {loopMeasure.loopLenSec.toFixed(2)} s ({loopMeasure.bpm} BPM) · err máx{' '}
                {loopMeasure.maxIntervalErrMs.toFixed(2)} ms · drift total {loopMeasure.totalDriftMs.toFixed(2)} ms
                {loopMeasure.ok ? ' ✓' : ' ✗'}
              </span>
            )}
          </div>
          {cifraMeasure && (
            <table className="sync-table mono small">
              <thead>
                <tr>
                  <th>#</th>
                  <th>t áudio (s)</th>
                  <th>linha esperada</th>
                  <th>linha DOM</th>
                  <th>acorde esperado</th>
                  <th>acorde DOM</th>
                  <th>linha</th>
                  <th>acorde</th>
                </tr>
              </thead>
              <tbody>
                {cifraMeasure.points.map((q, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td>{q.t.toFixed(2)}</td>
                    <td>{q.expLine ?? '—'}</td>
                    <td>{q.domLine ?? '—'}</td>
                    <td>{q.expChord ?? '—'}</td>
                    <td>{q.domChord ?? '—'}</td>
                    <td className={q.lineOk ? 'ok-text' : 'error-text'}>{q.lineOk ? '✓' : '✗'}</td>
                    <td className={q.chordOk && q.panelOk ? 'ok-text' : 'error-text'}>{q.chordOk && q.panelOk ? '✓' : '✗'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {tabMeasure && (
            <table className="sync-table mono small">
              <thead>
                <tr>
                  <th>#</th>
                  <th>t áudio (s)</th>
                  <th>cursor ← pixel (s)</th>
                  <th>Δ (ms)</th>
                  <th>compasso</th>
                  <th>notas ativas</th>
                  <th>destacadas</th>
                  <th>trecho</th>
                </tr>
              </thead>
              <tbody>
                {tabMeasure.points.map((p, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td>{p.t.toFixed(2)}</td>
                    <td>{p.cursorTime.toFixed(3)}</td>
                    <td className={Math.abs(p.driftMs) <= DRIFT_LIMIT_MS ? 'ok-text' : 'error-text'}>{p.driftMs.toFixed(1)}</td>
                    <td>{p.bar}</td>
                    <td>{p.active}</td>
                    <td className={p.hlOk && (p.active === 0 || p.highlighted > 0) ? 'ok-text' : 'error-text'}>{p.highlighted}</td>
                    <td>{p.solo ? 'solo' : 'acorde'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {stretchMeasure && (
            <table className="sync-table mono small">
              <thead>
                <tr>
                  <th>#</th>
                  <th>t alvo (s)</th>
                  <th>posição worklet (s)</th>
                  <th>Δ cursor tab (ms)</th>
                  <th>Δ vídeo (ms)</th>
                  <th>cifra (linha/acorde)</th>
                  <th>taxa do relógio</th>
                  <th>parede (s)</th>
                </tr>
              </thead>
              <tbody>
                {stretchMeasure.points.map((q, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td>{q.t.toFixed(2)}</td>
                    <td>{q.audio.toFixed(3)}</td>
                    <td className={q.tabDriftMs != null && Math.abs(q.tabDriftMs) <= DRIFT_LIMIT_MS ? 'ok-text' : 'error-text'}>
                      {q.tabDriftMs != null ? q.tabDriftMs.toFixed(1) : 'n/d'}
                    </td>
                    <td>{q.videoDriftMs.toFixed(1)}</td>
                    <td className={q.cifraLineOk && q.cifraChordOk ? 'ok-text' : 'error-text'}>
                      {q.cifraLineOk && q.cifraChordOk ? '✓' : '✗'}
                    </td>
                    <td>{q.scaledRate.toFixed(2)}×</td>
                    <td>{q.wall.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {loopMeasure && (
            <table className="sync-table mono small">
              <thead>
                <tr>
                  <th>#</th>
                  <th>intervalo da volta (ms)</th>
                  <th>esperado (ms)</th>
                  <th>erro (ms)</th>
                </tr>
              </thead>
              <tbody>
                {loopMeasure.intervalsMs.map((v, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td>{v.toFixed(3)}</td>
                    <td>{loopMeasure.expectedMs.toFixed(3)}</td>
                    <td className={Math.abs(v - loopMeasure.expectedMs) <= 2 ? 'ok-text' : 'error-text'}>{(v - loopMeasure.expectedMs).toFixed(3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {measure && (
            <table className="sync-table mono small">
              <thead>
                <tr>
                  <th>#</th>
                  <th>t alvo (s)</th>
                  <th>áudio (s)</th>
                  <th>vídeo (s)</th>
                  <th>Δ (ms)</th>
                </tr>
              </thead>
              <tbody>
                {measure.points.map((p, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td>{p.t.toFixed(2)}</td>
                    <td>{p.audio.toFixed(3)}</td>
                    <td>{p.video.toFixed(3)}</td>
                    <td className={Math.abs(p.driftMs) <= DRIFT_LIMIT_MS ? 'ok-text' : 'error-text'}>{p.driftMs.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="small muted">
            O teste pausa, busca 10 pontos ao longo da música (meio de cada décimo), espera o <code>seeked</code> do vídeo e
            mede Δ = vídeo − (áudio + offset). O mesmo está disponível no console: <code>await window.rocklabPlayer.measureSync()</code>.
          </p>
        </div>
      )}
    </section>
  );
}
