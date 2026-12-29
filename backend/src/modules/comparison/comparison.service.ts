import type { Change, Comparison } from '@prisma/client';
import { getEnv, type Env } from '../../config/env';
import { withUserContext } from '../../db/prisma';
import { BadRequestError, ConflictError } from '../../lib/errors';
import type { PaginatedResult } from '../../lib/pagination';
import { writeAuditEvent } from '../../repositories/audit.repository';
import {
  ComparisonsRepository,
  type ChangeSortField,
  type ComparisonSortField,
} from '../../repositories/comparisons.repository';
import { SpecsRepository } from '../../repositories/specs.repository';

export interface ComparisonSummary {
  id: string;
  projectId: string;
  oldSpecId: string;
  newSpecId: string;
  status: string;
  breakingCount: number;
  nonBreakingCount: number;
  perSeverityCounts: {
    critical: number;
    major: number;
    minor: number;
    info: number;
  };
  truncated: boolean;
  errorCode: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function toSummary(c: Comparison): ComparisonSummary {
  return {
    id: c.id,
    projectId: c.projectId,
    oldSpecId: c.oldSpecId,
    newSpecId: c.newSpecId,
    status: c.status,
    breakingCount: c.breakingCount,
    nonBreakingCount: c.nonBreakingCount,
    perSeverityCounts: {
      critical: c.criticalCount,
      major: c.majorCount,
      minor: c.minorCount,
      info: c.infoCount,
    },
    truncated: c.truncated,
    errorCode: c.errorCode,
    startedAt: c.startedAt,
    finishedAt: c.finishedAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

export class ComparisonService {
  private readonly repo: ComparisonsRepository;
  private readonly specsRepo: SpecsRepository;
  private readonly env: Env;

  constructor(
    repo: ComparisonsRepository = new ComparisonsRepository(),
    specsRepo: SpecsRepository = new SpecsRepository(),
    env: Env = getEnv(),
  ) {
    this.repo = repo;
    this.specsRepo = specsRepo;
    this.env = env;
  }

  async createComparison(
    ownerId: string,
    projectId: string,
    input: { oldSpecId: string; newSpecId: string },
  ): Promise<{ id: string; status: string; deduplicated: boolean }> {
    if (input.oldSpecId === input.newSpecId) {
      throw new BadRequestError(
        'oldSpecId and newSpecId must be different specifications',
        'SAME_SPEC_COMPARISON',
      );
    }

    return withUserContext(ownerId, async (tx) => {
      // Verify both specs exist, are non-deleted, and belong to this owned project
      await this.specsRepo.findMetadataForOwnerOrThrow(tx, { ownerId }, projectId, input.oldSpecId);
      await this.specsRepo.findMetadataForOwnerOrThrow(tx, { ownerId }, projectId, input.newSpecId);

      // Deduplicate active (pending/running) comparison for the same spec pair
      const existingActive = await this.repo.findActivePair(
        tx,
        { ownerId },
        projectId,
        input.oldSpecId,
        input.newSpecId,
      );
      if (existingActive) {
        return { id: existingActive.id, status: existingActive.status, deduplicated: true };
      }

      // Enforce per-user active cap and hourly cap
      const activeCount = await this.repo.countActiveForUser(tx, ownerId);
      if (activeCount >= this.env.MAX_ACTIVE_COMPARISONS_PER_USER) {
        throw new ConflictError(
          `Active comparison limit exceeded (max ${this.env.MAX_ACTIVE_COMPARISONS_PER_USER} active comparisons)`,
          'COMPARISON_ACTIVE_LIMIT_EXCEEDED',
        );
      }

      const hourlyCount = await this.repo.countRecentForUser(tx, ownerId, 1);
      if (hourlyCount >= this.env.MAX_COMPARISONS_PER_HOUR) {
        throw new ConflictError(
          `Hourly comparison quota exceeded (max ${this.env.MAX_COMPARISONS_PER_HOUR} per hour)`,
          'COMPARISON_HOURLY_QUOTA_EXCEEDED',
        );
      }

      const created = await this.repo.createForProject(tx, { ownerId }, {
        projectId,
        oldSpecId: input.oldSpecId,
        newSpecId: input.newSpecId,
      });

      await writeAuditEvent(tx, {
        actorUserId: ownerId,
        eventType: 'comparison.created',
        entityType: 'comparisons',
        entityId: created.id,
        metadata: {
          comparisonId: created.id,
          projectId,
          oldSpecId: input.oldSpecId,
          newSpecId: input.newSpecId,
        },
      });

      return { id: created.id, status: created.status, deduplicated: false };
    });
  }

  async listComparisons(
    ownerId: string,
    projectId: string,
    query: {
      limit: number;
      offset: number;
      sortBy: ComparisonSortField;
      sortOrder: 'asc' | 'desc';
      status?: string;
    },
  ): Promise<PaginatedResult<ComparisonSummary>> {
    const res = await withUserContext(ownerId, (tx) =>
      this.repo.listForProject(tx, { ownerId }, projectId, query),
    );
    return {
      items: res.items.map(toSummary),
      pagination: res.pagination,
    };
  }

  async getComparison(
    ownerId: string,
    projectId: string,
    comparisonId: string,
  ): Promise<ComparisonSummary> {
    const comp = await withUserContext(ownerId, (tx) =>
      this.repo.findForOwnerOrThrow(tx, { ownerId }, projectId, comparisonId),
    );
    return toSummary(comp);
  }

  async listChanges(
    ownerId: string,
    projectId: string,
    comparisonId: string,
    query: {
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
    return withUserContext(ownerId, (tx) =>
      this.repo.listChangesForComparison(tx, { ownerId }, projectId, comparisonId, query),
    );
  }
}
