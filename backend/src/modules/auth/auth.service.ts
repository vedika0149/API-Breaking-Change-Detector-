import { getEnv, type Env } from '../../config/env';
import { withPublicAuthRlsContext, withUserRlsContext } from '../../db/prisma';
import { AppError, BadRequestError, UnauthorizedError } from '../../lib/errors';
import { writeAuditEvent } from '../../repositories/audit.repository';
import {
  getRecentFailureStats,
  recordLoginAttempt,
} from '../../repositories/loginAttempts.repository';
import {
  createSessionWithCap,
  findSessionByTokenHash,
  revokeAllUserSessions,
  revokeSessionById,
  revokeSessionFamily,
  rotateSession,
} from '../../repositories/sessions.repository';
import {
  consumeEmailVerificationToken,
  consumePasswordResetToken,
  createEmailVerificationToken,
  createPasswordResetToken,
} from '../../repositories/tokens.repository';
import {
  createUserWithDefaultRole,
  findActiveUserByEmail,
  findUserByIdWithRoles,
  markUserEmailVerified,
  updateUserPasswordHash,
} from '../../repositories/users.repository';
import type { Mailer } from './mailer/mailer.interface';
import {
  hashPassword,
  validatePasswordStrength,
  verifyDummyPassword,
  verifyPassword,
} from './password.service';
import {
  EMAIL_VERIFICATION_TTL_HOURS,
  generateOpaqueToken,
  hashOpaqueToken,
  PASSWORD_RESET_TTL_MINUTES,
  REFRESH_TOKEN_TTL_DAYS,
  signAccessToken,
} from './token.service';

export class ThrottleError extends AppError {
  public readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('Too many failed login attempts. Please try again later.', 429, 'LOGIN_THROTTLED');
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface RequestMeta {
  ipAddress: string;
  userAgent: string | null;
}

export class AuthService {
  private readonly mailer: Mailer;
  private readonly env: Env;

  constructor(mailer: Mailer, env: Env = getEnv()) {
    this.mailer = mailer;
    this.env = env;
  }

  async register(
    input: { email: string; password: string; name: string },
    meta: RequestMeta,
  ): Promise<{ id: string; email: string; name: string }> {
    validatePasswordStrength(input.password, input.email);
    const passwordHash = await hashPassword(input.password, this.env.BCRYPT_COST);
    const { rawToken, tokenHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + EMAIL_VERIFICATION_TTL_HOURS * 60 * 60 * 1000);

    const created = await withPublicAuthRlsContext(async (tx) => {
      const existing = await findActiveUserByEmail(tx, input.email);
      if (existing) {
        throw new AppError('An account with this email already exists', 409, 'EMAIL_IN_USE');
      }

      const user = await createUserWithDefaultRole(tx, {
        name: input.name,
        email: input.email,
        passwordHash,
      });

      await createEmailVerificationToken(tx, {
        userId: user.id,
        email: user.email,
        tokenHash,
        expiresAt,
      });

      await writeAuditEvent(tx, {
        actorUserId: user.id,
        eventType: 'auth.register',
        entityType: 'users',
        entityId: user.id,
        metadata: { ip: meta.ipAddress },
      });

      return user;
    });

    const verifyUrl = `${this.env.FRONTEND_URL.replace(/\/+$/, '')}/verify-email?token=${encodeURIComponent(rawToken)}`;
    await this.mailer.send({
      to: created.email,
      subject: 'Verify your API BREAK email',
      text: `Welcome to API BREAK. Verify your email using this link (valid for 24 hours): ${verifyUrl}`,
    });

    return { id: created.id, email: created.email, name: created.name };
  }

  async verifyEmail(rawToken: string, meta: RequestMeta): Promise<void> {
    const tokenHash = hashOpaqueToken(rawToken);

    await withPublicAuthRlsContext(async (tx) => {
      const consumed = await consumeEmailVerificationToken(tx, tokenHash);
      if (!consumed) {
        throw new BadRequestError('Invalid or expired verification token', 'INVALID_TOKEN');
      }

      await markUserEmailVerified(tx, consumed.userId);
      await writeAuditEvent(tx, {
        actorUserId: consumed.userId,
        eventType: 'auth.verify_email',
        entityType: 'users',
        entityId: consumed.userId,
        metadata: { ip: meta.ipAddress },
      });
    });
  }

  async resendVerification(email: string, meta: RequestMeta): Promise<void> {
    const { rawToken, tokenHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + EMAIL_VERIFICATION_TTL_HOURS * 60 * 60 * 1000);

    const targetEmail = await withPublicAuthRlsContext(async (tx) => {
      const user = await findActiveUserByEmail(tx, email);
      if (!user || !user.isActive || user.emailVerifiedAt !== null) {
        return null;
      }

      await createEmailVerificationToken(tx, {
        userId: user.id,
        email: user.email,
        tokenHash,
        expiresAt,
      });

      await writeAuditEvent(tx, {
        actorUserId: user.id,
        eventType: 'auth.resend_verification',
        entityType: 'users',
        entityId: user.id,
        metadata: { ip: meta.ipAddress },
      });

      return user.email;
    });

    if (targetEmail) {
      const verifyUrl = `${this.env.FRONTEND_URL.replace(/\/+$/, '')}/verify-email?token=${encodeURIComponent(rawToken)}`;
      await this.mailer.send({
        to: targetEmail,
        subject: 'Verify your API BREAK email',
        text: `Verify your email using this link (valid for 24 hours): ${verifyUrl}`,
      });
    }
  }

  async login(
    input: { email: string; password: string },
    meta: RequestMeta,
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    user: { id: string; email: string; name: string; roles: string[] };
  }> {
    // Check progressive brute-force throttling before verifying password
    const throttleSeconds = await withPublicAuthRlsContext(async (tx) => {
      const stats = await getRecentFailureStats(tx, input.email, meta.ipAddress, 15);
      if (stats.count >= 5 && stats.latestAt) {
        const backoffSec = Math.min(900, 5 * 2 ** (stats.count - 5));
        const unlockAt = stats.latestAt.getTime() + backoffSec * 1000;
        const remaining = Math.ceil((unlockAt - Date.now()) / 1000);
        if (remaining > 0) {
          await recordLoginAttempt(tx, {
            email: input.email,
            ipAddress: meta.ipAddress,
            userAgent: meta.userAgent,
            succeeded: false,
            failureReason: 'rate_limited',
          });
          return remaining;
        }
      }
      return 0;
    });

    if (throttleSeconds > 0) {
      throw new ThrottleError(throttleSeconds);
    }

    const user = await withPublicAuthRlsContext((tx) => findActiveUserByEmail(tx, input.email));

    if (!user) {
      // Constant-time dummy bcrypt compare so timing does not reveal account existence
      await verifyDummyPassword(input.password);
      await withPublicAuthRlsContext(async (tx) => {
        await recordLoginAttempt(tx, {
          email: input.email,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          succeeded: false,
          failureReason: 'invalid_credentials',
        });
        await writeAuditEvent(tx, {
          eventType: 'auth.login_failure',
          entityType: 'users',
          metadata: { ip: meta.ipAddress, reason: 'invalid_credentials' },
        });
      });
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const passwordOk = await verifyPassword(input.password, user.passwordHash);
    if (!passwordOk || !user.isActive || user.emailVerifiedAt === null) {
      const reason = !passwordOk
        ? 'invalid_credentials'
        : !user.isActive
          ? 'account_disabled'
          : 'unverified_email';

      await withPublicAuthRlsContext(async (tx) => {
        await recordLoginAttempt(tx, {
          email: input.email,
          userId: user.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          succeeded: false,
          failureReason: reason,
        });
        await writeAuditEvent(tx, {
          actorUserId: user.id,
          eventType: 'auth.login_failure',
          entityType: 'users',
          entityId: user.id,
          metadata: { ip: meta.ipAddress, reason },
        });
      });

      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const { rawToken: refreshToken, tokenHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

    const session = await withPublicAuthRlsContext(async (tx) => {
      const createdSession = await createSessionWithCap(tx, {
        userId: user.id,
        tokenHash,
        expiresAt,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      await recordLoginAttempt(tx, {
        email: input.email,
        userId: user.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        succeeded: true,
      });

      await writeAuditEvent(tx, {
        actorUserId: user.id,
        eventType: 'auth.login_success',
        entityType: 'sessions',
        entityId: createdSession.id,
        metadata: { ip: meta.ipAddress },
      });

      return createdSession;
    });

    const accessToken = signAccessToken({
      sub: user.id,
      sid: session.id,
      roles: user.roles,
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        roles: user.roles,
      },
    };
  }

  async refresh(
    rawRefreshToken: string,
    meta: RequestMeta,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const tokenHash = hashOpaqueToken(rawRefreshToken);
    const { rawToken: nextRefreshToken, tokenHash: nextTokenHash } = generateOpaqueToken();
    const nextExpiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

    const result = await withPublicAuthRlsContext(async (tx) => {
      const existing = await findSessionByTokenHash(tx, tokenHash);
      if (!existing) {
        return { outcome: 'invalid' as const };
      }

      // Reuse detection: if a revoked token is presented again, revoke entire family
      // and commit the revocation + audit event before throwing 401.
      if (existing.revokedAt !== null) {
        const revokedCount = await revokeSessionFamily(tx, existing.familyId);
        await writeAuditEvent(tx, {
          actorUserId: existing.userId,
          eventType: 'auth.refresh_reuse_detected',
          entityType: 'sessions',
          entityId: existing.id,
          metadata: { familyId: existing.familyId, revokedCount, ip: meta.ipAddress },
        });
        return { outcome: 'reuse' as const };
      }

      if (existing.expiresAt <= new Date()) {
        await revokeSessionById(tx, existing.id);
        return { outcome: 'expired' as const };
      }

      const user = await findUserByIdWithRoles(tx, existing.userId);
      if (!user || !user.isActive || user.deletedAt !== null) {
        await revokeSessionById(tx, existing.id);
        return { outcome: 'unavailable' as const };
      }

      const rotated = await rotateSession(tx, existing, {
        newTokenHash: nextTokenHash,
        newExpiresAt: nextExpiresAt,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      return { outcome: 'ok' as const, sessionId: rotated.id, user };
    });

    if (result.outcome === 'invalid') {
      throw new UnauthorizedError('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }
    if (result.outcome === 'reuse') {
      throw new UnauthorizedError('Refresh token reuse detected', 'TOKEN_REUSE_DETECTED');
    }
    if (result.outcome === 'expired') {
      throw new UnauthorizedError('Refresh token expired', 'REFRESH_TOKEN_EXPIRED');
    }
    if (result.outcome === 'unavailable') {
      throw new UnauthorizedError('Account unavailable', 'UNAUTHORIZED');
    }

    const accessToken = signAccessToken({
      sub: result.user.id,
      sid: result.sessionId,
      roles: result.user.roles,
    });

    return { accessToken, refreshToken: nextRefreshToken };
  }

  async logout(rawRefreshToken: string | undefined, meta: RequestMeta): Promise<void> {
    if (!rawRefreshToken) return;
    const tokenHash = hashOpaqueToken(rawRefreshToken);

    await withPublicAuthRlsContext(async (tx) => {
      const existing = await findSessionByTokenHash(tx, tokenHash);
      if (!existing) return;

      await revokeSessionById(tx, existing.id);
      await writeAuditEvent(tx, {
        actorUserId: existing.userId,
        eventType: 'auth.logout',
        entityType: 'sessions',
        entityId: existing.id,
        metadata: { ip: meta.ipAddress },
      });
    });
  }

  async logoutAll(userId: string, meta: RequestMeta): Promise<number> {
    return withUserRlsContext(userId, async (tx) => {
      const count = await revokeAllUserSessions(tx, userId);
      await writeAuditEvent(tx, {
        actorUserId: userId,
        eventType: 'auth.sessions_revoked_all',
        entityType: 'users',
        entityId: userId,
        metadata: { revokedCount: count, ip: meta.ipAddress },
      });
      return count;
    });
  }

  async forgotPassword(email: string, meta: RequestMeta): Promise<void> {
    const { rawToken, tokenHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000);

    const targetEmail = await withPublicAuthRlsContext(async (tx) => {
      const user = await findActiveUserByEmail(tx, email);
      if (!user || !user.isActive) {
        return null;
      }

      await createPasswordResetToken(tx, {
        userId: user.id,
        tokenHash,
        expiresAt,
      });

      await writeAuditEvent(tx, {
        actorUserId: user.id,
        eventType: 'auth.forgot_password',
        entityType: 'users',
        entityId: user.id,
        metadata: { ip: meta.ipAddress },
      });

      return user.email;
    });

    if (targetEmail) {
      const resetUrl = `${this.env.FRONTEND_URL.replace(/\/+$/, '')}/reset-password?token=${encodeURIComponent(rawToken)}`;
      await this.mailer.send({
        to: targetEmail,
        subject: 'Reset your API BREAK password',
        text: `Reset your password using this link (valid for 30 minutes): ${resetUrl}`,
      });
    }
  }

  async resetPassword(
    input: { token: string; newPassword: string },
    meta: RequestMeta,
  ): Promise<void> {
    const tokenHash = hashOpaqueToken(input.token);

    await withPublicAuthRlsContext(async (tx) => {
      const consumed = await consumePasswordResetToken(tx, tokenHash);
      if (!consumed) {
        throw new BadRequestError('Invalid or expired password reset token', 'INVALID_TOKEN');
      }

      const user = await findUserByIdWithRoles(tx, consumed.userId);
      if (!user || !user.isActive) {
        throw new BadRequestError('Invalid or expired password reset token', 'INVALID_TOKEN');
      }

      validatePasswordStrength(input.newPassword, user.email);
      const newHash = await hashPassword(input.newPassword, this.env.BCRYPT_COST);

      await updateUserPasswordHash(tx, user.id, newHash);
      const revokedCount = await revokeAllUserSessions(tx, user.id);

      await writeAuditEvent(tx, {
        actorUserId: user.id,
        eventType: 'auth.password_reset',
        entityType: 'users',
        entityId: user.id,
        metadata: { revokedSessions: revokedCount, ip: meta.ipAddress },
      });
    });
  }

  async changePassword(
    userId: string,
    input: { currentPassword: string; newPassword: string },
    meta: RequestMeta,
  ): Promise<void> {
    await withUserRlsContext(userId, async (tx) => {
      const user = await findUserByIdWithRoles(tx, userId);
      if (!user || !user.isActive) {
        throw new UnauthorizedError('Account unavailable', 'UNAUTHORIZED');
      }

      const currentOk = await verifyPassword(input.currentPassword, user.passwordHash);
      if (!currentOk) {
        throw new UnauthorizedError('Current password is incorrect', 'INVALID_CREDENTIALS');
      }

      validatePasswordStrength(input.newPassword, user.email);
      const newHash = await hashPassword(input.newPassword, this.env.BCRYPT_COST);

      await updateUserPasswordHash(tx, user.id, newHash);
      const revokedCount = await revokeAllUserSessions(tx, user.id);

      await writeAuditEvent(tx, {
        actorUserId: user.id,
        eventType: 'auth.password_changed',
        entityType: 'users',
        entityId: user.id,
        metadata: { revokedSessions: revokedCount, ip: meta.ipAddress },
      });
    });
  }

  async getMe(
    userId: string,
  ): Promise<{ id: string; email: string; name: string; roles: string[]; emailVerifiedAt: Date | null }> {
    const user = await withUserRlsContext(userId, (tx) => findUserByIdWithRoles(tx, userId));
    if (!user || !user.isActive) {
      throw new UnauthorizedError('Account unavailable', 'UNAUTHORIZED');
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      roles: user.roles,
      emailVerifiedAt: user.emailVerifiedAt,
    };
  }
}
