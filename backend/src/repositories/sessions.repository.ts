import crypto from 'node:crypto';
import type { Session } from '@prisma/client';
import type { PrismaTx } from '../db/prisma';

export const MAX_ACTIVE_SESSIONS_PER_USER = 10;

export async function createSessionWithCap(
  tx: PrismaTx,
  input: {
    userId: string;
    tokenHash: Buffer;
    familyId?: string;
    expiresAt: Date;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
): Promise<Session> {
  const activeSessions = await tx.session.findMany({
    where: {
      userId: input.userId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });

  if (activeSessions.length >= MAX_ACTIVE_SESSIONS_PER_USER) {
    const evictCount = activeSessions.length - MAX_ACTIVE_SESSIONS_PER_USER + 1;
    const idsToEvict = activeSessions.slice(0, evictCount).map((s) => s.id);
    await tx.session.updateMany({
      where: { id: { in: idsToEvict } },
      data: { revokedAt: new Date() },
    });
  }

  return tx.session.create({
    data: {
      userId: input.userId,
      tokenHash: new Uint8Array(input.tokenHash),
      familyId: input.familyId ?? crypto.randomUUID(),
      expiresAt: input.expiresAt,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ? input.userAgent.slice(0, 512) : null,
    },
  });
}

export async function findSessionByTokenHash(
  tx: PrismaTx,
  tokenHash: Buffer,
): Promise<Session | null> {
  return tx.session.findUnique({
    where: { tokenHash: new Uint8Array(tokenHash) },
  });
}

export async function findSessionById(tx: PrismaTx, sessionId: string): Promise<Session | null> {
  return tx.session.findUnique({
    where: { id: sessionId },
  });
}

export async function rotateSession(
  tx: PrismaTx,
  oldSession: Session,
  input: {
    newTokenHash: Buffer;
    newExpiresAt: Date;
    ipAddress?: string | null;
    userAgent?: string | null;
  },
): Promise<Session> {
  const now = new Date();
  const nextSession = await tx.session.create({
    data: {
      userId: oldSession.userId,
      tokenHash: new Uint8Array(input.newTokenHash),
      familyId: oldSession.familyId,
      expiresAt: input.newExpiresAt,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ? input.userAgent.slice(0, 512) : null,
      lastUsedAt: now,
    },
  });

  await tx.session.update({
    where: { id: oldSession.id },
    data: {
      revokedAt: now,
      replacedBy: nextSession.id,
      lastUsedAt: now,
    },
  });

  return nextSession;
}

export async function revokeSessionById(tx: PrismaTx, sessionId: string): Promise<void> {
  await tx.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function revokeSessionFamily(tx: PrismaTx, familyId: string): Promise<number> {
  const result = await tx.session.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

export async function revokeAllUserSessions(tx: PrismaTx, userId: string): Promise<number> {
  const result = await tx.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

export async function touchSessionLastUsed(tx: PrismaTx, sessionId: string): Promise<void> {
  await tx.session.update({
    where: { id: sessionId },
    data: { lastUsedAt: new Date() },
  });
}
