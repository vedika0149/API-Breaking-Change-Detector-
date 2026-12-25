import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { getEnv } from '../../config/env';
import { UnauthorizedError } from '../../lib/errors';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
export const REFRESH_TOKEN_TTL_DAYS = 7;
export const EMAIL_VERIFICATION_TTL_HOURS = 24;
export const PASSWORD_RESET_TTL_MINUTES = 30;

export interface AccessTokenClaims {
  sub: string;
  sid: string;
  jti: string;
  roles: string[];
}

export function generateOpaqueToken(): { rawToken: string; tokenHash: Buffer } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashOpaqueToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashOpaqueToken(rawToken: string): Buffer {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest();
}

export function signAccessToken(claims: Omit<AccessTokenClaims, 'jti'>): string {
  const env = getEnv();
  const payload: AccessTokenClaims = {
    sub: claims.sub,
    sid: claims.sid,
    jti: crypto.randomUUID(),
    roles: claims.roles,
  };

  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  });
}

export function verifyAccessToken(token: string): AccessTokenClaims {
  const env = getEnv();
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    });

    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      typeof decoded.sub !== 'string' ||
      typeof decoded.sid !== 'string' ||
      typeof decoded.jti !== 'string' ||
      !Array.isArray(decoded.roles) ||
      !decoded.roles.every((r): r is string => typeof r === 'string')
    ) {
      throw new UnauthorizedError('Invalid access token claims', 'INVALID_TOKEN');
    }

    return {
      sub: decoded.sub,
      sid: decoded.sid,
      jti: decoded.jti,
      roles: decoded.roles,
    };
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    throw new UnauthorizedError('Invalid or expired access token', 'INVALID_TOKEN');
  }
}
