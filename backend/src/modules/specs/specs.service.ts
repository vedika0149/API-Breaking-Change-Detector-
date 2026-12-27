import { Prisma } from '@prisma/client';
import { getEnv, type Env } from '../../config/env';
import { withUserContext } from '../../db/prisma';
import { AppError, ConflictError } from '../../lib/errors';
import type { PaginatedResult } from '../../lib/pagination';
import { writeAuditEvent } from '../../repositories/audit.repository';
import {
  SpecsRepository,
  type SpecMetadata,
  type SpecSortField,
} from '../../repositories/specs.repository';
import { parseSpecInWorker, type WorkerParseOptions } from './parser/specParser.service';
import { SpecParseError } from './parser/specParser.types';

export class SpecsService {
  private readonly repo: SpecsRepository;
  private readonly env: Env;
  private readonly parserOptions: WorkerParseOptions;

  constructor(
    repo: SpecsRepository = new SpecsRepository(),
    env: Env = getEnv(),
    parserOptions: WorkerParseOptions = {},
  ) {
    this.repo = repo;
    this.env = env;
    this.parserOptions = parserOptions;
  }

  async uploadSpec(
    ownerId: string,
    projectId: string,
    versionLabel: string,
    fileBuffer: Buffer,
  ): Promise<SpecMetadata> {
    // Parse & validate in isolated worker thread BEFORE opening DB transaction
    let parsed;
    try {
      parsed = await parseSpecInWorker(fileBuffer, this.parserOptions);
    } catch (err) {
      if (err instanceof SpecParseError) {
        throw new AppError(err.message, err.statusCode, err.code);
      }
      throw err;
    }

    try {
      return await withUserContext(ownerId, async (tx) => {
        const count = await this.repo.countActiveForProject(tx, { ownerId }, projectId);
        if (count >= this.env.MAX_SPECS_PER_PROJECT) {
          throw new ConflictError(
            `Specification quota exceeded (max ${this.env.MAX_SPECS_PER_PROJECT} active specs per project)`,
            'SPEC_QUOTA_EXCEEDED',
          );
        }

        const spec = await this.repo.createForProject(tx, { ownerId }, {
          projectId,
          versionLabel,
          format: parsed.format,
          specVersion: parsed.specVersion,
          contentSha256: parsed.contentSha256,
          content: parsed.normalizedContent as Prisma.InputJsonValue,
        });

        await writeAuditEvent(tx, {
          actorUserId: ownerId,
          eventType: 'spec.uploaded',
          entityType: 'api_specs',
          entityId: spec.id,
          metadata: {
            specId: spec.id,
            projectId,
            versionLabel: spec.versionLabel,
            sha256: spec.contentSha256,
            sizeBytes: parsed.normalizedByteSize,
          },
        });

        return spec;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictError(
          `Version label "${versionLabel}" already exists in this project`,
          'SPEC_VERSION_CONFLICT',
        );
      }
      throw err;
    }
  }

  async listSpecs(
    ownerId: string,
    projectId: string,
    query: { limit: number; offset: number; sortBy: SpecSortField; sortOrder: 'asc' | 'desc' },
  ): Promise<PaginatedResult<SpecMetadata>> {
    return withUserContext(ownerId, (tx) =>
      this.repo.listForProject(tx, { ownerId }, projectId, query),
    );
  }

  async getSpecMetadata(
    ownerId: string,
    projectId: string,
    specId: string,
  ): Promise<SpecMetadata> {
    return withUserContext(ownerId, (tx) =>
      this.repo.findMetadataForOwnerOrThrow(tx, { ownerId }, projectId, specId),
    );
  }

  async getSpecContent(
    ownerId: string,
    projectId: string,
    specId: string,
  ): Promise<Prisma.JsonValue> {
    const res = await withUserContext(ownerId, (tx) =>
      this.repo.findContentForOwnerOrThrow(tx, { ownerId }, projectId, specId),
    );
    return res.content;
  }

  async deleteSpec(ownerId: string, projectId: string, specId: string): Promise<void> {
    await withUserContext(ownerId, async (tx) => {
      await this.repo.softDeleteForOwnerOrThrow(tx, { ownerId }, projectId, specId);

      await writeAuditEvent(tx, {
        actorUserId: ownerId,
        eventType: 'spec.deleted',
        entityType: 'api_specs',
        entityId: specId,
        metadata: { specId, projectId },
      });
    });
  }
}
