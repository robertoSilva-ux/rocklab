// Braço virtual SVG (F3.2): 6 cordas, casas numeradas, corda/casa ativas destacadas,
// opacidade proporcional à confidence da nota (heurística do engine).
import { confOpacity, type PlayNote } from './tabModel';

interface FretboardProps {
  tuning: string; // EADGBE | HALF_DOWN | DROP_D
  openMidi: number[]; // low → high (6→1)
  active: PlayNote[];
  capo?: number;
}

const FRETS = 15;
const W = 980;
const H = 172;
const X0 = 78; // nut
const X1 = W - 18;
const Y0 = 34; // corda 1 (aguda) no topo
const Y1 = 132; // corda 6
const OPEN_X = 34; // coluna das cordas soltas (casa 0)

const STRING_NAMES = ['E', 'A', 'D', 'G', 'B', 'E'];
const TUNING_NAMES: Record<string, string[]> = {
  EADGBE: ['E', 'A', 'D', 'G', 'B', 'E'],
  HALF_DOWN: ['Eb', 'Ab', 'Db', 'Gb', 'Bb', 'Eb'],
  DROP_D: ['D', 'A', 'D', 'G', 'B', 'E'],
};
const FRET_MARKERS = [3, 5, 7, 9, 12, 15];

function stringY(s: number): number {
  // s = 1 (aguda, topo) .. 6 (grave, base)
  const idx = s - 1;
  return Y0 + ((Y1 - Y0) * idx) / 5;
}

function fretX(fret: number): number {
  // centro da casa (fret >= 1)
  const fw = (X1 - X0) / FRETS;
  return X0 + fw * (fret - 0.5);
}

export function Fretboard({ tuning, openMidi, active, capo = 0 }: FretboardProps) {
  const names = TUNING_NAMES[tuning] ?? STRING_NAMES;
  const fw = (X1 - X0) / FRETS;
  // cordas com peso visual: graves um pouco mais grossas
  const strings = [1, 2, 3, 4, 5, 6];
  return (
    <div className="fretboard">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Braço da guitarra ${tuning}`} preserveAspectRatio="xMidYMid meet">
        {/* casas: zebra suave + numeradas */}
        {Array.from({ length: FRETS }, (_, i) => i + 1).map((f) => (
          <g key={f}>
            <rect
              x={X0 + fw * (f - 1)}
              y={Y0 - 12}
              width={fw}
              height={Y1 - Y0 + 24}
              className={f % 2 === 0 ? 'fb-fret fb-fret-even' : 'fb-fret fb-fret-odd'}
            />
            <text x={fretX(f)} y={Y1 + 16} className="fb-num" textAnchor="middle" fontSize="11">
              {f}
            </text>
          </g>
        ))}
        {/* marcadores de casa */}
        {FRET_MARKERS.filter((f) => f <= FRETS).map((f) => (
          <g key={`m${f}`}>
            {f === 12 ? (
              <>
                <circle cx={fretX(f)} cy={Y0 + 14} r={3.2} className="fb-dot" />
                <circle cx={fretX(f)} cy={Y1 - 14} r={3.2} className="fb-dot" />
              </>
            ) : (
              <circle cx={fretX(f)} cy={(Y0 + Y1) / 2} r={3.2} className="fb-dot" />
            )}
          </g>
        ))}
        {/* pestana (nut) */}
        <rect x={X0 - 4} y={Y0 - 12} width={5} height={Y1 - Y0 + 24} rx={1.5} className="fb-nut" />
        {/* cordas */}
        {strings.map((s) => (
          <line
            key={`s${s}`}
            x1={X0 - 4}
            x2={X1}
            y1={stringY(s)}
            y2={stringY(s)}
            className={`fb-string fb-string-${s}`}
            strokeWidth={1.1 + (s - 1) * 0.24}
          />
        ))}
        {/* nomes da afinação (esquerda) */}
        {strings.map((s) => (
          <text key={`t${s}`} x={10} y={stringY(s) + 4} className="fb-tuning" fontSize="11">
            {names[6 - s] ?? ''}
          </text>
        ))}
        {/* casa 0 (corda solta) */}
        <text x={OPEN_X} y={Y1 + 16} className="fb-num" textAnchor="middle" fontSize="11">
          0
        </text>
        {/* notas ativas */}
        {active.map((n) => {
          if (n.string < 1 || n.string > 6) return null;
          const cy = stringY(n.string);
          const cx = n.fret <= 0 ? OPEN_X : fretX(n.fret);
          const op = confOpacity(n.confidence);
          return (
            <g key={`${n.string}-${n.fret}-${n.start.toFixed(2)}`} className="fb-active" opacity={op}>
              <circle cx={cx} cy={cy} r={12.5} className="fb-note" />
              <text x={cx} y={cy + 4.5} textAnchor="middle" fontSize="12" className="fb-note-txt">
                {n.fret}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="small muted fb-caption">
        {capo > 0 ? `capo ${capo} · ` : ''}
        {tuning} · {names.join(' ')} · opacidade = confiança da nota (hover/legenda: 0,8 sólido)
        {openMidi.length === 6 ? ` · MIDI ${openMidi.join(' ')}` : ''}
      </div>
    </div>
  );
}
