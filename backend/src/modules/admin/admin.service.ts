import type { Prisma } from '@prisma/client';
import { withUserContext } from '../../db/prisma';
import { BadRequestError, ConflictError, NotFoundError } from '../../lib/errors';
import type { PaginatedResult } from '../../lib/pagination';
import { writeAuditEvent } from '../../repositories/audit.repository';
import { revokeAllUserSessions } from '../../repositories/sessions.repository';

export interface AdminUserSummary {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  emailVerifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  roles: string[];
}

export interface AdminUserDetail extends AdminUserSummary {
  activeSessionCount: number;
}

export class AdminService {
  async listUsers(
    actorId: string,
    query: {
      limit: number;
      offset: number;
      sortBy: 'createdAt' | 'email' | 'name';
      sortOrder: 'asc' | 'desc';
      status?: 'active' | 'disabled';
      role?: string;
      search?: string;
    },
  ): Promise<PaginatedResult<AdminUserSummary>> {
    return withUserContext(actorId, async (tx) => {
      const where: Prisma.UserWhereInput = {
        deletedAt: null,
        ...(query.status === 'active'
          ? { isActive: true }
          : query.status === 'disabled'
            ? { isActive: false }
            : {}),
        ...(query.role
          ? { userRoles: { some: { role: { name: query.role } } } }
          : {}),
        ...(query.search
          ? {
              OR: [
                { email: { contains: query.search, mode: 'insensitive' } },
                { name: { contains: query.search, mode: 'insensitive' } },
              ],
            }
          : {}),
      };

      const [total, users] = await Promise.all([
        tx.user.count({ where }),
        tx.user.findMany({
          where,
          take: query.limit,
          skip: query.offset,
          orderBy: { [query.sortBy]: query.sortOrder },
          select: {
            id: true,
            name: true,
            email: true,
            isActive: true,
            emailVerifiedAt: true,
            createdAt: true,
            updatedAt: true,
            userRoles: {
              select: { role: { select: { name: true } } },
            },
          },
        }),
      ]);

      return {
        items: users.map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          isActive: u.isActive,
          emailVerifiedAt: u.emailVerifiedAt,
          createdAt: u.createdAt,
          updatedAt: u.updatedAt,
          roles: u.userRoles.map((ur) => ur.role.name).sort(),
        })),
        pagination: {
          limit: query.limit,
          offset: query.offset,
          total,
        },
      };
    });
  }

  async getUserDetail(actorId: string, targetUserId: string): Promise<AdminUserDetail> {
    return withUserContext(actorId, async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: targetUserId, deletedAt: null },
        select: {
          id: true,
          name: true,
          email: true,
          isActive: true,
          emailVerifiedAt: true,
          createdAt: true,
          updatedAt: true,
          userRoles: { select: { role: { select: { name: true } } } },
          _count: {
            select: {
              sessions: {
                where: { revokedAt: null, expiresAt: { gt: new Date() } },
              },
            },
          },
        },
      });

      if (!user) {
        throw new NotFoundError('User not found', 'NOT_FOUND');
      }

      return {
        id: user.id,
        name: user.name,
        email: user.email,
        isActive: user.isActive,
        emailVerifiedAt: user.emailVerifiedAt,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        roles: user.userRoles.map((ur) => ur.role.name).sort(),
        activeSessionCount: user._count.sessions,
      };
    });
  }

  async updateUserStatus(
    actorId: string,
    targetUserId: string,
    isActive: boolean,
  ): Promise<AdminUserSummary> {
    if (actorId === targetUserId && !isActive) {
      throw new BadRequestError('Admins cannot disable their own account', 'SELF_DISABLE_FORBIDDEN');
    }

    return withUserContext(actorId, async (tx) => {
      const target = await tx.user.findFirst({
        where: { id: targetUserId, deletedAt: null },
        select: {
          id: true,
          name: true,
          email: true,
          isActive: true,
          emailVerifiedAt: true,
          createdAt: true,
          updatedAt: true,
          userRoles: { select: { role: { select: { name: true } } } },
        },
      });

      if (!target) {
        throw new NotFoundError('User not found', 'NOT_FOUND');
      }

      const targetRoles = target.userRoles.map((ur) => ur.role.name).sort();

      if (!isActive && targetRoles.includes('admin')) {
        const otherActiveAdmins = await tx.user.count({
          where: {
            id: { not: targetUserId },
            isActive: true,
            deletedAt: null,
            userRoles: { some: { role: { name: 'admin' } } },
          },
        });
        if (otherActiveAdmins < 1) {
          throw new ConflictError(
            'Cannot disable the last active administrator',
            'LAST_ADMIN_PROTECTED',
          );
        }
      }

      const updated = await tx.user.update({
        where: { id: targetUserId },
        data: { isActive },
        select: {
          id: true,
          name: true,
          email: true,
          isActive: true,
          emailVerifiedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      let revokedSessions = 0;
      if (!isActive) {
        revokedSessions = await revokeAllUserSessions(tx, targetUserId);
      }

      await writeAuditEvent(tx, {
        actorUserId: actorId,
        eventType: 'admin.user_status_updated',
        entityType: 'users',
        entityId: targetUserId,
        metadata: {
          before: { isActive: target.isActive },
          after: { isActive: updated.isActive },
          revokedSessions,
        },
      });

      return {
        ...updated,
        roles: targetRoles,
      };
    });
  }

  async updateUserRoles(
    actorId: string,
    targetUserId: string,
    requestedRoles: string[],
  ): Promise<AdminUserSummary> {
    if (actorId === targetUserId && !requestedRoles.includes('admin')) {
      throw new BadRequestError('Admins cannot demote themselves', 'SELF_DEMOTE_FORBIDDEN');
    }

    return withUserContext(actorId, async (tx) => {
      const target = await tx.user.findFirst({
        where: { id: targetUserId, deletedAt: null },
        select: {
          id: true,
          name: true,
          email: true,
          isActive: true,
          emailVerifiedAt: true,
          createdAt: true,
          updatedAt: true,
          userRoles: { select: { role: { select: { id: true, name: true } } } },
        },
      });

      if (!target) {
        throw new NotFoundError('User not found', 'NOT_FOUND');
      }

      const existingRoles = await tx.role.findMany({
        where: { name: { in: requestedRoles } },
      });
      if (existingRoles.length !== requestedRoles.length) {
        throw new BadRequestError('One or more requested roles do not exist', 'INVALID_ROLE');
      }

      const beforeRoles = target.userRoles.map((ur) => ur.role.name).sort();
      const removingAdmin =
        beforeRoles.includes('admin') && !requestedRoles.includes('admin');

      if (removingAdmin) {
        const otherActiveAdmins = await tx.user.count({
          where: {
            id: { not: targetUserId },
            isActive: true,
            deletedAt: null,
            userRoles: { some: { role: { name: 'admin' } } },
          },
        });
        if (otherActiveAdmins < 1) {
          throw new ConflictError(
            'Cannot remove admin role from the last active administrator',
            'LAST_ADMIN_PROTECTED',
          );
        }
      }

      await tx.userRole.deleteMany({ where: { userId: targetUserId } });
      await tx.userRole.createMany({
        data: existingRoles.map((r) => ({
          userId: targetUserId,
          roleId: r.id,
          grantedBy: actorId,
        })),
      });

      const revokedSessions = await revokeAllUserSessions(tx, targetUserId);
      const afterRoles = existingRoles.map((r) => r.name).sort();

      await writeAuditEvent(tx, {
        actorUserId: actorId,
        eventType: 'admin.user_roles_updated',
        entityType: 'users',
        entityId: targetUserId,
        metadata: {
          before: { roles: beforeRoles },
          after: { roles: afterRoles },
          revokedSessions,
        },
      });

      return {
        id: target.id,
        name: target.name,
        email: target.email,
        isActive: target.isActive,
        emailVerifiedAt: target.emailVerifiedAt,
        createdAt: target.createdAt,
        updatedAt: target.updatedAt,
        roles: afterRoles,
      };
    });
  }

  async revokeUserSessions(actorId: string, targetUserId: string): Promise<number> {
    return withUserContext(actorId, async (tx) => {
      const target = await tx.user.findFirst({
        where: { id: targetUserId, deletedAt: null },
        select: { id: true },
      });
      if (!target) {
        throw new NotFoundError('User not found', 'NOT_FOUND');
      }

      const revokedCount = await revokeAllUserSessions(tx, targetUserId);

      await writeAuditEvent(tx, {
        actorUserId: actorId,
        eventType: 'admin.user_sessions_revoked',
        entityType: 'users',
        entityId: targetUserId,
        metadata: { revokedCount },
      });

      return revokedCount;
    });
  }

  async listAuditLogs(
    actorId: string,
    query: {
      limit: number;
      offset: number;
      sortBy: 'createdAt' | 'eventType';
      sortOrder: 'asc' | 'desc';
      eventType?: string;
      entityType?: string;
      actorUserId?: string;
      from?: Date;
      to?: Date;
    },
  ) {
    return withUserContext(actorId, async (tx) => {
      const where: Prisma.AuditLogWhereInput = {
        ...(query.eventType ? { eventType: query.eventType } : {}),
        ...(query.entityType ? { entityType: query.entityType } : {}),
        ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
        ...(query.from || query.to
          ? {
              createdAt: {
                ...(query.from ? { gte: query.from } : {}),
                ...(query.to ? { lte: query.to } : {}),
              },
            }
          : {}),
      };

      const [total, items] = await Promise.all([
        tx.auditLog.count({ where }),
        tx.auditLog.findMany({
          where,
          take: query.limit,
          skip: query.offset,
          orderBy: { [query.sortBy]: query.sortOrder },
          select: {
            id: true,
            actorUserId: true,
            eventType: true,
            entityType: true,
            entityId: true,
            projectId: true,
            metadata: true,
            createdAt: true,
          },
        }),
      ]);

      return {
        items,
        pagination: {
          limit: query.limit,
          offset: query.offset,
          total,
        },
      };
    });
  }
}
