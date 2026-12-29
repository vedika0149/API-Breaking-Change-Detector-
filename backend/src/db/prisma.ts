import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { getEnv } from '../config/env';

let poolInstance: Pool | null = null;
let prismaInstance: PrismaClient | null = null;

const DEFAULT_TX_TIMEOUT_MS = 5_000;
const DEFAULT_TX_MAX_WAIT_MS = 2_000;

function createPool(): Pool {
  const env = getEnv();
  return new Pool({
    connectionString: env.DATABASE_URL,
    // Sensible pool size for ~100 users on Render + managed PostgreSQL
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ssl: env.NODE_ENV === 'production' ? { rejectUnauthorized: true } : undefined,
  });
}

export function getPrisma(): PrismaClient {
  if (!prismaInstance) {
    poolInstance = createPool();
    const adapter = new PrismaPg(poolInstance);
    prismaInstance = new PrismaClient({ adapter });
  }
  return prismaInstance;
}

export async function checkDatabaseHealth(): Promise<void> {
  const prisma = getPrisma();
  await prisma.$queryRaw`SELECT 1`;
}

export type PrismaTx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

export interface TransactionContextOptions {
  timeoutMs?: number;
  maxWaitMs?: number;
}

/**
 * Execute database work inside a short interactive Prisma transaction with
 * transaction-local PostgreSQL RLS context (`SELECT set_config('app.current_user_id', $1, true)`).
 * Because it is transaction-local (`is_local = true`), the setting is cleared
 * automatically on COMMIT/ROLLBACK and cannot leak across pooled connections.
 */
export async function withUserContext<T>(
  userId: string,
  fn: (tx: PrismaTx) => Promise<T>,
  options: TransactionContextOptions = {},
): Promise<T> {
  const prisma = getPrisma();
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId}, true)`;
      return fn(tx);
    },
    {
      timeout: options.timeoutMs ?? DEFAULT_TX_TIMEOUT_MS,
      maxWait: options.maxWaitMs ?? DEFAULT_TX_MAX_WAIT_MS,
    },
  );
}

/**
 * Backwards-compatible alias for `withUserContext`.
 */
export const withUserRlsContext = withUserContext;

/**
 * Execute unauthenticated auth-flow work (register, login, verify, reset,
 * refresh) inside a short transaction with `SET LOCAL app.auth_context = 'public_auth'`.
 */
export async function withPublicAuthRlsContext<T>(
  fn: (tx: PrismaTx) => Promise<T>,
  options: TransactionContextOptions = {},
): Promise<T> {
  const prisma = getPrisma();
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.auth_context', 'public_auth', true)`;
      return fn(tx);
    },
    {
      timeout: options.timeoutMs ?? DEFAULT_TX_TIMEOUT_MS,
      maxWait: options.maxWaitMs ?? DEFAULT_TX_MAX_WAIT_MS,
    },
  );
}

/**
 * Execute comparison background worker DB operations inside a short transaction
 * with `SET LOCAL app.auth_context = 'comparison_worker'`. Restricted by ESLint
 * to `src/modules/comparison/worker/` only.
 */
export async function withComparisonWorkerContext<T>(
  fn: (tx: PrismaTx) => Promise<T>,
  options: TransactionContextOptions = {},
): Promise<T> {
  const prisma = getPrisma();
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.auth_context', 'comparison_worker', true)`;
      return fn(tx);
    },
    {
      timeout: options.timeoutMs ?? 15_000,
      maxWait: options.maxWaitMs ?? DEFAULT_TX_MAX_WAIT_MS,
    },
  );
}

export async function disconnectPrisma(): Promise<void> {
  if (prismaInstance) {
    await prismaInstance.$disconnect();
    prismaInstance = null;
  }
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = null;
  }
}
