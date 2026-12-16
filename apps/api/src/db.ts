import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';

/** Cliente Prisma (SQLite via driver adapter better-sqlite3 — Prisma 7). */
export function createPrismaClient(databaseUrl?: string): PrismaClient {
  const url = databaseUrl ?? process.env['DATABASE_URL'];
  if (!url) {
    throw new Error('DATABASE_URL não definida (copie .env.example para .env)');
  }
  const adapter = new PrismaBetterSqlite3({ url });
  return new PrismaClient({ adapter });
}
