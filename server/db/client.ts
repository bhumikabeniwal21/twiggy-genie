import { PrismaClient } from '@prisma/client';
import { env } from '../config/env.ts';

export interface DatasetCounts {
  restaurants: number;
  dishes: number;
  cities: number;
}

export interface DatabaseStatus {
  configured: boolean;
  connected: boolean;
  provider: 'postgresql';
  orm: 'prisma';
  tableCount?: number;
  dataset?: DatasetCounts;
  message: string;
}

const globalForPrisma = globalThis as typeof globalThis & {
  __twiggyPrisma?: PrismaClient;
};

/**
 * Lazy singleton PrismaClient reading DATABASE_URL strictly from the server
 * environment. Never logs or exposes the connection string or password.
 */
export function getPrismaClient(): PrismaClient {
  if (!env.isDatabaseConfigured) {
    throw new DatabaseUnavailableError(
      'DATABASE_URL is not configured in the server environment.',
    );
  }

  if (!globalForPrisma.__twiggyPrisma) {
    globalForPrisma.__twiggyPrisma = new PrismaClient({
      log: env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
    });
  }

  return globalForPrisma.__twiggyPrisma;
}

export const prisma = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const client = getPrismaClient();
    const value = Reflect.get(client, prop, client);
    return typeof value === 'function' ? value.bind(client) : value;
  },
});

function sanitizeDbErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Database connection check failed.';
  return raw
    .replace(/postgres(ql)?:\/\/\S+/gi, '[redacted]')
    .replace(/password\s*=\s*\S+/gi, 'password=[redacted]')
    .split('\n')
    .filter(Boolean)
    .slice(-1)[0]
    ?.slice(0, 180) ?? 'Database connection check failed.';
}

/**
 * Executes a real `SELECT 1` connectivity check, counts public tables, and
 * reports live imported dataset counts without exposing credentials.
 */
export async function checkDatabaseConnection(): Promise<DatabaseStatus> {
  if (!env.isDatabaseConfigured) {
    return {
      configured: false,
      connected: false,
      provider: 'postgresql',
      orm: 'prisma',
      message:
        'DATABASE_URL is not configured yet. Connect PostgreSQL and run Prisma migrations to enable live persistence.',
    };
  }

  try {
    const client = getPrismaClient();
    await client.$queryRaw`SELECT 1 AS ok`;
    const [tableRows, restaurantCount, dishCount, cityRows] = await Promise.all([
      client.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count
        FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
          AND table_name <> '_prisma_migrations'
      `,
      client.restaurant.count(),
      client.dish.count(),
      client.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(DISTINCT city)::bigint AS count FROM restaurants
      `,
    ]);
    const tableCount = Number(tableRows[0]?.count ?? 0);
    const cities = Number(cityRows[0]?.count ?? 0);

    return {
      configured: true,
      connected: true,
      provider: 'postgresql',
      orm: 'prisma',
      tableCount,
      dataset: {
        restaurants: restaurantCount,
        dishes: dishCount,
        cities,
      },
      message: 'Connected to PostgreSQL via Prisma ORM.',
    };
  } catch (err: unknown) {
    return {
      configured: true,
      connected: false,
      provider: 'postgresql',
      orm: 'prisma',
      message: `PostgreSQL connection failed: ${sanitizeDbErrorMessage(err)}`,
    };
  }
}

/**
 * Synchronous configuration snapshot used by routes not yet migrated to live
 * Prisma queries. Use `checkDatabaseConnection()` for live readiness checks.
 */
export function getDatabaseStatus(): DatabaseStatus {
  if (!env.isDatabaseConfigured) {
    return {
      configured: false,
      connected: false,
      provider: 'postgresql',
      orm: 'prisma',
      message:
        'DATABASE_URL is not configured yet. Connect PostgreSQL and run Prisma migrations to enable live persistence.',
    };
  }

  return {
    configured: true,
    connected: false,
    provider: 'postgresql',
    orm: 'prisma',
    message:
      'PostgreSQL is configured and migrated via Prisma, but this endpoint query handler is not wired yet.',
  };
}

export class DatabaseUnavailableError extends Error {
  public readonly code = 'DATABASE_NOT_CONNECTED' as const;

  constructor(message?: string) {
    super(
      message ??
        'PostgreSQL database is not connected yet. Configure DATABASE_URL and run Prisma migrations to activate this endpoint.',
    );
    this.name = 'DatabaseUnavailableError';
  }
}

export function assertDatabaseReady(): never {
  throw new DatabaseUnavailableError(getDatabaseStatus().message);
}

export async function disconnectDatabase(): Promise<void> {
  if (globalForPrisma.__twiggyPrisma) {
    const client = globalForPrisma.__twiggyPrisma;
    globalForPrisma.__twiggyPrisma = undefined;
    await client.$disconnect().catch(() => {});
  }
}
