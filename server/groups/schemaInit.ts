import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPrismaClient } from '../db/client.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let schemaReadyPromise: Promise<void> | null = null;

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inDollarBlock = false;
  let i = 0;

  while (i < sql.length) {
    if (sql[i] === '$' && sql[i + 1] === '$') {
      inDollarBlock = !inDollarBlock;
      current += '$$';
      i += 2;
      continue;
    }
    if (sql[i] === ';' && !inDollarBlock) {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      i += 1;
      continue;
    }
    current += sql[i];
    i += 1;
  }
  const trailing = current.trim();
  if (trailing) statements.push(trailing);
  return statements;
}

/**
 * Ensures the idempotent `0006_group_orders` migration DDL is applied in
 * environments where the CLI shell does not receive DATABASE_URL (only the
 * running server process does). Safe to run repeatedly on startup.
 */
export async function ensureGroupOrderSchema(): Promise<void> {
  if (schemaReadyPromise) return schemaReadyPromise;

  schemaReadyPromise = (async () => {
    const migrationPath = path.resolve(
      __dirname,
      '../../prisma/migrations/0006_group_orders/migration.sql',
    );
    const rawSql = fs.readFileSync(migrationPath, 'utf8');
    const stripped = rawSql
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    const statements = splitSqlStatements(stripped);
    const prisma = getPrismaClient();

    for (const stmt of statements) {
      await prisma.$executeRawUnsafe(stmt);
    }
  })().catch((err: unknown) => {
    schemaReadyPromise = null;
    throw err;
  });

  return schemaReadyPromise;
}
