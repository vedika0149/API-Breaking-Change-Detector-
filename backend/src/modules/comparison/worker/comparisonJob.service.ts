import type { Prisma } from '@prisma/client';
import type { Env } from '../../../config/env';
import { withComparisonWorkerContext } from '../../../db/prisma';
import { logger } from '../../../lib/logger';
import { writeAuditEvent } from '../../../repositories/audit.repository';
import { ComparisonEngineError, type ComparisonEngineResult } from '../engine/engine.types';
import {
  runComparisonInWorker,
  type RunComparisonWorkerOptions,
} from './comparison.workerRunner';

interface ClaimedJob {
  id: string;
  project_id: string;
  old_spec_id: string;
  new_spec_id: string;
  created_by: string | null;
  started_at: Date | null;
}

const CHANGE_BATCH_SIZE = 500;

export class ComparisonJobWorker {
  private readonly env: Env;
  private readonly workerOptions: RunComparisonWorkerOptions;
  private timer: NodeJS.Timeout | null = null;
  private activeCount = 0;
  private stopping = false;

  constructor(env: Env, workerOptions: RunComparisonWorkerOptions = {}) {
    this.env = env;
    this.workerOptions = workerOptions;
  }

  start(): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.env.COMPARISON_WORKER_POLL_MS);
    this.timer.unref();
    logger.info(
      {
        pollMs: this.env.COMPARISON_WORKER_POLL_MS,
        concurrency: this.env.COMPARISON_WORKER_CONCURRENCY,
      },
      'ComparisonJobWorker started',
    );
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const deadline = Date.now() + 5_000;
    while (this.activeCount > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    logger.info('ComparisonJobWorker stopped');
  }

  async recoverStaleJobs(): Promise<{ retried: number; failed: number }> {
    const staleBefore = new Date(Date.now() - this.env.COMPARISON_STALE_MS);

    return withComparisonWorkerContext(async (tx) => {
      // Retry once if attempts === 1
      const retried = await tx.comparison.updateMany({
        where: {
          status: 'running',
          lockedAt: { lt: staleBefore },
          attempts: { lte: 1 },
        },
        data: {
          status: 'pending',
          lockedAt: null,
        },
      });

      // Mark failed if already retried (attempts > 1)
      const failedRows = await tx.comparison.findMany({
        where: {
          status: 'running',
          lockedAt: { lt: staleBefore },
          attempts: { gt: 1 },
        },
        select: { id: true, createdBy: true, projectId: true },
      });

      if (failedRows.length > 0) {
        await tx.comparison.updateMany({
          where: { id: { in: failedRows.map((r) => r.id) } },
          data: {
            status: 'failed',
            lockedAt: null,
            finishedAt: new Date(),
            errorCode: 'COMPARISON_STALE_TIMEOUT',
          },
        });

        for (const row of failedRows) {
          await writeAuditEvent(tx, {
            actorUserId: row.createdBy,
            eventType: 'comparison.failed',
            entityType: 'comparisons',
            entityId: row.id,
            metadata: {
              comparisonId: row.id,
              projectId: row.projectId,
              errorCode: 'COMPARISON_STALE_TIMEOUT',
            },
          });
        }
      }

      return { retried: retried.count, failed: failedRows.length };
    });
  }

  async claimNextJob(): Promise<ClaimedJob | null> {
    return withComparisonWorkerContext(async (tx) => {
      const rows = await tx.$queryRaw<ClaimedJob[]>`
        UPDATE public.comparisons
        SET
          status = 'running',
          attempts = attempts + 1,
          locked_at = now(),
          started_at = COALESCE(started_at, now()),
          updated_at = now()
        WHERE id = (
          SELECT id
          FROM public.comparisons
          WHERE status = 'pending'
          ORDER BY created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        RETURNING id, project_id, old_spec_id, new_spec_id, created_by, started_at
      `;
      return rows[0] ?? null;
    });
  }

  async processOneJob(): Promise<boolean> {
    const job = await this.claimNextJob();
    if (!job) return false;

    try {
      const specs = await withComparisonWorkerContext(async (tx) => {
        const [oldSpec, newSpec] = await Promise.all([
          tx.apiSpec.findFirst({
            where: { id: job.old_spec_id, projectId: job.project_id, deletedAt: null },
            select: { specVersion: true, content: true },
          }),
          tx.apiSpec.findFirst({
            where: { id: job.new_spec_id, projectId: job.project_id, deletedAt: null },
            select: { specVersion: true, content: true },
          }),
        ]);
        return { oldSpec, newSpec };
      });

      if (!specs.oldSpec || !specs.newSpec) {
        await this.markFailed(job, 'COMPARISON_SPEC_UNAVAILABLE');
        return true;
      }

      const result: ComparisonEngineResult = await runComparisonInWorker(
        {
          specVersion: specs.oldSpec.specVersion,
          content: specs.oldSpec.content as Record<string, unknown>,
        },
        {
          specVersion: specs.newSpec.specVersion,
          content: specs.newSpec.content as Record<string, unknown>,
        },
        {
          timeoutMs: this.workerOptions.timeoutMs ?? this.env.COMPARISON_TIMEOUT_MS,
          maxChanges: this.workerOptions.maxChanges ?? this.env.COMPARISON_MAX_CHANGES,
          maxVisitedNodes:
            this.workerOptions.maxVisitedNodes ?? this.env.COMPARISON_MAX_VISITED_NODES,
          maxOldGenerationSizeMb: this.workerOptions.maxOldGenerationSizeMb,
        },
      );

      await this.persistSuccess(job, result);
      return true;
    } catch (err) {
      const errorCode =
        err instanceof ComparisonEngineError ? err.code : 'COMPARISON_INTERNAL_ERROR';
      await this.markFailed(job, errorCode);
      return true;
    }
  }

  private async persistSuccess(job: ClaimedJob, result: ComparisonEngineResult): Promise<void> {
    await withComparisonWorkerContext(async (tx) => {
      // Delete any partial changes from a prior stale attempt before inserting
      await tx.change.deleteMany({ where: { comparisonId: job.id } });

      for (let i = 0; i < result.changes.length; i += CHANGE_BATCH_SIZE) {
        const batch = result.changes.slice(i, i + CHANGE_BATCH_SIZE);
        await tx.change.createMany({
          data: batch.map((c) => ({
            comparisonId: job.id,
            changeType: c.changeType,
            severity: c.severity,
            isBreaking: c.isBreaking,
            method: c.method,
            path: c.path,
            location: c.location,
            oldValue: (c.oldValue ?? undefined) as Prisma.InputJsonValue | undefined,
            newValue: (c.newValue ?? undefined) as Prisma.InputJsonValue | undefined,
            description: c.description,
          })),
        });
      }

      await tx.comparison.update({
        where: { id: job.id },
        data: {
          status: 'completed',
          lockedAt: null,
          finishedAt: new Date(),
          truncated: result.truncated,
          breakingCount: result.breakingCount,
          nonBreakingCount: result.nonBreakingCount,
          criticalCount: result.criticalCount,
          majorCount: result.majorCount,
          minorCount: result.minorCount,
          infoCount: result.infoCount,
          errorCode: null,
        },
      });

      await writeAuditEvent(tx, {
        actorUserId: job.created_by,
        eventType: 'comparison.completed',
        entityType: 'comparisons',
        entityId: job.id,
        metadata: {
          comparisonId: job.id,
          projectId: job.project_id,
          breakingCount: result.breakingCount,
          nonBreakingCount: result.nonBreakingCount,
          truncated: result.truncated,
        },
      });
    });
  }

  private async markFailed(job: ClaimedJob, errorCode: string): Promise<void> {
    await withComparisonWorkerContext(async (tx) => {
      await tx.comparison.update({
        where: { id: job.id },
        data: {
          status: 'failed',
          lockedAt: null,
          finishedAt: new Date(),
          errorCode: errorCode.slice(0, 64),
        },
      });

      await writeAuditEvent(tx, {
        actorUserId: job.created_by,
        eventType: 'comparison.failed',
        entityType: 'comparisons',
        entityId: job.id,
        metadata: {
          comparisonId: job.id,
          projectId: job.project_id,
          errorCode: errorCode.slice(0, 64),
        },
      });
    });
  }

  private async tick(): Promise<void> {
    if (this.stopping) return;
    if (this.activeCount >= this.env.COMPARISON_WORKER_CONCURRENCY) return;

    this.activeCount += 1;
    try {
      await this.recoverStaleJobs();
      while (!this.stopping) {
        const processed = await this.processOneJob();
        if (!processed) break;
      }
    } catch (err) {
      logger.error({ err }, 'ComparisonJobWorker tick error');
    } finally {
      this.activeCount -= 1;
    }
  }
}
