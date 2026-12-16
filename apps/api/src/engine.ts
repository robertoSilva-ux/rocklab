// Runner do engine: spawna `rocklab-engine <argv…>`, lê PROGRESS do stderr e o JSON final do stdout.
// Contrato: docs/engine-contract.md
import { spawn } from 'node:child_process';

export interface EngineOk {
  ok: true;
  result: Record<string, unknown>;
}
export interface EngineFail {
  ok: false;
  error: { code: string; message: string; details?: unknown };
  exitCode: number | null;
}
export type EngineRunResult = EngineOk | EngineFail;

export type ProgressHandler = (pct: number, msg: string) => void;

export interface EngineRunner {
  run(argv: string[], onProgress: ProgressHandler): Promise<EngineRunResult>;
}

const PROGRESS_RE = /^PROGRESS\s+(\d{1,3})\s?(.*)$/;

export function createEngineRunner(bin: string): EngineRunner {
  return {
    run(argv, onProgress) {
      return new Promise((resolve) => {
        const child = spawn(bin, argv, { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderrTail = '';
        let buf = '';
        child.stdout.on('data', (d: Buffer) => {
          stdout += d.toString('utf8');
        });
        child.stderr.on('data', (d: Buffer) => {
          const text = d.toString('utf8');
          stderrTail = (stderrTail + text).slice(-2000);
          buf += text;
          let idx: number;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx).replace(/\r$/, '');
            buf = buf.slice(idx + 1);
            const m = PROGRESS_RE.exec(line);
            if (m) onProgress(Number(m[1]), m[2] ?? '');
          }
        });
        child.on('error', (err) => {
          resolve({
            ok: false,
            error: { code: 'ENGINE_SPAWN_FAILED', message: err.message },
            exitCode: null,
          });
        });
        child.on('close', (code) => {
          let parsed: Record<string, unknown> | null = null;
          const lines = stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          for (let i = lines.length - 1; i >= 0; i--) {
            try {
              parsed = JSON.parse(lines[i]!) as Record<string, unknown>;
              break;
            } catch {
              /* linha não-JSON — ignora */
            }
          }
          if (code === 0 && parsed) {
            resolve({ ok: true, result: parsed });
            return;
          }
          const errObj = (parsed?.['error'] ?? null) as { code?: string; message?: string; details?: unknown } | null;
          resolve({
            ok: false,
            exitCode: code,
            error: {
              code: errObj?.code ?? 'ENGINE_FAILED',
              message: errObj?.message ?? (stderrTail.split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? `exit ${code}`),
              details: errObj?.details,
            },
          });
        });
      });
    },
  };
}
