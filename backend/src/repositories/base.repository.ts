import { Prisma } from '@prisma/client';

/**
 * Ownership-scoped repository pattern.
 *
 * Every repository method that reads or mutates user-owned resources MUST
 * accept an explicit `OwnershipScope` (`{ ownerId: string }`) and apply BOTH:
 *   1. PostgreSQL RLS via `withUserRlsContext(scope.ownerId, ...)`
 *   2. Explicit `where: { ownerId: scope.ownerId, ... }` filtering in Prisma
 *      as defense-in-depth so ownership scoping cannot be forgotten.
 */
export interface OwnershipScope {
  readonly ownerId: string;
}

export type TransactionClient = Prisma.TransactionClient;

export abstract class BaseOwnedRepository {
  protected assertOwnerId(scope: OwnershipScope): string {
    if (!scope.ownerId || scope.ownerId.trim().length === 0) {
      throw new Error('OwnershipScope.ownerId is required for repository operations');
    }
    return scope.ownerId;
  }
}

/**
 * Example pattern for Phase 2+ domain repositories (no real table queries yet).
 */
export class ExampleOwnedRepository extends BaseOwnedRepository {
  async listByOwnerPlaceholder(
    scope: OwnershipScope,
  ): Promise<{ ownerId: string; items: never[] }> {
    const ownerId = this.assertOwnerId(scope);
    return { ownerId, items: [] };
  }
}
