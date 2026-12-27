import type { Project } from '@prisma/client';
import type { PrismaTx } from '../db/prisma';
import type { PaginatedResult } from '../lib/pagination';
import { BaseOwnedRepository, type OwnershipScope } from './base.repository';

export type ProjectSortField = 'createdAt' | 'updatedAt' | 'name';

export class ProjectsRepository extends BaseOwnedRepository {
  async countActiveForOwner(tx: PrismaTx, scope: OwnershipScope): Promise<number> {
    const ownerId = this.assertOwnerId(scope);
    return tx.project.count({
      where: { ownerId, deletedAt: null },
    });
  }

  async createForOwner(
    tx: PrismaTx,
    scope: OwnershipScope,
    input: { name: string; description?: string | null },
  ): Promise<Project> {
    const ownerId = this.assertOwnerId(scope);
    return tx.project.create({
      data: {
        ownerId,
        name: input.name,
        description: input.description ?? null,
      },
    });
  }

  async listForOwner(
    tx: PrismaTx,
    scope: OwnershipScope,
    opts: { limit: number; offset: number; sortBy: ProjectSortField; sortOrder: 'asc' | 'desc' },
  ): Promise<PaginatedResult<Project>> {
    const ownerId = this.assertOwnerId(scope);
    const where = { ownerId, deletedAt: null };

    const [total, items] = await Promise.all([
      tx.project.count({ where }),
      tx.project.findMany({
        where,
        take: opts.limit,
        skip: opts.offset,
        orderBy: { [opts.sortBy]: opts.sortOrder },
      }),
    ]);

    return {
      items,
      pagination: { limit: opts.limit, offset: opts.offset, total },
    };
  }

  async findForOwnerOrThrow(
    tx: PrismaTx,
    scope: OwnershipScope,
    projectId: string,
  ): Promise<Project> {
    const ownerId = this.assertOwnerId(scope);
    const project = await tx.project.findFirst({
      where: { id: projectId, ownerId, deletedAt: null },
    });
    return this.requireOwned(project, 'Project');
  }

  async updateForOwnerOrThrow(
    tx: PrismaTx,
    scope: OwnershipScope,
    projectId: string,
    input: { name?: string; description?: string | null },
  ): Promise<Project> {
    this.assertOwnerId(scope);
    await this.findForOwnerOrThrow(tx, scope, projectId);

    return tx.project.update({
      where: { id: projectId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
    });
  }

  async softDeleteForOwnerOrThrow(
    tx: PrismaTx,
    scope: OwnershipScope,
    projectId: string,
  ): Promise<{ deletedSpecsCount: number }> {
    const ownerId = this.assertOwnerId(scope);
    await this.findForOwnerOrThrow(tx, { ownerId }, projectId);
    const now = new Date();

    const deletedSpecs = await tx.apiSpec.updateMany({
      where: { projectId, deletedAt: null },
      data: { deletedAt: now },
    });

    // Use updateMany (no RETURNING *) so PostgreSQL SELECT RLS (deleted_at IS NULL) does not block soft-delete
    await tx.project.updateMany({
      where: { id: projectId, ownerId, deletedAt: null },
      data: { deletedAt: now },
    });

    return { deletedSpecsCount: deletedSpecs.count };
  }
}
