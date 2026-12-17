// Cliente da API do RockLab (mesmos tipos da resposta de GET /api/songs/:id — ver apps/api/README.md).

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface JobSummary {
  id: string;
  step: string;
  status: JobStatus;
  progress: number;
  message: string | null;
  errorCode: string | null;
  engine?: string | null;
  engineVersion?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
}

export interface SongAsset {
  kind: string;
  relativePath: string;
  bytes: number | null;
  durationSec: number | null;
  url: string;
}

export interface TranscriptNote {
  startTime: number;
  endTime: number;
  midiNote: number;
  velocity: number | null;
  confidence: number | null;
  string: number | null;
  fret: number | null;
  technique: string | null;
  source: string;
}

export interface TranscriptChord {
  measure: number;
  startTime: number;
  endTime: number;
  beat: number;
  chordName: string;
  confidence: number | null;
  source: string;
}

export interface Transcription {
  id: string;
  version: number;
  instrument: string;
  engine: string;
  engineVersion: string | null;
  model: string | null;
  tuning: string;
  capo: number;
  timeSignature: string;
  bpm: number | null;
  bpmMap: { time: number; bpm: number }[];
  beats: number[];
  key: { root: string | null; mode: string | null; correlation: number | null };
  params: Record<string, unknown>;
  createdAt: string;
  notes: TranscriptNote[];
  chords: TranscriptChord[];
}

// ---- tablatura (F3.2): GET /api/songs/:id/tab ----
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
}

export interface TabData {
  alphatex: string;
  tab: TabJson;
}

export interface LyricLine {
  seq: number;
  startTime: number;
  endTime: number;
  text: string;
  source: string;
  wordTimings: unknown;
}

export interface SongListItem {
  id: string;
  sourceKey: string;
  title: string;
  artist: string | null;
  durationSec: number | null;
  status: 'imported' | 'processing' | 'ready' | 'failed';
  tuning: string;
  thumbnailUrl: string | null;
  activeJob: JobSummary | null;
  createdAt: string;
}

export interface SongDetail extends Omit<SongListItem, 'activeJob'> {
  sourceType: string;
  sourceUrl: string;
  capo: number;
  offsetMs: number;
  thumbnailPath: string | null;
  needsReprocess: boolean;
  missingAssets: string[];
  assets: SongAsset[];
  jobs: JobSummary[];
  transcription: Transcription | null;
  lyrics: LyricLine[];
}

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    /* corpo vazio */
  }
  if (!res.ok) {
    const err = json?.error ?? {};
    throw new ApiError(err.code ?? `HTTP_${res.status}`, err.message ?? res.statusText, res.status);
  }
  return json as T;
}

export const api = {
  listSongs: () => req<{ songs: SongListItem[] }>('GET', '/api/songs'),
  getSong: (id: string) => req<SongDetail>('GET', `/api/songs/${encodeURIComponent(id)}`),
  createSong: (url: string) => req<{ created: boolean; song: SongDetail }>('POST', '/api/songs', { url }),
  processSong: (id: string, opts: Record<string, unknown> = {}) =>
    req<{ queued: number; jobIds: string[] }>('POST', `/api/songs/${encodeURIComponent(id)}/process`, opts),
  deleteSong: (id: string) => req<{ deleted: boolean }>('DELETE', `/api/songs/${encodeURIComponent(id)}`),
  updateSong: (id: string, patch: { offsetMs?: number; capo?: number }) =>
    req<SongDetail>('PATCH', `/api/songs/${encodeURIComponent(id)}`, patch),
  getTab: (id: string) => req<TabData>('GET', `/api/songs/${encodeURIComponent(id)}/tab`),
};

export const STAGES = ['IMPORT', 'SEPARATE', 'TRANSCRIBE', 'CHORDS', 'LYRICS', 'ARRANGE'] as const;

export function fmtDuration(sec: number | null): string {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function looksLikeYoutube(url: string): boolean {
  return /(?:youtu\.be\/|[?&]v=|youtube\.com\/(?:embed|shorts|live)\/)[A-Za-z0-9_-]{11}/.test(url);
}
