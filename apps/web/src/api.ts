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
  id?: string;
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
  parentId?: string | null;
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
  // ---- F4.1/F4.2/F4.3: edição humana, versões e exportações ----
  listTranscriptions: (id: string) =>
    req<{
      currentVersion: number | null;
      transcriptions: Array<{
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
      }>;
    }>('GET', `/api/songs/${encodeURIComponent(id)}/transcriptions`),
  saveTab: (id: string, baseVersion: number, notes: Array<Omit<TranscriptNote, 'source'>>) =>
    req<{ saved: boolean; previousVersion: number; version: number; detail: SongDetail }>('PUT', `/api/songs/${encodeURIComponent(id)}/tab`, {
      baseVersion,
      notes,
    }),
  activateTranscription: (id: string, version: number) =>
    req<{ activated: boolean; version: number; detail: SongDetail }>('POST', `/api/songs/${encodeURIComponent(id)}/transcriptions/${version}/activate`),
  createChord: (id: string, body: { startTime: number; endTime?: number; chordName: string; measure?: number }) =>
    req<{ chord: TranscriptChord }>('POST', `/api/songs/${encodeURIComponent(id)}/chords`, body),
  patchChord: (chordId: string, patch: { chordName?: string; startTime?: number; endTime?: number; measure?: number }) =>
    req<{ chord: TranscriptChord }>('PATCH', `/api/chords/${encodeURIComponent(chordId)}`, patch),
  deleteChord: (chordId: string) => req<{ deleted: boolean }>('DELETE', `/api/chords/${encodeURIComponent(chordId)}`),
  saveLyrics: (id: string, lines: Array<{ seq?: number; startTime: number; endTime: number; text: string }>, note?: string) =>
    req<{ saved: boolean; revision: number; lyrics: LyricLine[] }>('PUT', `/api/songs/${encodeURIComponent(id)}/lyrics`, { lines, note }),
  listLyricRevisions: (id: string) =>
    req<{
      revisions: Array<{ version: number; note: string | null; linesCount: number; preview: string[]; createdAt: string }>;
    }>('GET', `/api/songs/${encodeURIComponent(id)}/lyrics/revisions`),
  restoreLyricRevision: (id: string, version: number) =>
    req<{ restoredFrom: number; saved: boolean; revision: number; lyrics: LyricLine[] }>(
      'POST',
      `/api/songs/${encodeURIComponent(id)}/lyrics/revisions/${version}/restore`,
    ),
  listExports: (id: string) =>
    req<{ exports: Array<{ format: string; label: string; url: string | null; clientSide: boolean }> }>('GET', `/api/songs/${encodeURIComponent(id)}/export`),
  exportUrl: (id: string, fmt: string) => `/api/songs/${encodeURIComponent(id)}/export/${fmt}`,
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
