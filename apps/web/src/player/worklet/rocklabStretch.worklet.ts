// AudioWorkletProcessor do player (F3.4): motor único de reprodução — time-stretch WSOLA próprio
// (50–100 %), loop A–B sem drift, mixer com rampa de ganhos e RELÓGIO pelo contador de amostras
// de saída DENTRO do worklet (a posição reportada não vem de AudioContext.currentTime).
// Bundleado pela Vite via `?worker&url` (IIFE autocontido) e carregado com audioWorklet.addModule.
declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(name: string, ctor: unknown): void;

const SR = sampleRate;
const QUANTA_REPORT = 4; // posta posição a cada 4 quanta (~10,7 ms a 48 kHz)
const MAX_TRACKS = 3;
const KIND_INDEX: Record<string, number> = { mix: 0, guitar: 1, vocals: 2 };

interface Track {
  L: Float32Array;
  R: Float32Array;
  len: number;
}

class RockLabProcessor extends AudioWorkletProcessor {
  private tracks: Array<Track | null> = [null, null, null];
  private durationFrames = 0;

  private gTarget = new Float32Array(MAX_TRACKS);
  private gCur = new Float32Array(MAX_TRACKS);
  private gCoef: number;

  private playing = false;
  private speed = 1;
  private loopA = -1;
  private loopB = -1;
  private loopEnabled = false;
  private loopCount = 0;

  // posição "lisa" (fonte, em frames, NÃO enrolada) — avança pelo contador de saída
  private posFrames = 0;
  private outSamples = 0; // frames de saída emitidos desde o último reset

  // modo direto (speed == 1)
  private direct = true;
  private readerPos = 0;

  // WSOLA
  private Hs = 1024;
  private Lov = 441;
  private R = 180;
  private clipLen = 0;
  private fade = new Float32Array(0);
  private pending = new Float32Array(0); // intercalado estéreo, comprimento (Hs+Lov)*2
  private outIdx = 0; // próximas amostras a emitir do pending (0..Hs)
  private frameK = 0;
  private pPrev = 0;
  private pFloat = 0;
  private preRollBlocks = 0;

  private quanta = 0;
  private endedSent = false;
  private pendingWrapOut: number[] = [];
  private pendingWrapPost = false;

  constructor() {
    super();
    this.gCoef = 1 - Math.exp(-1 / (0.012 * SR));
    this.configureStretch();
    this.pending = new Float32Array((this.Hs + this.Lov) * 2);
    this.port.onmessage = (e: MessageEvent) => this.onMessage(e.data);
    this.port.postMessage({ type: 'ready', sampleRate: SR });
  }

  private configureStretch(): void {
    // parâmetros validados offline (envCorr ~0,93–0,98; transiente de 10 ms vira 1 pico de ~12 ms a 50%)
    this.Hs = Math.max(256, Math.round(0.023 * SR));
    this.Lov = Math.max(64, Math.round(0.010 * SR));
    this.clipLen = this.Hs + this.Lov;
    this.fade = new Float32Array(this.Lov);
    for (let i = 0; i < this.Lov; i++) this.fade[i] = 0.5 - 0.5 * Math.cos((Math.PI * i) / this.Lov);
    const ha = this.Hs * this.speed;
    this.R = Math.max(8, Math.min(Math.round(0.35 * ha), Math.round(0.008 * SR)));
  }

  private onMessage(m: any): void {
    switch (m?.type) {
      case 'track': {
        const idx = KIND_INDEX[m.kind];
        if (idx === undefined) return;
        const L: Float32Array = m.L;
        const R: Float32Array = m.R ?? m.L;
        const len = L.length;
        this.tracks[idx] = { L, R, len };
        this.durationFrames = Math.max(this.durationFrames, len);
        break;
      }
      case 'gains': {
        for (const k of Object.keys(KIND_INDEX)) {
          const idx = KIND_INDEX[k]!;
          const v = Number(m.gains?.[k] ?? 0);
          this.gTarget[idx] = Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 0;
        }
        break;
      }
      case 'seek': {
        this.resetTo(Math.max(0, Number(m.atSec) * SR));
        this.playing = Boolean(m.playing);
        this.endedSent = false;
        break;
      }
      case 'resume': {
        if (this.posFrames >= this.durationFrames - 1 && !this.loopActive()) this.resetTo(0);
        this.playing = true;
        break;
      }
      case 'pause': {
        this.playing = false;
        this.postPos();
        break;
      }
      case 'speed': {
        const s = Math.max(0.4, Math.min(1.5, Number(m.speed) || 1));
        if (s === this.speed) break;
        const wasDirect = this.direct;
        const nowDirect = Math.abs(s - 1) < 1e-9;
        this.speed = s;
        this.configureStretch();
        if (wasDirect !== nowDirect) {
          // troca de modo preservando a posição
          const pos = this.posFrames;
          this.direct = nowDirect;
          if (nowDirect) this.readerPos = Math.round(pos);
          else this.resetStretchState(pos);
        } else if (!nowDirect) {
          // segue do pPrev com o novo hop
          this.pFloat = this.pPrev + this.Hs * this.speed;
        }
        break;
      }
      case 'loop': {
        // limites em frames INTEIROS (loop com comprimento exato de amostras → sem drift)
        const a = m.aSec == null ? -1 : Math.round(Math.max(0, Number(m.aSec) * SR));
        const b = m.bSec == null ? -1 : Math.round(Math.max(0, Number(m.bSec) * SR));
        const enabled = Boolean(m.enabled);
        const changed = Math.abs(a - this.loopA) > 0.5 || Math.abs(b - this.loopB) > 0.5 || enabled !== this.loopEnabled;
        this.loopA = a;
        this.loopB = b;
        this.loopEnabled = enabled && a >= 0 && b > a + 16;
        if (!this.loopEnabled) {
          this.loopA = -1;
          this.loopB = -1;
        }
        if (changed) this.loopCount = 0;
        if (this.loopActive() && this.posFrames >= this.loopB) {
          const pos = this.loopA + ((this.posFrames - this.loopA) % (this.loopB - this.loopA));
          this.posFrames = pos;
          if (this.direct) this.readerPos = Math.round(pos);
          else this.resetStretchState(pos);
        }
        break;
      }
      case 'dispose': {
        this.tracks = [null, null, null];
        this.playing = false;
        break;
      }
      default:
        break;
    }
  }

  private loopActive(): boolean {
    return this.loopEnabled && this.loopA >= 0 && this.loopB > this.loopA;
  }

  private wrapPos(p: number): number {
    if (!this.loopActive()) return p;
    const a = this.loopA;
    const b = this.loopB;
    if (p >= b) return a + ((p - a) % (b - a));
    return p;
  }

  private primed = false;

  private resetStretchState(posFrames: number): void {
    for (let i = 0; i < this.pending.length; i++) this.pending[i] = 0;
    this.outIdx = 0;
    this.frameK = 0;
    this.pPrev = posFrames;
    this.pFloat = posFrames;
    this.primed = false;
  }

  private quantumOut = 0;

  private resetTo(posFrames: number): void {
    let pos = Math.round(posFrames);
    if (this.loopActive() && pos >= this.loopB) {
      // busca além do loop cai dentro dele
      pos = this.loopA + ((pos - this.loopA) % (this.loopB - this.loopA));
    }
    this.posFrames = pos;
    this.outSamples = 0;
    this.loopCount = 0;
    this.quantumOut = 0;
    const nowDirect = Math.abs(this.speed - 1) < 1e-9;
    this.direct = nowDirect;
    if (nowDirect) {
      this.readerPos = Math.round(pos);
    } else {
      this.resetStretchState(pos);
    }
  }

  // ---------------------------------------------------------------- amostras da fonte (mix ao vivo)
  private readTrack(idx: number, frame: number, out: Float32Array, off: number): void {
    const tr = this.tracks[idx];
    if (!tr) return;
    const p = this.wrapPos(frame);
    const i = Math.floor(p);
    if (i < 0 || i >= tr.len) return;
    const g = this.gCur[idx]!;
    if (g === 0) return;
    out[off] += tr.L[i]! * g;
    out[off + 1] += tr.R[i]! * g;
  }

  private mixedSample(frame: number): [number, number] {
    let l = 0;
    let r = 0;
    for (let k = 0; k < MAX_TRACKS; k++) {
      const tr = this.tracks[k];
      if (!tr) continue;
      const g = this.gCur[k]!;
      if (g === 0) continue;
      const p = this.wrapPos(frame);
      const i = Math.floor(p);
      if (i < 0 || i >= tr.len) continue;
      l += tr.L[i]! * g;
      r += tr.R[i]! * g;
    }
    return [l, r];
  }

  /** mono aproximado (L+R)/2 para a busca de correlação WSOLA (gates constantes durante a busca) */
  private monoAt(frame: number): number {
    let s = 0;
    for (let k = 0; k < MAX_TRACKS; k++) {
      const tr = this.tracks[k];
      if (!tr) continue;
      const g = this.gCur[k]!;
      if (g === 0) continue;
      const p = this.wrapPos(frame);
      const i = Math.floor(p);
      if (i < 0 || i >= tr.len) continue;
      s += (tr.L[i]! + tr.R[i]!) * 0.5 * g;
    }
    return s;
  }

  // ---------------------------------------------------------------- WSOLA: escolhe início do frame
  private chooseFrameStart(nominal: number): number {
    const R = this.R;
    const Lov = this.Lov;
    const Hs = this.Hs;
    const maxStart = Math.max(0, this.durationFrames - Hs - 1);
    let nom = Math.round(nominal);
    if (nom < 0) nom = 0;
    if (nom > maxStart) nom = maxStart;
    if (this.frameK === 0 || R <= 0) return nom;
    // referência: cauda do frame anterior (continuação natural na saída)
    const refStart = this.pPrev + Hs;
    // avalia candidatos com passo 6 e amostragem 2
    let best = nom;
    let bestScore = -Infinity;
    const scoreAt = (cand: number, step: number): number => {
      let num = 0;
      let ea = 0;
      let eb = 0;
      for (let n = 0; n < Lov; n += step) {
        const a = this.monoAt(refStart + n);
        const b = this.monoAt(cand + n);
        num += a * b;
        ea += a * a;
        eb += b * b;
      }
      return num / Math.sqrt(ea * eb + 1e-12);
    };
    for (let d = -R; d <= R; d += 6) {
      const c = Math.max(0, Math.min(maxStart, nom + d));
      const s = scoreAt(c, 2);
      if (s > bestScore) {
        bestScore = s;
        best = c;
      }
    }
    // refina em ±6
    for (let d = -6; d <= 6; d++) {
      const c = Math.max(0, Math.min(maxStart, best + d));
      const s = scoreAt(c, 1);
      if (s > bestScore) {
        bestScore = s;
        best = c;
      }
    }
    return best;
  }

  /** sintetiza o próximo frame no pending (adiciona fade-in sobre a cauda anterior) */
  private synthFrame(): void {
    const { Hs, Lov, fade, pending } = this;
    const clipLen = this.clipLen;
    const k = this.frameK;
    const p = k === 0 ? Math.max(0, Math.round(this.pFloat)) : this.chooseFrameStart(this.pFloat);
    const first = k === 0;
    // avança ganhos continuamente ao longo do frame (suavização)
    const gStart = this.gCur.slice();
    const gT = this.gTarget;
    const coef = this.gCoef;
    for (let n = 0; n < clipLen; n++) {
      for (let i = 0; i < MAX_TRACKS; i++) {
        this.gCur[i] = (this.gCur[i] ?? 0) + ((gT[i] ?? 0) - (this.gCur[i] ?? 0)) * coef;
      }
      let l = 0;
      let r = 0;
      const frame = p + n;
      for (let i = 0; i < MAX_TRACKS; i++) {
        const tr = this.tracks[i];
        if (!tr) continue;
        const g = this.gCur[i]!;
        if (g === 0) continue;
        const pp = this.wrapPos(frame);
        const idx = Math.floor(pp);
        if (idx < 0 || idx >= tr.len) continue;
        l += tr.L[idx]! * g;
        r += tr.R[idx]! * g;
      }
      let w: number;
      if (n < Lov) w = first ? 1 : fade[n]!;
      else if (n < Hs) w = 1;
      else w = 1 - fade[n - Hs]!;
      const o = n * 2;
      if (n < Lov && !first) {
        pending[o] = (pending[o] ?? 0) + l * w;
        pending[o + 1] = (pending[o + 1] ?? 0) + r * w;
      } else {
        pending[o] = l * w;
        pending[o + 1] = r * w;
      }
    }
    void gStart;
    this.pPrev = p;
    this.pFloat = this.pFloat + Hs * this.speed; // nominal acumula o hop (a busca não desloca o nominal)
    this.frameK++;
    void clipLen;
  }

  /** emite um bloco de Hs amostras do pending para o output; retorna quantas saíram */
  private emitStretchBlock(outL: Float32Array | null, outR: Float32Array | null, maxFrames: number): number {
    const Hs = this.Hs;
    const Lov = this.Lov;
    const pending = this.pending;
    if (!this.primed) {
      this.synthFrame();
      this.primed = true;
    }
    const avail = Hs - this.outIdx;
    const n = Math.min(avail, maxFrames);
    if (outL && outR) {
      for (let i = 0; i < n; i++) {
        const o = (this.outIdx + i) * 2;
        outL[i] = pending[o]!;
        outR[i] = pending[o + 1]!;
      }
    }
    this.outIdx += n;
    this.outSamples += n;
    this.advancePos(n);
    if (this.outIdx >= Hs) {
      // desliza a cauda (fade-out de Hs..Hs+Lov -> 0..Lov)
      pending.copyWithin(0, Hs * 2, (Hs + Lov) * 2);
      for (let i = Lov * 2; i < (Hs + Lov) * 2; i++) pending[i] = 0;
      this.outIdx = 0;
      this.synthFrame();
    }
    return n;
  }

  /** avança a posição lisa em n frames de saída e registra travessias de loop exatas */
  private advancePos(nOut: number): void {
    if (this.loopActive()) {
      const b = this.loopB;
      let remain = nOut;
      const outStart = this.outSamples - nOut;
      let used = 0;
      while (remain > 0) {
        const pos = this.posFrames;
        const toB = (b - pos) / this.speed; // frames de saída até alcançar B
        if (toB <= remain) {
          // travessia exata
          const crossOut = outStart + used + Math.max(0, toB);
          this.loopCount++;
          this.port.postMessage({
            type: 'wrap',
            loopIndex: this.loopCount,
            outSamples: crossOut, // frames de saída (fracionário) desde o reset
            wall: currentTime,
          });
          this.posFrames = pos + toB * this.speed; // = b
          used += toB;
          remain -= toB;
          // enrola
          this.posFrames = this.loopA + ((this.posFrames - this.loopA) % (b - this.loopA));
        } else {
          this.posFrames = pos + remain * this.speed;
          used += remain;
          remain = 0;
        }
      }
    } else {
      this.posFrames += nOut * this.speed;
    }
  }

  private updateDirect(maxFrames: number, outL: Float32Array | null, outR: Float32Array | null): number {
    let n = 0;
    for (; n < maxFrames; n++) {
      if (!this.playing) break;
      if (!this.loopActive() && this.readerPos >= this.durationFrames) break;
      if (this.loopActive() && this.readerPos >= this.loopB) {
        const crossOut = this.outSamples;
        this.loopCount++;
        this.port.postMessage({ type: 'wrap', loopIndex: this.loopCount, outSamples: crossOut, wall: currentTime });
        this.readerPos = this.loopA + ((this.readerPos - this.loopA) % (this.loopB - this.loopA));
      }
      for (let i = 0; i < MAX_TRACKS; i++) {
        this.gCur[i] = (this.gCur[i] ?? 0) + ((this.gTarget[i] ?? 0) - (this.gCur[i] ?? 0)) * this.gCoef;
      }
      let l = 0;
      let r = 0;
      for (let k = 0; k < MAX_TRACKS; k++) {
        const tr = this.tracks[k];
        if (!tr) continue;
        const g = this.gCur[k]!;
        if (g === 0) continue;
        const i = Math.floor(this.readerPos);
        if (i < 0 || i >= tr.len) continue;
        l += tr.L[i]! * g;
        r += tr.R[i]! * g;
      }
      if (outL) outL[n] = l;
      if (outR) outR[n] = r;
      this.readerPos++;
      this.posFrames = this.readerPos;
      this.outSamples++;
    }
    return n;
  }

  private postPos(): void {
    const wrapped = this.loopActive() ? this.wrapPos(this.posFrames) : this.posFrames;
    this.port.postMessage({
      type: 'pos',
      pos: wrapped / SR,
      rawPos: this.posFrames / SR,
      loops: this.loopCount,
      playing: this.playing,
      speed: this.speed,
      mode: this.direct ? 'direct' : 'stretch',
      outSamples: this.outSamples,
      quantumOut: this.quantumOut,
      wall: currentTime,
      ended: false,
    });
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const outL = out[0] as Float32Array;
    const outR = (out[1] ?? out[0]) as Float32Array;
    if (!this.playing) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      if (++this.quanta >= QUANTA_REPORT) {
        this.quanta = 0;
      }
      return true;
    }
    let off = 0;
    const quantum = outL.length;
    this.quantumOut = 0;
    while (off < quantum) {
      const room = quantum - off;
      if (this.direct) {
        const n = this.updateDirect(room, off === 0 ? outL : outL.subarray(off), off === 0 ? outR : outR.subarray(off));
        this.quantumOut += n;
        off += n;
        if (n === 0) break;
      } else {
        const n = this.emitStretchBlock(off === 0 ? outL : outL.subarray(off), off === 0 ? outR : outR.subarray(off), room);
        this.quantumOut += n;
        off += n;
      }
    }
    if (off < quantum) {
      outL.fill(0, off);
      if (outR !== outL) outR.fill(0, off);
      // fim de faixa (sem loop)
      if (this.playing && !this.loopActive() && this.posFrames >= this.durationFrames - 0.5) {
        this.playing = false;
        if (!this.endedSent) {
          this.endedSent = true;
          this.port.postMessage({ type: 'ended', pos: this.durationFrames / SR });
        }
      }
    }
    if (++this.quanta >= QUANTA_REPORT) {
      this.quanta = 0;
      this.postPos();
    }
    return true;
  }
}

registerProcessor('rocklab-stretch', RockLabProcessor);
