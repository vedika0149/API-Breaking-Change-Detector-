import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { getEnv } from '../config/env';

let poolInstance: Pool | null = null;
let prismaInstance: PrismaClient | null = null;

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

/**
 * Execute database work inside a transaction with transaction-local
 * PostgreSQL RLS context (`SET LOCAL app.current_user_id`), ensuring
 * ownership isolation even when using connection pooling.
 */
export async function withUserRlsContext<T>(
  userId: string,
  fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>,
): Promise<T> {
  const prisma = getPrisma();
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId}, true)`;
    return fn(tx);
  });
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
