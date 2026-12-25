import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '../db/prisma';

export async function writeAuditEvent(
  tx: PrismaTx,
  input: {
    actorUserId?: string | null;
    eventType: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Prisma.InputJsonValue;
  },
): Promise<void> {
  // Use createMany (no RETURNING clause) so INSERT succeeds under RLS without
  // requiring SELECT visibility during unauthenticated public_auth flows.
  await tx.auditLog.createMany({
    data: [
      {
        actorUserId: input.actorUserId ?? null,
        eventType: input.eventType,
        entityType: input.entityType,
        entityId: input.entityId ?? null,
        metadata: input.metadata ?? {},
      },
    ],
  });
}
