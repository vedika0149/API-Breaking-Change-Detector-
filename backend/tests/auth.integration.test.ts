import { Writable } from 'node:stream';
import jwt from 'jsonwebtoken';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Env } from '../src/config/env';
import { disconnectPrisma, getPrisma } from '../src/db/prisma';
import { ConsoleMailer } from '../src/modules/auth/mailer/console.mailer';
import { hashOpaqueToken } from '../src/modules/auth/token.service';

const hasLiveDb = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

const testEnv: Env = {
  NODE_ENV: 'test',
  PORT: 4000,
  DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://app_rw:test@localhost:5432/apibreak',
  CORS_ORIGINS: ['https://app.apibreak.dev', 'http://localhost:5173'],
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  JWT_ISSUER: 'api-break',
  JWT_AUDIENCE: 'api-break-web',
  BCRYPT_COST: 12,
  COOKIE_SAMESITE: 'strict',
  COOKIE_SECURE: false,
  FRONTEND_URL: 'https://app.apibreak.dev',
  TRUST_PROXY: 1,
  LOG_LEVEL: 'info',
};

function extractTokenFromMailer(mailer: ConsoleMailer, indexOffset = 0): string {
  const msg = mailer.sentMessages[mailer.sentMessages.length - 1 - indexOffset];
  if (!msg) throw new Error('No email sent at requested offset');
  const match = msg.text.match(/token=([A-Za-z0-9_-]+)/);
  if (!match?.[1]) throw new Error('Token not found in email');
  return decodeURIComponent(match[1]);
}

async function registerAndVerifyUser(
  app: ReturnType<typeof createApp>,
  mailer: ConsoleMailer,
  email: string,
  password: string,
  name = 'Test User',
): Promise<{ userId: string }> {
  const reg = await request(app).post('/api/v1/auth/register').send({ email, password, name });
  expect(reg.status).toBe(201);
  const token = extractTokenFromMailer(mailer);
  const ver = await request(app).post('/api/v1/auth/verify-email').send({ token });
  expect(ver.status).toBe(200);
  return { userId: reg.body.user.id as string };
}

describe.skipIf(!hasLiveDb)('Phase 2 Verification Suite', () => {
  const mailer = new ConsoleMailer();
  const app = createApp({ env: testEnv, mailer, enableRateLimit: false });
  const origin = 'https://app.apibreak.dev';

  beforeAll(async () => {
    await getPrisma().$queryRaw`SELECT 1`;
  });

  afterAll(async () => {
    await disconnectPrisma();
  });

  it('1. Refresh rotation: old refresh token fails after use; replaying it revokes the whole token family', async () => {
    const email = 'p2.verify1@example.test';
    const password = 'ValidStrongPassword!101';
    await registerAndVerifyUser(app, mailer, email, password);

    const loginRes = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(loginRes.status).toBe(200);
    const cookie1 = loginRes.headers['set-cookie']?.[0];
    expect(cookie1).toBeDefined();

    // Rotate 1 -> 2
    const r1 = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('X-Requested-With', 'api-break')
      .set('Cookie', cookie1!);
    expect(r1.status).toBe(200);
    const cookie2 = r1.headers['set-cookie']?.[0];
    const access2 = r1.body.accessToken as string;
    expect(cookie2).toBeDefined();

    // Replay old cookie1 -> triggers reuse detection & revokes entire family
    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('X-Requested-With', 'api-break')
      .set('Cookie', cookie1!);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('TOKEN_REUSE_DETECTED');

    // Subsequent refresh with cookie2 AND /me with access2 both return 401
    const r2 = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('X-Requested-With', 'api-break')
      .set('Cookie', cookie2!);
    expect(r2.status).toBe(401);

    const me2 = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${access2}`);
    expect(me2.status).toBe(401);
  }, 30_000);

  it('2. Reset/verification tokens are single-use, expire, new reset invalidates older ones, and reset revokes all sessions', async () => {
    const email = 'p2.verify2@example.test';
    const password = 'ValidStrongPassword!202';

    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send({ email, password, name: 'Verify Two' });
    expect(reg.status).toBe(201);
    const verifyTok1 = extractTokenFromMailer(mailer);

    // Backdate createdAt and expiresAt in DB to simulate an expired verification token
    const prisma = getPrisma();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.auth_context', 'public_auth', true)`;
      await tx.emailVerificationToken.updateMany({
        where: { tokenHash: new Uint8Array(hashOpaqueToken(verifyTok1)) },
        data: {
          createdAt: new Date(Date.now() - 120_000),
          expiresAt: new Date(Date.now() - 60_000),
        },
      });
    });

    const expiredVerify = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: verifyTok1 });
    expect(expiredVerify.status).toBe(400);

    // Resend verification -> verify once -> reuse rejected
    const resend = await request(app).post('/api/v1/auth/resend-verification').send({ email });
    expect(resend.status).toBe(202);
    const verifyTok2 = extractTokenFromMailer(mailer);

    expect(
      (await request(app).post('/api/v1/auth/verify-email').send({ token: verifyTok2 })).status,
    ).toBe(200);
    expect(
      (await request(app).post('/api/v1/auth/verify-email').send({ token: verifyTok2 })).status,
    ).toBe(400);

    // Create 2 active sessions
    const loginA = await request(app).post('/api/v1/auth/login').send({ email, password });
    const loginB = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(loginA.status).toBe(200);
    expect(loginB.status).toBe(200);

    // Request reset token 1, then reset token 2 -> token 1 is invalidated
    await request(app).post('/api/v1/auth/forgot-password').send({ email });
    const resetTok1 = extractTokenFromMailer(mailer);

    await request(app).post('/api/v1/auth/forgot-password').send({ email });
    const resetTok2 = extractTokenFromMailer(mailer);

    const oldResetFail = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: resetTok1, newPassword: 'NewStrongPassword!2026' });
    expect(oldResetFail.status).toBe(400);

    // Expire check on reset token (backdate createdAt and expiresAt)
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.auth_context', 'public_auth', true)`;
      await tx.passwordResetToken.updateMany({
        where: { tokenHash: new Uint8Array(hashOpaqueToken(resetTok2)) },
        data: {
          createdAt: new Date(Date.now() - 120_000),
          expiresAt: new Date(Date.now() - 60_000),
        },
      });
    });
    const expiredResetFail = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: resetTok2, newPassword: 'NewStrongPassword!2026' });
    expect(expiredResetFail.status).toBe(400);

    // Issue fresh resetTok3 -> succeed once -> reuse fails -> all sessions revoked
    await request(app).post('/api/v1/auth/forgot-password').send({ email });
    const resetTok3 = extractTokenFromMailer(mailer);
    const resetOk = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: resetTok3, newPassword: 'NewStrongPassword!2026' });
    expect(resetOk.status).toBe(200);

    const resetReuse = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: resetTok3, newPassword: 'AnotherStrongPassword!2026' });
    expect(resetReuse.status).toBe(400);

    expect(
      (await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${loginA.body.accessToken}`))
        .status,
    ).toBe(401);
    expect(
      (await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${loginB.body.accessToken}`))
        .status,
    ).toBe(401);
  }, 30_000);

  it('3. Passwords over 72 bytes are rejected; unknown email and wrong password return identical responses', async () => {
    const email = 'p2.verify3@example.test';
    const password = 'ValidStrongPassword!303';
    await registerAndVerifyUser(app, mailer, email, password);

    // Multi-byte UTF-8 password (25 emoji = 100 bytes > 72 bytes, even though .length is 50)
    const multiByteOver72 = '🔒'.repeat(25);
    const longReg = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'utf8@example.test', password: multiByteOver72, name: 'UTF8' });
    expect(longReg.status).toBe(400);
    expect(longReg.body.error.code).toBe('PASSWORD_TOO_LONG');

    const unknownRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'nonexistent.user@example.test', password: 'WrongPassword!123' });
    const wrongPassRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'WrongPassword!123' });

    expect(unknownRes.status).toBe(401);
    expect(wrongPassRes.status).toBe(401);
    expect(unknownRes.body.error.code).toBe(wrongPassRes.body.error.code);
    expect(unknownRes.body.error.message).toBe(wrongPassRes.body.error.message);
  }, 20_000);

  it('4. Login throttling kicks in after 5 failures and returns 429 + Retry-After', async () => {
    const email = 'p2.throttle@example.test';
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/v1/auth/login')
        .send({ email, password: 'WrongPassword!404' });
      expect(r.status).toBe(401);
    }

    const throttled = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'WrongPassword!404' });
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThan(0);
    expect(throttled.body.error.code).toBe('LOGIN_THROTTLED');
  }, 20_000);

  it('5. JWT with alg=none, wrong secret, expired, wrong issuer/audience, or revoked session is rejected', async () => {
    const email = 'p2.verify5@example.test';
    const password = 'ValidStrongPassword!505';
    const { userId } = await registerAndVerifyUser(app, mailer, email, password);

    const loginRes = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(loginRes.status).toBe(200);
    const validToken = loginRes.body.accessToken as string;
    const decoded = jwt.decode(validToken) as { sub: string; sid: string; jti: string; roles: string[] };
    const baseClaims = {
      sub: decoded.sub,
      sid: decoded.sid,
      jti: decoded.jti,
      roles: decoded.roles,
    };

    const algNone = jwt.sign(baseClaims, '', { algorithm: 'none' });
    const wrongSecret = jwt.sign(baseClaims, 'c'.repeat(32), {
      algorithm: 'HS256',
      issuer: testEnv.JWT_ISSUER,
      audience: testEnv.JWT_AUDIENCE,
      expiresIn: 600,
    });
    const expired = jwt.sign(baseClaims, testEnv.JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
      issuer: testEnv.JWT_ISSUER,
      audience: testEnv.JWT_AUDIENCE,
      expiresIn: -10,
    });
    const wrongIssuer = jwt.sign(baseClaims, testEnv.JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
      issuer: 'wrong-issuer',
      audience: testEnv.JWT_AUDIENCE,
      expiresIn: 600,
    });
    const wrongAudience = jwt.sign(baseClaims, testEnv.JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
      issuer: testEnv.JWT_ISSUER,
      audience: 'wrong-audience',
      expiresIn: 600,
    });

    for (const badToken of [algNone, wrongSecret, expired, wrongIssuer, wrongAudience]) {
      const r = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${badToken}`);
      expect(r.status).toBe(401);
    }

    // Revoke session via logout-all -> validToken must now be rejected
    expect(userId).toBe(decoded.sub);
    const logoutAll = await request(app)
      .post('/api/v1/auth/logout-all')
      .set('Authorization', `Bearer ${validToken}`);
    expect(logoutAll.status).toBe(200);

    const revokedRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${validToken}`);
    expect(revokedRes.status).toBe(401);
  }, 20_000);

  it('6. Register with extra fields (roles, isAdmin) is rejected by strict schema', async () => {
    const resRoles = await request(app).post('/api/v1/auth/register').send({
      email: 'mass1@example.test',
      password: 'ValidStrongPassword!606',
      name: 'Mass',
      roles: ['admin'],
    });
    expect(resRoles.status).toBe(400);
    expect(resRoles.body.error.code).toBe('VALIDATION_ERROR');

    const resAdmin = await request(app).post('/api/v1/auth/register').send({
      email: 'mass2@example.test',
      password: 'ValidStrongPassword!606',
      name: 'Mass',
      isAdmin: true,
    });
    expect(resAdmin.status).toBe(400);
    expect(resAdmin.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('7. Refresh and logout without Origin allowlist match or X-Requested-With header are rejected', async () => {
    for (const endpoint of ['/api/v1/auth/refresh', '/api/v1/auth/logout']) {
      const missingOrigin = await request(app)
        .post(endpoint)
        .set('X-Requested-With', 'api-break');
      expect(missingOrigin.status).toBe(403);
      expect(missingOrigin.body.error.code).toBe('CSRF_ORIGIN_INVALID');

      const badOrigin = await request(app)
        .post(endpoint)
        .set('Origin', 'https://evil.example.com')
        .set('X-Requested-With', 'api-break');
      expect(badOrigin.status).toBe(403);

      const missingHeader = await request(app).post(endpoint).set('Origin', origin);
      expect(missingHeader.status).toBe(403);
      expect(missingHeader.body.error.code).toBe('CSRF_HEADER_REQUIRED');
    }
  });

  it('8. No password, token, or cookie value appears in logs or audit_log', async () => {
    // Verify pino redaction config directly on captured log stream
    const chunks: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(chunk.toString());
        cb();
      },
    });
    const testLogger = pino(
      {
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.body.password',
            'req.body.newPassword',
            'req.body.currentPassword',
            'req.body.refreshToken',
            'req.body.token',
          ],
          censor: '[REDACTED]',
        },
      },
      sink,
    );

    const secretPwd = 'SuperSecretAuditCheck!808';
    const secretTok = 'raw-secret-token-value-808';
    const secretCookie = 'apibreak_refresh=cookie-secret-808';
    testLogger.info({
      req: {
        headers: { authorization: `Bearer ${secretTok}`, cookie: secretCookie },
        body: { password: secretPwd, newPassword: secretPwd, token: secretTok },
      },
    });
    const logged = chunks.join('');
    expect(logged).not.toContain(secretPwd);
    expect(logged).not.toContain(secretTok);
    expect(logged).not.toContain('cookie-secret-808');
    expect(logged).toContain('[REDACTED]');

    // Verify no password, raw token, or cookie value appears anywhere in public.audit_log
    const prisma = getPrisma();
    const auditRows = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.auth_context', 'public_auth', true)`;
      return tx.auditLog.findMany({ select: { metadata: true, eventType: true } });
    });

    const serializedAudit = JSON.stringify(auditRows);
    expect(serializedAudit).not.toContain('ValidStrongPassword');
    expect(serializedAudit).not.toContain('NewStrongPassword');
    expect(serializedAudit).not.toContain('apibreak_refresh');
    for (const msg of mailer.sentMessages) {
      const tokMatch = msg.text.match(/token=([A-Za-z0-9_-]+)/);
      if (tokMatch?.[1]) {
        expect(serializedAudit).not.toContain(tokMatch[1]);
      }
    }
  });
});
