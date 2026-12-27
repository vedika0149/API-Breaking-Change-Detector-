import { Prisma, type Project } from '@prisma/client';
import { getEnv, type Env } from '../../config/env';
import { withUserContext } from '../../db/prisma';
import { ConflictError } from '../../lib/errors';
import type { PaginatedResult } from '../../lib/pagination';
import { writeAuditEvent } from '../../repositories/audit.repository';
import { ProjectsRepository, type ProjectSortField } from '../../repositories/projects.repository';

export class ProjectsService {
  private readonly repo: ProjectsRepository;
  private readonly env: Env;

  constructor(repo: ProjectsRepository = new ProjectsRepository(), env: Env = getEnv()) {
    this.repo = repo;
    this.env = env;
  }

  async createProject(
    ownerId: string,
    input: { name: string; description?: string | null },
  ): Promise<Project> {
    try {
      return await withUserContext(ownerId, async (tx) => {
        const count = await this.repo.countActiveForOwner(tx, { ownerId });
        if (count >= this.env.MAX_PROJECTS_PER_USER) {
          throw new ConflictError(
            `Project quota exceeded (max ${this.env.MAX_PROJECTS_PER_USER} active projects)`,
            'PROJECT_QUOTA_EXCEEDED',
          );
        }

        const project = await this.repo.createForOwner(tx, { ownerId }, input);

        await writeAuditEvent(tx, {
          actorUserId: ownerId,
          eventType: 'project.created',
          entityType: 'projects',
          entityId: project.id,
          metadata: { projectId: project.id, name: project.name },
        });

        return project;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictError(
          'An active project with this name already exists',
          'PROJECT_NAME_CONFLICT',
        );
      }
      throw err;
    }
  }

  async listProjects(
    ownerId: string,
    query: { limit: number; offset: number; sortBy: ProjectSortField; sortOrder: 'asc' | 'desc' },
  ): Promise<PaginatedResult<Project>> {
    return withUserContext(ownerId, (tx) => this.repo.listForOwner(tx, { ownerId }, query));
  }

  async getProject(ownerId: string, projectId: string): Promise<Project> {
    return withUserContext(ownerId, (tx) =>
      this.repo.findForOwnerOrThrow(tx, { ownerId }, projectId),
    );
  }

  async updateProject(
    ownerId: string,
    projectId: string,
    input: { name?: string; description?: string | null },
  ): Promise<Project> {
    try {
      return await withUserContext(ownerId, async (tx) => {
        const updated = await this.repo.updateForOwnerOrThrow(tx, { ownerId }, projectId, input);

        await writeAuditEvent(tx, {
          actorUserId: ownerId,
          eventType: 'project.updated',
          entityType: 'projects',
          entityId: projectId,
          metadata: { projectId, updatedFields: Object.keys(input) },
        });

        return updated;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictError(
          'An active project with this name already exists',
          'PROJECT_NAME_CONFLICT',
        );
      }
      throw err;
    }
  }

  async deleteProject(ownerId: string, projectId: string): Promise<void> {
    await withUserContext(ownerId, async (tx) => {
      const { deletedSpecsCount } = await this.repo.softDeleteForOwnerOrThrow(
        tx,
        { ownerId },
        projectId,
      );

      await writeAuditEvent(tx, {
        actorUserId: ownerId,
        eventType: 'project.deleted',
        entityType: 'projects',
        entityId: projectId,
        metadata: { projectId, deletedSpecsCount },
      });
    });
  }
}
