import { useCallback, useEffect, useRef, useState } from 'react';
import type { NavProps } from '../App';
import { api, fmtDuration, STAGES, type JobSummary, type SongDetail } from '../api';
import { buildSongPdf, downloadBlob } from '../export/pdfExport';

const STEP_LABEL: Record<string, string> = {
  IMPORT: 'Importar (yt-dlp + mix.wav)',
  SEPARATE: 'Separar a guitarra (Demucs 6s)',
  TRANSCRIBE: 'Transcrever (MuScriptor)',
  CHORDS: 'Cifras (acordes)',
  LYRICS: 'Letra (LRCLIB/alinhamento)',
  ARRANGE: 'Tablatura (Viterbi + AlphaTex)',
};

const STATUS_LABEL: Record<string, string> = {
  imported: 'importado',
  processing: 'processando',
  ready: 'pronto',
  failed: 'falhou',
};

interface ProgressEvent {
  step?: string;
  status?: string;
  progress?: number;
  message?: string;
  code?: string;
  songStatus?: string;
}

function latestByStep(jobs: JobSummary[]): Record<string, JobSummary> {
  const out: Record<string, JobSummary> = {};
  for (const j of jobs) out[j.step] = j; // jobs vêm em ordem cronológica crescente
  return out;
}

export function SongPage({ id, navigate }: NavProps & { id: string }) {
  const [song, setSong] = useState<SongDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [steps, setSteps] = useState<Record<string, JobSummary>>({});
  const [busy, setBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const esRef = useRef<EventSource | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await api.getSong(id);
      setSong(s);
      setSteps(latestByStep(s.jobs));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // SSE enquanto houver etapa pendente/rodando
  useEffect(() => {
    if (!song) return;
    const pending = song.status === 'processing' || song.jobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (!pending) {
      esRef.current?.close();
      esRef.current = null;
      return;
    }
    if (esRef.current) return;
    const es = new EventSource(`/api/songs/${id}/events`);
    esRef.current = es;
    es.addEventListener('progress', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data) as ProgressEvent;
        if (!d.step) return;
        setSteps((prev) => {
          const old = prev[d.step!];
          if (!old) return prev;
          return {
            ...prev,
            [d.step!]: {
              ...old,
              status: (d.status as JobSummary['status']) ?? old.status,
              progress: d.progress ?? old.progress,
              message: d.message ?? old.message,
              errorCode: d.code ?? old.errorCode,
            },
          };
        });
      } catch {
        /* ignora */
      }
    });
    es.addEventListener('done', () => {
      es.close();
      esRef.current = null;
      void load();
    });
    return () => {
      es.close();
      esRef.current = null;
    };
  }, [song, id, load]);

  async function onProcess(force: boolean) {
    if (force && !window.confirm('Reprocessar tudo (todas as etapas) do zero?')) return;
    setBusy(true);
    try {
      await api.processSong(id, force ? { force: true } : {});
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete() {
    if (!window.confirm('Excluir esta música (banco + arquivos)?')) return;
    if (!window.confirm('Tem certeza? Não pode ser desfeito.')) return;
    try {
      await api.deleteSong(id);
      navigate('/');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  // F4.3: helper para gerar o PDF via console/testes (mesmo caminho do botão)
  useEffect(() => {
    (window as any).rocklabExport = {
      buildPdf: async () => {
        const s = await api.getSong(id);
        const tab = await api.getTab(id);
        return buildSongPdf(s, tab);
      },
    };
    return () => {
      delete (window as any).rocklabExport;
    };
  }, [id]);

  async function onExportPdf() {
    if (!song) return;
    setPdfBusy(true);
    try {
      const tabData = await api.getTab(id);
      const blob = await buildSongPdf(song, tabData);
      downloadBlob(blob, `${song.sourceKey}-v${song.transcription?.version ?? 1}.pdf`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPdfBusy(false);
    }
  }

  if (!song) {
    return (
      <section>
        <a
          className="back"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate('/');
          }}
        >
          ← Biblioteca
        </a>
        {error ? <div className="banner error">{error}</div> : <p className="muted">Carregando música…</p>}
      </section>
    );
  }

  const tr = song.transcription;
  const firstChords = (tr?.chords ?? []).slice(0, 8).map((c) => c.chordName);
  const firstLyric = song.lyrics[0]?.text ?? null;

  return (
    <section className="song-page">
      <a
        className="back"
        href="/"
        onClick={(e) => {
          e.preventDefault();
          navigate('/');
        }}
      >
        ← Biblioteca
      </a>

      <header className="song-head">
        <h1>{song.title}</h1>
        <div className="song-meta">
          <span className={`pill ${song.status}`}>{STATUS_LABEL[song.status] ?? song.status}</span>
          <span>{song.artist ?? '—'}</span>
          <span>·</span>
          <span>{fmtDuration(song.durationSec)}</span>
          <span>·</span>
          <span>afinação {song.tuning}</span>
          <span>·</span>
          <span>capo {song.capo}</span>
          <span>·</span>
          <span>offset {song.offsetMs} ms</span>
        </div>
      </header>

      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}

      {song.status === 'ready' && tr && (
        <div className="banner player-cta">
          <span>Vídeo e áudio estão em cache — abra o player sincronizado (F3).</span>
          <button className="btn primary" type="button" onClick={() => navigate(`/songs/${song.id}/player`)}>
            ▶ Abrir player
          </button>
          <button className="btn" type="button" onClick={() => navigate(`/songs/${song.id}/edit`)}>
            ✎ Editar tablatura / cifra &amp; letra
          </button>
        </div>
      )}

      {song.needsReprocess && (
        <div className="banner warn">
          <span>
            {song.status === 'ready' && song.missingAssets.length > 0
              ? `Arquivos faltando: ${song.missingAssets.join(', ')}. Reprocessar para regenerar.`
              : song.status === 'failed'
                ? 'A última execução falhou — veja as etapas abaixo e reprocesse.'
                : 'Música ainda não processada.'}
          </span>
          <button className="btn primary" type="button" disabled={busy} onClick={() => void onProcess(false)}>
            Reprocessar
          </button>
        </div>
      )}

      <h2>Etapas</h2>
      <ul className="steps">
        {STAGES.map((st) => {
          const j = steps[st];
          return (
            <li key={st} className={`step ${j?.status ?? 'pending'}`}>
              <span className={`dot ${j?.status ?? 'queued'}`} />
              <span className="step-name">{STEP_LABEL[st]}</span>
              <span className="step-info">
                {j ? (
                  <>
                    <span className={`pill ${j.status}`}>{STATUS_LABEL[j.status] ?? j.status}</span>
                    {(j.status === 'running' || j.status === 'queued') && (
                      <span className="progress-wrap">
                        <span className="bar">
                          <span className="fill" style={{ width: `${Math.max(0, Math.min(100, j.progress))}%` }} />
                        </span>
                        <span className="small">{j.progress}%</span>
                      </span>
                    )}
                  </>
                ) : (
                  <span className="small muted">não iniciada</span>
                )}
              </span>
              {j?.status === 'failed' && (
                <span className="small error-text">
                  {j.errorCode ? `[${j.errorCode}] ` : ''}
                  {j.message}
                </span>
              )}
            </li>
          );
        })}
      </ul>

      <h2>Prévia do player (F3)</h2>
      {tr ? (
        <div className="card preview-card">
          <div className="stats">
            <div>
              <span className="stat-label">Tom</span>
              <span className="stat-value">
                {tr.key.root ?? '—'} {tr.key.mode ?? ''}
              </span>
            </div>
            <div>
              <span className="stat-label">BPM</span>
              <span className="stat-value">{tr.bpm != null ? tr.bpm : '—'}</span>
            </div>
            <div>
              <span className="stat-label">Compasso</span>
              <span className="stat-value">{tr.timeSignature}</span>
            </div>
            <div>
              <span className="stat-label">Compassos (acordes)</span>
              <span className="stat-value">{tr.chords.length}</span>
            </div>
            <div>
              <span className="stat-label">Notas na tab</span>
              <span className="stat-value">{tr.notes.length}</span>
            </div>
            <div>
              <span className="stat-label">Afinação</span>
              <span className="stat-value">{tr.tuning}</span>
            </div>
            <div>
              <span className="stat-label">Motor</span>
              <span className="stat-value">
                {tr.engine} {tr.model ?? ''} v{tr.version}
              </span>
            </div>
            <div>
              <span className="stat-label">Assets</span>
              <span className="stat-value">{song.assets.length}</span>
            </div>
          </div>

          <div className="preview-row">
            <span className="stat-label">Primeiros 8 acordes</span>
            <div className="chords">
              {firstChords.length ? firstChords.map((c, i) => <span key={i} className="chord">{c}</span>) : <span className="muted">—</span>}
            </div>
          </div>

          <div className="preview-row">
            <span className="stat-label">Primeira linha da letra</span>
            <div>
              {firstLyric ? (
                <span>
                  “{firstLyric}” <span className="small muted">({song.lyrics[0]?.source})</span>
                </span>
              ) : (
                <span className="muted">—</span>
              )}
            </div>
          </div>

          {tr.notes[0] && (
            <div className="preview-row">
              <span className="stat-label">Primeira nota (tab)</span>
              <div className="mono small">
                {tr.notes[0].fret}/{tr.notes[0].string} · MIDI {tr.notes[0].midiNote} · t={tr.notes[0].startTime.toFixed(2)} s
              </div>
            </div>
          )}

          <p className="small muted">
            O player com vídeo + tablatura animada + cifra + letra sincronizadas chega na Fase 3. Esta página
            está mostrando os dados da API para validar a biblioteca.
          </p>
        </div>
      ) : (
        <p className="muted">A transcrição aparece quando a etapa ARRANGE terminar.</p>
      )}

      {tr && (
        <>
          <h2>Exportar (F4.3)</h2>
          <div className="card export-card">
            <div className="export-row">
              {[
                ['alphatex', 'AlphaTex (.alphatex)'],
                ['musicxml', 'MusicXML (.musicxml)'],
                ['mid', 'MIDI (.mid)'],
                ['json', 'JSON completo (.json)'],
                ['txt', 'Cifra + letra (.txt)'],
                ['lrc', 'Letra (.lrc)'],
              ].map(([fmt, label]) => (
                <a key={fmt} className="btn" href={api.exportUrl(song.id, fmt!)} download>
                  {label}
                </a>
              ))}
              <button className="btn" type="button" disabled={pdfBusy} onClick={() => void onExportPdf()}>
                {pdfBusy ? 'gerando PDF…' : 'PDF (.pdf)'}
              </button>
            </div>
            <p className="small muted">
              Exportados a partir da versão corrente (v{tr.version}) — tablatura e cifra refletem edições manuais; o PDF é
              montado no navegador (jsPDF + svg2pdf, ambos MIT) com a cifra/letra e a tablatura desenhada em SVG.
            </p>
          </div>
        </>
      )}

      <div className="page-actions">
        <button className="btn" type="button" disabled={busy} onClick={() => void onProcess(true)}>
          Reprocessar tudo (força)
        </button>
        <button className="btn danger" type="button" onClick={() => void onDelete()}>
          Excluir
        </button>
      </div>
    </section>
  );
}
