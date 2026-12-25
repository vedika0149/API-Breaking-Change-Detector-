import type { NextFunction, Request, Response } from 'express';
import { withUserRlsContext } from '../db/prisma';
import { UnauthorizedError } from '../lib/errors';
import { verifyAccessToken } from '../modules/auth/token.service';
import { findSessionById } from '../repositories/sessions.repository';
import { findUserByIdWithRoles } from '../repositories/users.repository';

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.header('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Missing or invalid Authorization header', 'UNAUTHORIZED');
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new UnauthorizedError('Missing bearer token', 'UNAUTHORIZED');
    }

    const claims = verifyAccessToken(token);

    const verified = await withUserRlsContext(claims.sub, async (tx) => {
      const session = await findSessionById(tx, claims.sid);
      if (
        !session ||
        session.userId !== claims.sub ||
        session.revokedAt !== null ||
        session.expiresAt <= new Date()
      ) {
        return null;
      }

      const user = await findUserByIdWithRoles(tx, claims.sub);
      if (!user || !user.isActive || user.deletedAt !== null) {
        return null;
      }

      return {
        userId: user.id,
        sessionId: session.id,
        roles: user.roles,
      };
    });

    if (!verified) {
      throw new UnauthorizedError('Session is invalid or revoked', 'SESSION_INVALID');
    }

    req.auth = verified;
    next();
  } catch (err) {
    next(err);
  }
}
