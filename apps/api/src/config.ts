import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';

const HERE = path.dirname(fileURLToPath(import.meta.url)); // apps/api/src

export const REPO_ROOT = path.resolve(HERE, '../../..');

/** Diretório de dados (data/<sourceKey>/...) — relativo à raiz do repo por padrão. */
export const DATA_DIR = process.env['ROCKLAB_DATA_DIR']
  ? path.resolve(REPO_ROOT, process.env['ROCKLAB_DATA_DIR']!)
  : path.join(REPO_ROOT, 'data');

/** Binário da CLI do engine (Python). */
export const ENGINE_BIN =
  process.env['ROCKLAB_ENGINE_BIN'] ?? path.join(REPO_ROOT, 'engine/.venv/bin/rocklab-engine');

export const PORT = Number(process.env['PORT'] ?? 5174);

export const STAGES = ['IMPORT', 'SEPARATE', 'TRANSCRIBE', 'CHORDS', 'LYRICS', 'ARRANGE'] as const;
export type Stage = (typeof STAGES)[number];
