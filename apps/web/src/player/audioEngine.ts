// Motor de áudio do player (F3.1 → F3.4): um AudioWorkletNode é o dono do relógio e do som.
// O worklet (rocklabStretch.worklet.ts) mistura as faixas (mix/guitarra/voz com rampa de ganhos),
// aplica time-stretch WSOLA (50–100 %) e loop A–B, e reporta a POSIÇÃO pelo seu próprio contador de
// amostras de saída — não por AudioContext.currentTime. A API pública é a mesma usada pelo player
// nas F3.1–F3.3 (loadTrack/peaks/setSource/play/pause/seek/getPosition/...), estendida com
// setSpeed/setLoop/getLoopCount/getWrapEvents/getRms.
import workletUrl from './worklet/rocklabStretch.worklet?worker&url';

export type TrackGains = Record<string, number>;

export interface TrackInfo {
  kind: string;
  duration: number;
}

export interface WrapEvent {
  loopIndex: number;
  outSamples: number; // frames de saída (fracionário no modo stretch) desde o reset
  wall: number; // currentTime do worklet no momento do wrap
}

interface TrackStats {
  duration: number;
  peaks: Float32Array; // 4096 buckets normalizados
}

const PEAK_BUCKETS = 4096;

export class PlayerAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private node: AudioWorkletNode | null = null;
  private nodePromise: Promise<void> | null = null;
  private analyser: AnalyserNode | null = null;

  private stats = new Map<string, TrackStats>();
  private targetGains = new Map<string, number>();
  private corrections = 0;

  private playing = false;
  private primed = false;
  private pausedAt = 0;
  private lastPos = 0;
  private rawPos = 0;
  private loops = 0;
  private mode: 'direct' | 'stretch' = 'direct';
  private workletOutSamples = 0;
  private speed = 1;
  private loopA: number | null = null;
  private loopB: number | null = null;
  private loopEnabled = false;
  private wrapEvents: WrapEvent[] = [];

  duration = 0;
  onEnded: (() => void) | null = null;
  onWrap: ((ev: WrapEvent) => void) | null = null;

  private ensureCtx(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = 1;
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private async ensureNode(): Promise<void> {
    const ctx = this.ensureCtx();
    if (!this.nodePromise) {
      this.nodePromise = (async () => {
        await ctx.audioWorklet.addModule(workletUrl);
        const node = new AudioWorkletNode(ctx, 'rocklab-stretch', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        node.port.onmessage = (ev: MessageEvent) => this.onWorkletMessage(ev.data);
        node.connect(this.master!);
        const an = ctx.createAnalyser();
        an.fftSize = 2048;
        node.connect(an);
        this.analyser = an;
        this.node = node;
        this.pushGains();
        this.pushLoop();
        if (this.speed !== 1) node.port.postMessage({ type: 'speed', speed: this.speed });
      })();
    }
    return this.nodePromise;
  }

  private onWorkletMessage(m: any): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'pos':
        this.lastPos = m.pos;
        this.rawPos = m.rawPos;
        this.loops = m.loops;
        this.mode = m.mode;
        this.workletOutSamples = m.outSamples;
        if (!this.playing) this.pausedAt = m.pos; // confirma a posição exata depois do pause/seek
        break;
      case 'wrap': {
        const ev: WrapEvent = { loopIndex: m.loopIndex, outSamples: m.outSamples, wall: m.wall };
        this.wrapEvents.push(ev);
        if (this.wrapEvents.length > 64) this.wrapEvents.shift();
        this.onWrap?.(ev);
        break;
      }
      case 'ended':
        this.playing = false;
        this.pausedAt = this.duration;
        this.lastPos = this.duration;
        this.onEnded?.();
        break;
      default:
        break;
    }
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  /** Carrega (fetch + decode) e transfere a faixa para o worklet (PCM zero-copy). */
  async loadTrack(kind: string, url: string): Promise<{ duration: number }> {
    const ctx = this.ensureCtx();
    await this.ensureNode();
    if (!this.stats.has(kind)) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`falha ao baixar ${kind}: HTTP ${res.status}`);
      const raw = await res.arrayBuffer();
      const buf = await ctx.decodeAudioData(raw);
      const ch = buf.numberOfChannels;
      const left = buf.getChannelData(0).slice();
      const right = ch > 1 ? buf.getChannelData(1).slice() : null;
      const peaks = new Float32Array(PEAK_BUCKETS);
      const step = Math.max(1, Math.floor(left.length / PEAK_BUCKETS));
      let max = 1e-9;
      for (let i = 0; i < PEAK_BUCKETS; i++) {
        const a = i * step;
        const b = Math.min(left.length, a + step);
        let m = 0;
        for (let j = a; j < b; j += 4) {
          const v = Math.abs(left[j]!);
          if (v > m) m = v;
        }
        peaks[i] = m;
        if (m > max) max = m;
      }
      for (let i = 0; i < PEAK_BUCKETS; i++) peaks[i] = peaks[i]! / max;
      this.stats.set(kind, { duration: buf.duration, peaks });
      this.duration = Math.max(this.duration, buf.duration);
      if (!this.targetGains.has(kind)) this.targetGains.set(kind, 0);
      const transfer: ArrayBuffer[] = [left.buffer];
      if (right) transfer.push(right.buffer);
      this.node!.port.postMessage({ type: 'track', kind, L: left, R: right ?? undefined, mono: !right }, transfer);
    }
    return { duration: this.stats.get(kind)!.duration };
  }

  hasTrack(kind: string): boolean {
    return this.stats.has(kind);
  }

  tracks(): TrackInfo[] {
    return [...this.stats.entries()].map(([kind, s]) => ({ kind, duration: s.duration }));
  }

  /** Picos normalizados (0..1) para a waveform (a partir dos 4096 buckets calculados no load). */
  peaks(kind: string, buckets = 1600): Float32Array {
    const out = new Float32Array(buckets);
    const st = this.stats.get(kind);
    if (!st) return out;
    for (let i = 0; i < buckets; i++) {
      const a = Math.floor((i * PEAK_BUCKETS) / buckets);
      const b = Math.max(a + 1, Math.floor(((i + 1) * PEAK_BUCKETS) / buckets));
      let m = 0;
      for (let j = a; j < b && j < PEAK_BUCKETS; j++) {
        const v = st.peaks[j]!;
        if (v > m) m = v;
      }
      out[i] = m;
    }
    return out;
  }

  private pushGains(): void {
    if (!this.node) return;
    const gains: Record<string, number> = {};
    for (const k of ['mix', 'guitar', 'vocals']) gains[k] = this.targetGains.get(k) ?? 0;
    this.node.port.postMessage({ type: 'gains', gains });
  }

  private pushLoop(): void {
    if (!this.node) return;
    this.node.port.postMessage({
      type: 'loop',
      aSec: this.loopA,
      bSec: this.loopB,
      enabled: this.loopEnabled,
    });
  }

  /** Define os ganhos das faixas (mistura); o worklet aplica rampa de ~12 ms por amostra. */
  setTrackGains(wanted: TrackGains): void {
    for (const kind of this.stats.keys()) {
      const v = wanted[kind] ?? 0;
      this.targetGains.set(kind, Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 0);
    }
    for (const kind of Object.keys(wanted)) {
      if (!this.targetGains.has(kind)) this.targetGains.set(kind, Math.max(0, Math.min(2, Number(wanted[kind]) || 0)));
    }
    this.pushGains();
  }

  /** Troca a fonte "solo" (uma faixa em 1, as outras em 0). */
  setSource(kind: string): void {
    const w: TrackGains = {};
    for (const k of this.stats.keys()) w[k] = k === kind ? 1 : 0;
    this.setTrackGains(w);
  }

  getTrackGains(): TrackGains {
    const out: TrackGains = {};
    for (const k of this.stats.keys()) out[k] = this.targetGains.get(k) ?? 0;
    return out;
  }

  /** Velocidade de reprodução (0,5–1,0). */
  setSpeed(s: number): void {
    const v = Math.max(0.5, Math.min(1.0, Number.isFinite(s) ? s : 1));
    if (v === this.speed) return;
    this.speed = v;
    this.node?.port.postMessage({ type: 'speed', speed: v });
  }

  getSpeed(): number {
    return this.speed;
  }

  /** Loop A–B em segundos (a < b); enabled=false desliga sem apagar. */
  setLoop(a: number | null, b: number | null, enabled = true): void {
    if (a == null || b == null || !(b > a + 0.05)) {
      this.loopA = null;
      this.loopB = null;
      this.loopEnabled = false;
    } else {
      this.loopA = Math.max(0, a);
      this.loopB = Math.min(this.duration || b, b);
      this.loopEnabled = enabled;
    }
    this.pushLoop();
  }

  getLoop(): { a: number | null; b: number | null; enabled: boolean } {
    return { a: this.loopA, b: this.loopB, enabled: this.loopEnabled };
  }

  getLoopCount(): number {
    return this.loops;
  }

  getWrapEvents(): WrapEvent[] {
    return this.wrapEvents.slice();
  }

  clearWrapEvents(): void {
    this.wrapEvents = [];
  }

  getEngineInfo(): { mode: string; speed: number; outSamples: number; rawPos: number; loops: number; pos: number; playing: boolean } {
    return {
      mode: this.mode,
      speed: this.speed,
      outSamples: this.workletOutSamples,
      rawPos: this.rawPos,
      loops: this.loops,
      pos: this.lastPos,
      playing: this.playing,
    };
  }

  /** RMS do sinal atual (AnalyserNode após o worklet) — usado para provar que o mixer não corta o som. */
  getRms(): number {
    const an = this.analyser;
    if (!an) return 0;
    const buf = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(buf);
    let s = 0;
    for (let i = 0; i < buf.length; i++) s += buf[i]! * buf[i]!;
    return Math.sqrt(s / buf.length);
  }

  async play(): Promise<void> {
    if (this.playing || !this.stats.size) return;
    const ctx = this.ensureCtx();
    await this.ensureNode();
    await ctx.resume();
    if (this.pausedAt >= this.duration - 0.02 && !(this.loopEnabled && this.loopA != null)) this.pausedAt = 0;
    this.playing = true;
    this.lastPos = this.pausedAt;
    if (!this.primed) {
      this.node!.port.postMessage({ type: 'seek', atSec: this.pausedAt, playing: true });
      this.primed = true;
    } else {
      this.node!.port.postMessage({ type: 'resume' });
    }
  }

  pause(): void {
    if (!this.playing) return;
    this.pausedAt = this.lastPos;
    this.playing = false;
    this.node?.port.postMessage({ type: 'pause' });
  }

  seek(t: number): void {
    const clamped = Math.max(0, Math.min(this.duration, t));
    this.pausedAt = clamped;
    this.lastPos = clamped;
    this.rawPos = clamped;
    if (this.node) {
      this.node.port.postMessage({ type: 'seek', atSec: clamped, playing: this.playing });
      if (this.playing) this.primed = true;
    }
  }

  getPosition(): number {
    if (!this.playing) return this.pausedAt;
    return this.lastPos;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  countCorrection(): void {
    this.corrections++;
  }

  getCorrections(): number {
    return this.corrections;
  }

  dispose(): void {
    try {
      this.node?.port.postMessage({ type: 'dispose' });
      this.node?.disconnect();
    } catch {
      /* já desconectado */
    }
    this.node = null;
    this.nodePromise = null;
    this.analyser = null;
    this.stats.clear();
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    if (ctx) void ctx.close().catch(() => {});
  }
}
