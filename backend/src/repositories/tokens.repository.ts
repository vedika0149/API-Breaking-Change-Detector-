import type { PrismaTx } from '../db/prisma';

export async function createEmailVerificationToken(
  tx: PrismaTx,
  input: { userId: string; email: string; tokenHash: Buffer; expiresAt: Date },
): Promise<void> {
  // Invalidate earlier unused verification tokens for this user
  await tx.emailVerificationToken.updateMany({
    where: { userId: input.userId, usedAt: null },
    data: { usedAt: new Date() },
  });

  await tx.emailVerificationToken.create({
    data: {
      userId: input.userId,
      email: input.email.toLowerCase(),
      tokenHash: new Uint8Array(input.tokenHash),
      expiresAt: input.expiresAt,
    },
  });
}

export async function consumeEmailVerificationToken(
  tx: PrismaTx,
  tokenHash: Buffer,
): Promise<{ userId: string; email: string } | null> {
  const now = new Date();
  const record = await tx.emailVerificationToken.findUnique({
    where: { tokenHash: new Uint8Array(tokenHash) },
  });
  if (!record) return null;

  // Enforce single-use atomically via conditional UPDATE
  const updated = await tx.emailVerificationToken.updateMany({
    where: {
      id: record.id,
      usedAt: null,
      expiresAt: { gt: now },
    },
    data: { usedAt: now },
  });

  if (updated.count !== 1) return null;
  return { userId: record.userId, email: record.email };
}

export async function createPasswordResetToken(
  tx: PrismaTx,
  input: { userId: string; tokenHash: Buffer; expiresAt: Date },
): Promise<void> {
  // Creating a new reset token invalidates earlier unused ones
  await tx.passwordResetToken.updateMany({
    where: { userId: input.userId, usedAt: null },
    data: { usedAt: new Date() },
  });

  await tx.passwordResetToken.create({
    data: {
      userId: input.userId,
      tokenHash: new Uint8Array(input.tokenHash),
      expiresAt: input.expiresAt,
    },
  });
}

export async function consumePasswordResetToken(
  tx: PrismaTx,
  tokenHash: Buffer,
): Promise<{ userId: string } | null> {
  const now = new Date();
  const record = await tx.passwordResetToken.findUnique({
    where: { tokenHash: new Uint8Array(tokenHash) },
  });
  if (!record) return null;

  // Enforce single-use atomically via conditional UPDATE
  const updated = await tx.passwordResetToken.updateMany({
    where: {
      id: record.id,
      usedAt: null,
      expiresAt: { gt: now },
    },
    data: { usedAt: now },
  });

  if (updated.count !== 1) return null;
  return { userId: record.userId };
}
