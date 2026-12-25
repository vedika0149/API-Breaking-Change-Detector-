import type { PrismaTx } from '../db/prisma';

export async function recordLoginAttempt(
  tx: PrismaTx,
  input: {
    email: string;
    userId?: string | null;
    ipAddress: string;
    userAgent?: string | null;
    succeeded: boolean;
    failureReason?: string | null;
  },
): Promise<void> {
  await tx.loginAttempt.create({
    data: {
      email: input.email.toLowerCase(),
      userId: input.userId ?? null,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent ? input.userAgent.slice(0, 512) : null,
      succeeded: input.succeeded,
      failureReason: input.failureReason ?? null,
    },
  });
}

export async function getRecentFailureStats(
  tx: PrismaTx,
  email: string,
  ipAddress: string,
  windowMinutes = 15,
): Promise<{ count: number; latestAt: Date | null }> {
  const since = new Date(Date.now() - windowMinutes * 60 * 1000);
  const failures = await tx.loginAttempt.findMany({
    where: {
      email: { equals: email, mode: 'insensitive' },
      ipAddress,
      succeeded: false,
      createdAt: { gte: since },
    },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });

  return {
    count: failures.length,
    latestAt: failures[0]?.createdAt ?? null,
  };
}
