import type { NextFunction, Request, Response } from 'express';
import { withUserContext } from '../db/prisma';
import { ForbiddenError, UnauthorizedError } from '../lib/errors';
import { findUserByIdWithRoles } from '../repositories/users.repository';

/**
 * Authorization middleware that determines roles from PostgreSQL on every
 * request (never from JWT claims, which can be stale after role changes).
 */
export function requireRole(...allowedRoles: string[]) {
  if (allowedRoles.length === 0) {
    throw new Error('requireRole requires at least one role name');
  }

  return async function roleGuard(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      if (!req.auth?.userId) {
        throw new UnauthorizedError('Authentication required', 'UNAUTHORIZED');
      }

      const dbRoles = await withUserContext(req.auth.userId, async (tx) => {
        const user = await findUserByIdWithRoles(tx, req.auth!.userId);
        if (!user || !user.isActive || user.deletedAt !== null) {
          return null;
        }
        return user.roles;
      });

      if (!dbRoles) {
        throw new UnauthorizedError('Account unavailable', 'UNAUTHORIZED');
      }

      req.auth.roles = dbRoles;

      const hasAllowedRole = allowedRoles.some((role) => dbRoles.includes(role));
      if (!hasAllowedRole) {
        throw new ForbiddenError('Insufficient permissions', 'FORBIDDEN');
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
