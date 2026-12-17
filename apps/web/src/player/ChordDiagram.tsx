// Diagrama de acorde (caixa de 5 casas) desenhado em SVG a partir do ChordShape inferido (F3.3).
import type { ChordShape } from './cifraModel';

interface ChordDiagramProps {
  name: string;
  shape: ChordShape | null;
  size?: number;
}

const W = 216;
const H = 232;
const X0 = 40;
const DX = 28;
const Y0 = 54;
const DY = 32;

const sx = (idx: number) => X0 + DX * idx; // idx 0 = corda 6 (grave) … 5 = corda 1

export function ChordDiagram({ name, shape, size }: ChordDiagramProps) {
  const style = size ? { width: size, height: Math.round((size * H) / W) } : undefined;
  if (!shape) {
    return (
      <div className="chord-diagram empty" style={style} aria-label={`sem digitação para ${name}`}>
        <span className="small muted">sem digitação inferida para {name}</span>
      </div>
    );
  }
  const { frets, baseFret, barre } = shape;
  const rowY = (fret: number) => Y0 + (fret - baseFret) * DY;
  const dots = frets
    .map((f, idx) => ({ f, idx }))
    .filter((d): d is { f: number; idx: number } => d.f != null && d.f > 0);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="chord-diagram"
      style={style}
      role="img"
      aria-label={`Diagrama do acorde ${name}${baseFret > 1 ? ` (casa ${baseFret})` : ''}`}
    >
      {/* cordas verticais */}
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <line key={`s${i}`} x1={sx(i)} x2={sx(i)} y1={Y0} y2={Y0 + DY * 5} className={i === 0 ? 'cd-string cd-string-low' : 'cd-string'} />
      ))}
      {/* trastes horizontais */}
      {[0, 1, 2, 3, 4, 5].map((k) => (
        <line
          key={`f${k}`}
          x1={X0 - 4}
          x2={sx(5) + 4}
          y1={Y0 + DY * k}
          y2={Y0 + DY * k}
          className={k === 0 && baseFret === 1 ? 'cd-nut' : 'cd-fret'}
        />
      ))}
      {baseFret > 1 && (
        <text x={14} y={Y0 + 14} className="cd-base" fontSize="12">
          {baseFret}ª
        </text>
      )}
      {/* marcadores de corda solta / abafada */}
      {frets.map((f, idx) =>
        f === null ? (
          <text key={`m${idx}`} x={sx(idx)} y={Y0 - 14} textAnchor="middle" className="cd-mute" fontSize="14">
            ×
          </text>
        ) : f === 0 ? (
          <circle key={`o${idx}`} cx={sx(idx)} cy={Y0 - 22} r={5.5} className="cd-open" />
        ) : null,
      )}
      {/* pestana */}
      {barre && (
        <rect
          x={sx(barre.from) - 10}
          y={rowY(barre.fret) + DY / 2 - 10}
          width={sx(barre.to) - sx(barre.from) + 20}
          height={20}
          rx={10}
          className="cd-barre"
        />
      )}
      {/* dedos */}
      {dots.map((d) => (
        <circle key={`d${d.idx}`} cx={sx(d.idx)} cy={rowY(d.f) + DY / 2} r={10.5} className="cd-dot" />
      ))}
      {dots.map((d) => (
        <text key={`t${d.idx}`} x={sx(d.idx)} y={rowY(d.f) + DY / 2 + 4} textAnchor="middle" className="cd-dot-txt" fontSize="11">
          {d.f}
        </text>
      ))}
      {/* nome das cordas (afinação padrão como referência visual; afinação real fica no cabeçalho) */}
      <text x={X0} y={H - 6} textAnchor="middle" fontSize="9" className="cd-tune">
        6
      </text>
      <text x={sx(5)} y={H - 6} textAnchor="middle" fontSize="9" className="cd-tune">
        1
      </text>
    </svg>
  );
}
