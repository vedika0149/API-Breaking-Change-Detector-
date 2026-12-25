import { Prisma } from '@prisma/client';
import { NotFoundError } from '../lib/errors';

/**
 * Ownership-scoped repository pattern (IDOR protection).
 *
 * Every repository method that reads or mutates user-owned resources MUST:
 *   1. Execute inside `withUserContext(scope.ownerId, ...)` (PostgreSQL RLS).
 *   2. Require `OwnershipScope` (`{ ownerId: string }`) and include `ownerId`
 *      in the WHERE clause as defense-in-depth.
 *   3. Throw `404 NotFoundError` (never `403`) when a resource is missing or
 *      belongs to another user, so resource existence is never leaked.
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

  protected requireOwned<T>(record: T | null, resourceName = 'Resource'): T {
    if (!record) {
      throw new NotFoundError(`${resourceName} not found`, 'NOT_FOUND');
    }
    return record;
  }
}
