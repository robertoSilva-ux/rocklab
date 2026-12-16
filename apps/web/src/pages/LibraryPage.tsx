import { useCallback, useEffect, useRef, useState } from 'react';
import type { NavProps } from '../App';
import { api, fmtDuration, looksLikeYoutube, type SongListItem } from '../api';

interface LiveProgress {
  step?: string;
  progress: number;
  message?: string;
}

const STATUS_LABEL: Record<string, string> = {
  imported: 'importado',
  processing: 'processando',
  ready: 'pronto',
  failed: 'falhou',
};

export function LibraryPage({ navigate }: NavProps) {
  const [songs, setSongs] = useState<SongListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<Record<string, LiveProgress>>({});
  const sources = useRef<Map<string, EventSource>>(new Map());

  const load = useCallback(async () => {
    try {
      const r = await api.listSongs();
      setSongs(r.songs);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(t);
  }, [load]);

  // SSE por música em processamento (o GET nunca processa; aqui é só leitura do progresso)
  useEffect(() => {
    const active = new Set((songs ?? []).filter((s) => s.status === 'processing').map((s) => s.id));
    for (const [id, es] of sources.current) {
      if (!active.has(id)) {
        es.close();
        sources.current.delete(id);
      }
    }
    for (const id of active) {
      if (sources.current.has(id)) continue;
      const es = new EventSource(`/api/songs/${id}/events`);
      es.addEventListener('progress', (ev) => {
        try {
          const d = JSON.parse((ev as MessageEvent).data) as { step?: string; progress?: number; message?: string; jobStatus?: string; status?: string };
          if (d.step) {
            setLive((prev) => ({ ...prev, [id]: { step: d.step, progress: d.progress ?? 0, message: d.message } }));
          }
        } catch {
          /* ignora */
        }
      });
      es.addEventListener('done', () => {
        es.close();
        sources.current.delete(id);
        void load();
      });
      sources.current.set(id, es);
    }
  }, [songs, load]);

  useEffect(() => {
    const map = sources.current;
    return () => {
      for (const es of map.values()) es.close();
      map.clear();
    };
  }, []);

  async function onImport(ev: React.FormEvent) {
    ev.preventDefault();
    const trimmed = url.trim();
    if (!looksLikeYoutube(trimmed)) {
      setError('URL inválida: cole um link do YouTube (youtu.be/… ou youtube.com/watch?v=…).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.createSong(trimmed);
      setUrl('');
      navigate(`/songs/${r.song.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onReprocess(s: SongListItem) {
    if (!window.confirm(`Reprocessar "${s.title}" do zero (todas as etapas)? Isso roda o engine de novo.`)) return;
    try {
      await api.processSong(s.id, { force: true });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function onDelete(s: SongListItem) {
    if (!window.confirm(`Excluir "${s.title}"? O banco e a pasta data/${s.sourceKey}/ serão apagados.`)) return;
    if (!window.confirm('Tem certeza? Essa ação não pode ser desfeita.')) return;
    try {
      await api.deleteSong(s.id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section>
      <form className="import-form" onSubmit={onImport}>
        <input
          type="url"
          placeholder="Cole a URL do vídeo do YouTube (ex.: https://youtu.be/WM8bTdBs-cw)"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          aria-label="URL do vídeo do YouTube"
        />
        <button type="submit" className="btn primary" disabled={busy || url.trim() === ''}>
          {busy ? 'Importando…' : 'Importar'}
        </button>
      </form>

      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}

      {songs === null && <p className="muted">Carregando biblioteca…</p>}
      {songs && songs.length === 0 && (
        <div className="banner info">Biblioteca vazia — cole uma URL do YouTube acima para começar.</div>
      )}

      <div className="grid">
        {(songs ?? []).map((s) => {
          const prog = live[s.id] ?? (s.activeJob ? { step: s.activeJob.step, progress: s.activeJob.progress, message: s.activeJob.message ?? undefined } : undefined);
          return (
            <article key={s.id} className="card song-card">
              <a
                className="thumb"
                href={`/songs/${s.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(`/songs/${s.id}`);
                }}
              >
                <span className="thumb-emoji">🎵</span>
                {s.thumbnailUrl && (
                  <img
                    src={s.thumbnailUrl}
                    alt=""
                    loading="lazy"
                    onError={(e) => {
                      e.currentTarget.remove(); // thumb ausente (ex.: seed fake) → cai no emoji
                    }}
                  />
                )}
              </a>
              <div className="song-body">
                <a
                  className="song-title"
                  href={`/songs/${s.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(`/songs/${s.id}`);
                  }}
                >
                  {s.title}
                </a>
                <div className="song-meta">
                  <span>{s.artist ?? '—'}</span>
                  <span>·</span>
                  <span>{fmtDuration(s.durationSec)}</span>
                  {s.tuning && s.tuning !== 'AUTO' && (
                    <>
                      <span>·</span>
                      <span>{s.tuning}</span>
                    </>
                  )}
                </div>
                <div className="song-status">
                  <span className={`pill ${s.status}`}>{STATUS_LABEL[s.status] ?? s.status}</span>
                  {s.status === 'processing' && prog && (
                    <span className="progress-wrap" aria-label="progresso">
                      <span className="bar">
                        <span className="fill" style={{ width: `${Math.max(0, Math.min(100, prog.progress))}%` }} />
                      </span>
                      <span className="small">
                        {prog.step ? `${prog.step} ` : ''}
                        {prog.progress}%
                      </span>
                    </span>
                  )}
                </div>
                {s.status === 'processing' && prog?.message && <div className="small muted ellipsis">{prog.message}</div>}
                {s.status === 'failed' && s.activeJob?.message && (
                  <div className="small error-text ellipsis">{s.activeJob.message}</div>
                )}
                <div className="card-actions">
                  <button className="btn" onClick={() => void onReprocess(s)} type="button">
                    Reprocessar
                  </button>
                  <button className="btn danger" onClick={() => void onDelete(s)} type="button">
                    Excluir
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
