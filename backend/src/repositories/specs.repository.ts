import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '../db/prisma';
import type { PaginatedResult } from '../lib/pagination';
import { BaseOwnedRepository, type OwnershipScope } from './base.repository';
import { ProjectsRepository } from './projects.repository';

export type SpecSortField = 'createdAt' | 'versionLabel';

export interface SpecMetadata {
  id: string;
  projectId: string;
  versionLabel: string;
  format: string;
  specVersion: string;
  contentSha256: string;
  uploadedBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const SPEC_METADATA_SELECT = {
  id: true,
  projectId: true,
  versionLabel: true,
  format: true,
  specVersion: true,
  contentSha256: true,
  uploadedBy: true,
  createdAt: true,
  updatedAt: true,
} as const;

export class SpecsRepository extends BaseOwnedRepository {
  private readonly projectsRepo = new ProjectsRepository();

  async countActiveForProject(
    tx: PrismaTx,
    scope: OwnershipScope,
    projectId: string,
  ): Promise<number> {
    await this.projectsRepo.findForOwnerOrThrow(tx, scope, projectId);
    return tx.apiSpec.count({
      where: { projectId, deletedAt: null },
    });
  }

  async createForProject(
    tx: PrismaTx,
    scope: OwnershipScope,
    input: {
      projectId: string;
      versionLabel: string;
      format: string;
      specVersion: string;
      contentSha256: string;
      content: Prisma.InputJsonValue;
    },
  ): Promise<SpecMetadata> {
    const ownerId = this.assertOwnerId(scope);
    await this.projectsRepo.findForOwnerOrThrow(tx, { ownerId }, input.projectId);

    return tx.apiSpec.create({
      data: {
        projectId: input.projectId,
        versionLabel: input.versionLabel,
        format: input.format,
        specVersion: input.specVersion,
        contentSha256: input.contentSha256,
        content: input.content,
        uploadedBy: ownerId,
      },
      select: SPEC_METADATA_SELECT,
    });
  }

  async listForProject(
    tx: PrismaTx,
    scope: OwnershipScope,
    projectId: string,
    opts: { limit: number; offset: number; sortBy: SpecSortField; sortOrder: 'asc' | 'desc' },
  ): Promise<PaginatedResult<SpecMetadata>> {
    await this.projectsRepo.findForOwnerOrThrow(tx, scope, projectId);
    const where = { projectId, deletedAt: null };

    const [total, items] = await Promise.all([
      tx.apiSpec.count({ where }),
      tx.apiSpec.findMany({
        where,
        take: opts.limit,
        skip: opts.offset,
        orderBy: { [opts.sortBy]: opts.sortOrder },
        select: SPEC_METADATA_SELECT,
      }),
    ]);

    return {
      items,
      pagination: { limit: opts.limit, offset: opts.offset, total },
    };
  }

  async findMetadataForOwnerOrThrow(
    tx: PrismaTx,
    scope: OwnershipScope,
    projectId: string,
    specId: string,
  ): Promise<SpecMetadata> {
    await this.projectsRepo.findForOwnerOrThrow(tx, scope, projectId);
    const spec = await tx.apiSpec.findFirst({
      where: { id: specId, projectId, deletedAt: null },
      select: SPEC_METADATA_SELECT,
    });
    return this.requireOwned(spec, 'Specification');
  }

  async findContentForOwnerOrThrow(
    tx: PrismaTx,
    scope: OwnershipScope,
    projectId: string,
    specId: string,
  ): Promise<{ content: Prisma.JsonValue }> {
    await this.projectsRepo.findForOwnerOrThrow(tx, scope, projectId);
    const spec = await tx.apiSpec.findFirst({
      where: { id: specId, projectId, deletedAt: null },
      select: { content: true },
    });
    return this.requireOwned(spec, 'Specification');
  }

  async softDeleteForOwnerOrThrow(
    tx: PrismaTx,
    scope: OwnershipScope,
    projectId: string,
    specId: string,
  ): Promise<void> {
    await this.findMetadataForOwnerOrThrow(tx, scope, projectId, specId);
    // Use updateMany (no RETURNING *) so PostgreSQL SELECT RLS (deleted_at IS NULL) does not block soft-delete
    await tx.apiSpec.updateMany({
      where: { id: specId, projectId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }
}
