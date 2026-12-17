// F4.3 — exportação PDF no navegador: jsPDF 3.0.4 (MIT) + svg2pdf.js 2.9.0 (MIT).
// Página 1+: cabeçalho, letra com cifras; depois uma "página SVG" por bloco de compassos:
// desenhamos a tablatura em SVG (nosso render de impressão a partir do tab.json) e o svg2pdf
// converte em vetor no PDF. Sem dependência de renderizador externo.
import { jsPDF } from 'jspdf';
import 'svg2pdf.js';
import type { LyricLine, SongDetail, TabData, TranscriptChord } from '../api';

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const M = 40;
const CW = PAGE_W - 2 * M;
const BOTTOM = PAGE_H - 44;

const fmtClock = (t: number) => {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
};

const XML_ESC = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface CifraLine {
  start: number;
  end: number;
  text: string;
  placed: Array<{ name: string; charIndex: number }>;
}

function layoutCifra(chords: TranscriptChord[], lyrics: LyricLine[]) {
  const sortedChords = chords.slice().sort((a, b) => a.startTime - b.startTime);
  const lines: CifraLine[] = lyrics
    .filter((l) => l.text && l.text.trim())
    .slice()
    .sort((a, b) => a.startTime - b.startTime)
    .map((l) => ({
      start: l.startTime,
      end: Math.max(l.endTime, l.startTime + 0.4),
      text: l.text.trim(),
      placed: [],
    }));
  const loose: TranscriptChord[] = [];
  for (const c of sortedChords) {
    let hit: CifraLine | null = null;
    for (const l of lines) if (c.startTime >= l.start - 0.15 && c.startTime <= l.end + 0.05) hit = l;
    if (hit) {
      const span = Math.max(0.2, hit.end - hit.start);
      const frac = Math.max(0, Math.min(1, (c.startTime - hit.start) / span));
      let ci = Math.min(hit.text.length, Math.max(0, Math.round(frac * hit.text.length)));
      const prev = hit.placed[hit.placed.length - 1];
      if (prev && ci < prev.charIndex + 1) ci = prev.charIndex + 1;
      hit.placed.push({ name: c.chordName, charIndex: ci });
    } else loose.push(c);
  }
  const looseBlocks: Array<{ start: number; chords: TranscriptChord[] }> = [];
  for (const c of loose) {
    const last = looseBlocks[looseBlocks.length - 1];
    if (last && c.startTime - last.chords[last.chords.length - 1]!.endTime <= 0.35) last.chords.push(c);
    else looseBlocks.push({ start: c.startTime, chords: [c] });
  }
  return { lines, looseBlocks, sortedChords };
}

function buildTabSvgPage(
  tab: TabData['tab'],
  chords: TranscriptChord[],
  barStart: number,
  barsPerSystem: number,
  maxSystems: number,
): { svg: string; height: number; bars: number } {
  const perBar = tab.beatsPerBar * tab.subdivision;
  const barW = CW / barsPerSystem;
  const slotW = barW / perBar;
  const sysH = 104;
  const yTop = 22;
  const strGap = 9;
  const pageBars = barsPerSystem * maxSystems;
  const byBar = new Map<number, typeof tab.notes>();
  for (const n of tab.notes) {
    if (n.bar < barStart || n.bar >= barStart + pageBars) continue;
    const arr = byBar.get(n.bar) ?? [];
    arr.push(n);
    byBar.set(n.bar, arr);
  }
  const chordByBar = new Map<number, TranscriptChord[]>();
  for (const c of chords) {
    const b = Math.max(0, Math.min(tab.bars - 1, c.measure - 1));
    const arr = chordByBar.get(b) ?? [];
    arr.push(c);
    chordByBar.set(b, arr);
  }
  const parts: string[] = [];
  let systems = 0;
  for (let sys = 0; sys < maxSystems; sys++) {
    const b0 = barStart + sys * barsPerSystem;
    if (b0 >= tab.bars) break;
    const y0 = yTop + sys * sysH;
    // nome dos acordes acima do compasso
    for (let k = 0; k < barsPerSystem; k++) {
      const bar = b0 + k;
      const cs = chordByBar.get(bar);
      if (!cs || !cs.length) continue;
      const label = cs.map((c) => c.chordName).join(' ');
      parts.push(
        `<text x="${(k * barW + slotW * 0.5).toFixed(1)}" y="${(y0 - 5).toFixed(1)}" font-family="Helvetica, Arial, sans-serif" font-size="9" font-weight="bold" fill="#1d4ed8">${XML_ESC(label)}</text>`,
      );
    }
    // linhas das cordas
    for (let s = 0; s < 6; s++) {
      const y = y0 + s * strGap;
      parts.push(`<line x1="0" y1="${y}" x2="${CW}" y2="${y}" stroke="#8a8f98" stroke-width="${s === 0 || s === 5 ? 0.9 : 0.5}"/>`);
    }
    // barramentos e número do compasso
    parts.push(`<line x1="0" y1="${y0}" x2="0" y2="${y0 + 5 * strGap}" stroke="#222" stroke-width="1.6"/>`);
    for (let k = 0; k < barsPerSystem; k++) {
      const bar = b0 + k;
      const x = (k + 1) * barW;
      if (x > CW + 0.1) break;
      parts.push(`<line x1="${x.toFixed(1)}" y1="${y0}" x2="${x.toFixed(1)}" y2="${y0 + 5 * strGap}" stroke="#222" stroke-width="1"/>`);
      if (bar < tab.bars) {
        parts.push(
          `<text x="${(k * barW + 3).toFixed(1)}" y="${(y0 - 16).toFixed(1)}" font-family="Helvetica, Arial, sans-serif" font-size="6.5" fill="#9aa0a6">${bar + 1}</text>`,
        );
      }
    }
    // notas
    for (let k = 0; k < barsPerSystem; k++) {
      const bar = b0 + k;
      if (bar >= tab.bars) break;
      const ns = byBar.get(bar);
      if (!ns) continue;
      for (const n of ns) {
        const slotInBar = n.slot - bar * perBar;
        const x = k * barW + (slotInBar + 0.5) * slotW;
        const y = y0 + (n.string - 1) * strGap + 2.6;
        const txt = n.technique === 'ghost' ? 'x' : String(n.fret);
        parts.push(
          `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="8.2" font-weight="bold" fill="${n.technique === 'ghost' ? '#9aa0a6' : '#111'}">${txt}</text>`,
        );
        if (n.technique && n.technique !== 'ghost') {
          const tag = n.technique === 'bend' ? 'b' : n.technique === 'slide' ? 'sl' : n.technique === 'hammer-on' ? 'h' : n.technique === 'pull-off' ? 'p' : '';
          if (tag) {
            parts.push(
              `<text x="${x.toFixed(1)}" y="${(y - 8.5).toFixed(1)}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="5.6" fill="#b45309">${tag}</text>`,
            );
          }
        }
      }
    }
    systems++;
  }
  const height = yTop + systems * sysH;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CW}" height="${height}" viewBox="0 0 ${CW} ${height}">${parts.join('')}</svg>`;
  return { svg, height, bars: Math.min(tab.bars - barStart, pageBars) };
}

export async function buildSongPdf(song: SongDetail, tabData: TabData): Promise<Blob> {
  const tr = song.transcription;
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'portrait' });
  const tab = tabData.tab;
  const chords: TranscriptChord[] = tr?.chords ?? [];
  const lyrics: LyricLine[] = song.lyrics ?? [];

  // ---------------- cabeçalho + cifra/letra ----------------
  let y = M;
  const ensure = (need: number) => {
    if (y + need > BOTTOM) {
      doc.addPage();
      y = M;
    }
  };
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(song.title || 'RockLab', M, y + 14);
  y += 30;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  if (song.artist) {
    doc.text(song.artist, M, y);
    y += 14;
  }
  doc.setFontSize(8.5);
  doc.setTextColor(90, 95, 105);
  const meta = [
    `Tom: ${tr?.key.root ?? '—'} ${tr?.key.mode ?? ''}`,
    `Afinação: ${tr?.tuning ?? tab.tuning}`,
    `Capo: ${tr?.capo ?? tab.capo}`,
    `BPM: ${tr?.bpm ?? tab.bpm}`,
    `Compasso: ${tr?.timeSignature ?? tab.timeSignature}`,
    `Tab Viterbi v${tr?.version ?? 1} · ${tab.bars} compassos · ${tab.notes.length} notas`,
  ].join('  ·  ');
  for (const line of doc.splitTextToSize(meta, CW)) {
    doc.text(line, M, y);
    y += 10;
  }
  doc.text(`Fonte: ${song.sourceUrl} · exportado em ${new Date().toLocaleString('pt-BR')}`, M, y);
  y += 18;
  doc.setTextColor(0, 0, 0);

  // cifra e letra
  const { lines, looseBlocks, sortedChords } = layoutCifra(chords, lyrics);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  ensure(20);
  doc.text('Cifra e letra', M, y);
  y += 16;
  doc.setFont('courier', 'normal');
  doc.setFontSize(9);
  const items: Array<{ start: number; draw: () => void }> = [];
  for (const l of lines) {
    items.push({
      start: l.start,
      draw: () => {
        const chordRow = new Array(l.text.length + 40).fill(' ');
        let minPos = 0;
        for (const p of l.placed) {
          const pos = Math.max(Math.min(p.charIndex, l.text.length), minPos);
          for (let k = 0; k < p.name.length; k++) chordRow[pos + k] = p.name[k] ?? ' ';
          minPos = pos + p.name.length + 1;
        }
        const cRow = chordRow.join('').replace(/\s+$/, '');
        if (cRow.trim()) {
          ensure(12);
          doc.setTextColor(29, 78, 216);
          doc.setFont('courier', 'bold');
          doc.text(cRow, M, y);
          y += 11;
          doc.setTextColor(0, 0, 0);
          doc.setFont('courier', 'normal');
        }
        const wrapped = doc.splitTextToSize(l.text, CW);
        for (const w of wrapped) {
          ensure(12);
          doc.text(w, M, y);
          y += 11;
        }
        ensure(10);
        doc.setFontSize(7);
        doc.setTextColor(140, 145, 155);
        doc.text(`(${fmtClock(l.start)}–${fmtClock(l.end)})`, M, y);
        doc.setTextColor(0, 0, 0);
        doc.setFontSize(9);
        y += 12;
      },
    });
  }
  for (const b of looseBlocks) {
    items.push({
      start: b.start,
      draw: () => {
        ensure(12);
        doc.setFontSize(8);
        doc.setTextColor(90, 95, 105);
        doc.text(`[${fmtClock(b.start)}]`, M, y);
        doc.setTextColor(29, 78, 216);
        doc.setFont('courier', 'bold');
        doc.text(b.chords.map((c) => c.chordName).join('  '), M + 48, y);
        doc.setFont('courier', 'normal');
        doc.setTextColor(0, 0, 0);
        doc.setFontSize(9);
        y += 13;
      },
    });
  }
  items.sort((a, b) => a.start - b.start);
  if (!items.length) {
    if (!lyrics.length) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(120, 125, 135);
      doc.text('(sem letra nesta música)', M, y);
      y += 14;
      doc.setTextColor(0, 0, 0);
    }
  }
  for (const it of items) it.draw();
  // resumo da cifra por compasso no rodapé da seção
  if (sortedChords.length) {
    y += 6;
    ensure(24);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('Cifra por compasso', M, y);
    y += 12;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(90, 95, 105);
    const seq = sortedChords.map((c) => `#${String(c.measure).padStart(3, '0')} ${fmtClock(c.startTime)} ${c.chordName}`).join('   ·   ');
    for (const line of doc.splitTextToSize(seq, CW)) {
      ensure(9);
      doc.text(line, M, y);
      y += 9;
    }
    doc.setTextColor(0, 0, 0);
  }

  // ---------------- páginas de tablatura (SVG → svg2pdf) ----------------
  const barsPerSystem = 4;
  const maxSystems = 6;
  const perPage = barsPerSystem * maxSystems;
  let pageNo = 0;
  const totalTabPages = Math.max(1, Math.ceil(Math.max(1, tab.bars) / perPage));
  for (let barStart = 0; barStart < Math.max(1, tab.bars); barStart += perPage) {
    doc.addPage();
    pageNo++;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(tabData.alphatex ? `${song.title} — Tablatura` : song.title, M, M + 6, { maxWidth: CW });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(120, 125, 135);
    doc.text(
      `AlphaTab/AlphaTex v${tr?.version ?? 1} · compassos ${barStart + 1}–${Math.min(tab.bars, barStart + perPage)} de ${tab.bars} · página ${pageNo}/${totalTabPages}`,
      M,
      M + 21,
    );
    doc.setTextColor(0, 0, 0);
    const built = buildTabSvgPage(tab, chords, barStart, barsPerSystem, maxSystems);
    const parser = new DOMParser();
    const el = parser.parseFromString(built.svg, 'image/svg+xml').documentElement as unknown as SVGElement;
    try {
      // svg2pdf anexa doc.svg via import 'svg2pdf.js'
      await (doc as any).svg(el, { x: M, y: M + 32, width: CW, height: built.height });
    } catch {
      // fallback: sem svg2pdf, desenha os compassos em texto (não deve ocorrer em navegador)
      doc.setFont('courier', 'normal');
      doc.setFontSize(9);
      doc.text(tabData.alphatex.slice(0, 400), M, M + 40);
    }
  }
  return doc.output('blob');
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
