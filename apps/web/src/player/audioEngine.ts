// Motor de áudio do player (F3.1): Web Audio API com um clock só para todas as faixas.
// Cada faixa (mix, guitarra, …) é um AudioBufferSourceNode criado no MESMO instante (mesmo
// offset/ctxStart), com gain próprio — assim trocar de fonte/misturar (F3.4) é só mexer no gain,
// sem parar o som e sem perder o tempo. O relógio mestre é a posição calculada aqui.
export type TrackGains = Record<string, number>;

export interface TrackInfo {
  kind: string;
  duration: number;
}

const FADE_S = 0.02;

export class PlayerAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private gains = new Map<string, GainNode>();
  private targetGains = new Map<string, number>();
  private nodes: AudioBufferSourceNode[] = [];
  private refNode: AudioBufferSourceNode | null = null;

  private playing = false;
  private pausedAt = 0;
  private offsetAtStart = 0;
  private ctxStart = 0;
  private corrections = 0;

  duration = 0;
  onEnded: (() => void) | null = null;

  private ensureCtx(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = 1;
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  /** Carrega (fetch + decode) e registra uma faixa; se já estiver tocando, entra na posição atual. */
  async loadTrack(kind: string, url: string): Promise<AudioBuffer> {
    const ctx = this.ensureCtx();
    let buf = this.buffers.get(kind);
    if (!buf) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`falha ao baixar ${kind}: HTTP ${res.status}`);
      const raw = await res.arrayBuffer();
      buf = await ctx.decodeAudioData(raw);
      this.buffers.set(kind, buf);
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(this.master!);
      this.gains.set(kind, g);
      this.targetGains.set(kind, 0);
    }
    this.duration = Math.max(this.duration, buf.duration);
    if (this.playing) this.startNodes(this.getPosition());
    return buf;
  }

  hasTrack(kind: string): boolean {
    return this.buffers.has(kind);
  }

  tracks(): TrackInfo[] {
    return [...this.buffers.entries()].map(([kind, b]) => ({ kind, duration: b.duration }));
  }

  /** Picos normalizados (0..1) por canal para a waveform — calculados do buffer já decodificado. */
  peaks(kind: string, buckets = 1600): Float32Array {
    const buf = this.buffers.get(kind);
    const out = new Float32Array(buckets);
    if (!buf) return out;
    const ch = buf.getChannelData(0);
    const step = Math.max(1, Math.floor(ch.length / buckets));
    let max = 1e-9;
    for (let i = 0; i < buckets; i++) {
      const a = i * step;
      const b = Math.min(ch.length, a + step);
      let m = 0;
      for (let j = a; j < b; j += 4) {
        const v = Math.abs(ch[j]!);
        if (v > m) m = v;
      }
      out[i] = m;
      if (m > max) max = m;
    }
    for (let i = 0; i < buckets; i++) out[i] = out[i]! / max;
    return out;
  }

  /** Define os ganhos das faixas (mistura); rampa curta para não estalar. */
  setTrackGains(wanted: TrackGains): void {
    const ctx = this.ctx;
    if (!ctx) return;
    for (const [kind, g] of this.gains) {
      const target = wanted[kind] ?? 0;
      this.targetGains.set(kind, target);
      g.gain.cancelScheduledValues(ctx.currentTime);
      g.gain.setTargetAtTime(target, ctx.currentTime, FADE_S);
    }
  }

  /** Troca a fonte "solo" (uma faixa em 1, as outras em 0). */
  setSource(kind: string): void {
    const w: TrackGains = {};
    for (const k of this.buffers.keys()) w[k] = k === kind ? 1 : 0;
    this.setTrackGains(w);
  }

  private startNodes(at: number): void {
    const ctx = this.ctx!;
    this.stopNodes();
    const at2 = Math.max(0, Math.min(at, this.duration));
    this.offsetAtStart = at2;
    this.ctxStart = ctx.currentTime;
    for (const [kind, buf] of this.buffers) {
      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.connect(this.gains.get(kind)!);
      const g = this.targetGains.get(kind) ?? 0;
      this.gains.get(kind)!.gain.value = g;
      node.onended = () => {
        if (node === this.refNode && this.playing) this.finish();
      };
      node.start(0, Math.min(at2, buf.duration));
      this.nodes.push(node);
      if (!this.refNode) this.refNode = node;
    }
  }

  private stopNodes(): void {
    for (const n of this.nodes) {
      n.onended = null;
      try {
        n.stop();
      } catch {
        /* já parado */
      }
      n.disconnect();
    }
    this.nodes = [];
    this.refNode = null;
  }

  private finish(): void {
    this.playing = false;
    this.pausedAt = this.duration;
    this.stopNodes();
    this.onEnded?.();
  }

  async play(): Promise<void> {
    if (this.playing || !this.buffers.size) return;
    const ctx = this.ensureCtx();
    await ctx.resume();
    if (this.pausedAt >= this.duration - 0.02) this.pausedAt = 0;
    this.playing = true;
    this.startNodes(this.pausedAt);
  }

  pause(): void {
    if (!this.playing) return;
    const pos = this.getPosition();
    this.playing = false;
    this.pausedAt = pos;
    this.stopNodes();
  }

  seek(t: number): void {
    const clamped = Math.max(0, Math.min(this.duration, t));
    this.pausedAt = clamped;
    if (this.playing) {
      this.startNodes(clamped);
    }
  }

  getPosition(): number {
    if (!this.playing || !this.ctx) return this.pausedAt;
    return Math.min(this.duration, this.offsetAtStart + (this.ctx.currentTime - this.ctxStart));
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

  getTrackGains(): TrackGains {
    return Object.fromEntries([...this.gains.keys()].map((k) => [k, this.targetGains.get(k) ?? 0]));
  }

  dispose(): void {
    this.stopNodes();
    this.buffers.clear();
    for (const g of this.gains.values()) g.disconnect();
    this.gains.clear();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.master = null;
  }
}
