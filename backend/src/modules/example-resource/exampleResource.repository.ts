import crypto from 'node:crypto';
import { withUserContext } from '../../db/prisma';
import type { PaginatedResult } from '../../lib/pagination';
import { BaseOwnedRepository, type OwnershipScope } from '../../repositories/base.repository';

export interface ExampleResource {
  id: string;
  ownerId: string;
  name: string;
  createdAt: Date;
}

export const EXAMPLE_SORT_FIELDS = ['createdAt', 'name'] as const;
export type ExampleSortField = (typeof EXAMPLE_SORT_FIELDS)[number];

/**
 * Documented reference repository demonstrating the IDOR-safe ownership pattern
 * without adding a real database table. Every operation runs inside
 * `withUserContext(scope.ownerId, ...)` and filters explicitly by `ownerId`.
 */
export class ExampleResourceRepository extends BaseOwnedRepository {
  private readonly store = new Map<string, ExampleResource>();

  async createForOwner(scope: OwnershipScope, name: string): Promise<ExampleResource> {
    const ownerId = this.assertOwnerId(scope);
    return withUserContext(ownerId, async () => {
      const item: ExampleResource = {
        id: crypto.randomUUID(),
        ownerId,
        name,
        createdAt: new Date(),
      };
      this.store.set(item.id, item);
      return item;
    });
  }

  async listForOwner(
    scope: OwnershipScope,
    opts: { limit: number; offset: number; sortBy: ExampleSortField; sortOrder: 'asc' | 'desc' },
  ): Promise<PaginatedResult<ExampleResource>> {
    const ownerId = this.assertOwnerId(scope);
    return withUserContext(ownerId, async () => {
      const owned = Array.from(this.store.values()).filter((r) => r.ownerId === ownerId);
      owned.sort((a, b) => {
        const cmp =
          opts.sortBy === 'name'
            ? a.name.localeCompare(b.name)
            : a.createdAt.getTime() - b.createdAt.getTime();
        return opts.sortOrder === 'asc' ? cmp : -cmp;
      });
      return {
        items: owned.slice(opts.offset, opts.offset + opts.limit),
        pagination: { limit: opts.limit, offset: opts.offset, total: owned.length },
      };
    });
  }

  async findForOwnerOrThrow(scope: OwnershipScope, id: string): Promise<ExampleResource> {
    const ownerId = this.assertOwnerId(scope);
    return withUserContext(ownerId, async () => {
      const row = this.store.get(id);
      const owned = row && row.ownerId === ownerId ? row : null;
      return this.requireOwned(owned, 'ExampleResource');
    });
  }

  async updateForOwnerOrThrow(
    scope: OwnershipScope,
    id: string,
    name: string,
  ): Promise<ExampleResource> {
    const ownerId = this.assertOwnerId(scope);
    return withUserContext(ownerId, async () => {
      const row = this.store.get(id);
      const owned = row && row.ownerId === ownerId ? row : null;
      const existing = this.requireOwned(owned, 'ExampleResource');
      const updated: ExampleResource = { ...existing, name };
      this.store.set(id, updated);
      return updated;
    });
  }

  async deleteForOwnerOrThrow(scope: OwnershipScope, id: string): Promise<void> {
    const ownerId = this.assertOwnerId(scope);
    return withUserContext(ownerId, async () => {
      const row = this.store.get(id);
      const owned = row && row.ownerId === ownerId ? row : null;
      this.requireOwned(owned, 'ExampleResource');
      this.store.delete(id);
    });
  }
}
