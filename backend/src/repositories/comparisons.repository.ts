import type { Change, Comparison, Prisma } from '@prisma/client';
import type { PrismaTx } from '../db/prisma';
import type { PaginatedResult } from '../lib/pagination';
import { BaseOwnedRepository, type OwnershipScope } from './base.repository';
import { ProjectsRepository } from './projects.repository';

export type ComparisonSortField = 'createdAt' | 'status';
export type ChangeSortField = 'path' | 'severity' | 'changeType' | 'createdAt';

export class ComparisonsRepository extends BaseOwnedRepository {
  private readonly projectsRepo = new ProjectsRepository();

  async countActiveForUser(tx: PrismaTx, userId: string): Promise<number> {
    return tx.comparison.count({
      where: {
        createdBy: userId,
        status: { in: ['pending', 'running'] },
      },
    });
  }

  async countRecentForUser(tx: PrismaTx, userId: string, windowHours = 1): Promise<number> {
    const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);
    return tx.comparison.count({
      where: {
        createdBy: userId,
        createdAt: { gte: since },
      },
    });
  }

  async findActivePair(
    tx: PrismaTx,
    scope: OwnershipScope,
    projectId: string,
    oldSpecId: string,
    newSpecId: string,
  ): Promise<Comparison | null> {
    await this.projectsRepo.findForOwnerOrThrow(tx, scope, projectId);
    return tx.comparison.findFirst({
      where: {
        projectId,
        oldSpecId,
        newSpecId,
        status: { in: ['pending', 'running'] },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createForProject(
    tx: PrismaTx,
    scope: OwnershipScope,
    input: { projectId: string; oldSpecId: string; newSpecId: string },
  ): Promise<Comparison> {
    const ownerId = this.assertOwnerId(scope);
    await this.projectsRepo.findForOwnerOrThrow(tx, { ownerId }, input.projectId);

    return tx.comparison.create({
      data: {
        projectId: input.projectId,
        oldSpecId: input.oldSpecId,
        newSpecId: input.newSpecId,
        createdBy: ownerId,
        status: 'pending',
        triggeredBy: 'manual',
      },
    });
  }

  async listForProject(
    tx: PrismaTx,
    scope: OwnershipScope,
    projectId: string,
    opts: {
      limit: number;
      offset: number;
      sortBy: ComparisonSortField;
      sortOrder: 'asc' | 'desc';
      status?: string;
    },
  ): Promise<PaginatedResult<Comparison>> {
    await this.projectsRepo.findForOwnerOrThrow(tx, scope, projectId);
    const where: Prisma.ComparisonWhereInput = {
      projectId,
      ...(opts.status ? { status: opts.status } : {}),
    };

    const [total, items] = await Promise.all([
      tx.comparison.count({ where }),
      tx.comparison.findMany({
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
    comparisonId: string,
  ): Promise<Comparison> {
    await this.projectsRepo.findForOwnerOrThrow(tx, scope, projectId);
    const comp = await tx.comparison.findFirst({
      where: { id: comparisonId, projectId },
    });
    return this.requireOwned(comp, 'Comparison');
  }

  async listChangesForComparison(
    tx: PrismaTx,
    scope: OwnershipScope,
    projectId: string,
    comparisonId: string,
    opts: {
      limit: number;
      offset: number;
      sortBy: ChangeSortField;
      sortOrder: 'asc' | 'desc';
      severity?: string;
      isBreaking?: boolean;
      method?: string;
      path?: string;
      pathPrefix?: string;
    },
  ): Promise<PaginatedResult<Change>> {
    await this.findForOwnerOrThrow(tx, scope, projectId, comparisonId);

    const where: Prisma.ChangeWhereInput = {
      comparisonId,
      ...(opts.severity ? { severity: opts.severity } : {}),
      ...(opts.isBreaking !== undefined ? { isBreaking: opts.isBreaking } : {}),
      ...(opts.method ? { method: opts.method.toUpperCase() } : {}),
      ...(opts.path
        ? { path: opts.path }
        : opts.pathPrefix
          ? { path: { startsWith: opts.pathPrefix } }
          : {}),
    };

    const [total, items] = await Promise.all([
      tx.change.count({ where }),
      tx.change.findMany({
        where,
        take: opts.limit,
        skip: opts.offset,
        orderBy: [
          { [opts.sortBy]: opts.sortOrder },
          { path: 'asc' },
          { method: 'asc' },
          { location: 'asc' },
          { changeType: 'asc' },
        ],
      }),
    ]);

    return {
      items,
      pagination: { limit: opts.limit, offset: opts.offset, total },
    };
  }
}
