import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Env } from '../src/config/env';
import { disconnectPrisma, getPrisma } from '../src/db/prisma';
import { ConsoleMailer } from '../src/modules/auth/mailer/console.mailer';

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

function extractTokenFromMailer(mailer: ConsoleMailer): string {
  const last = mailer.sentMessages[mailer.sentMessages.length - 1];
  if (!last) throw new Error('No email sent');
  const match = last.text.match(/token=([A-Za-z0-9_-]+)/);
  if (!match?.[1]) throw new Error('Token not found in email');
  return decodeURIComponent(match[1]);
}

describe.skipIf(!hasLiveDb)('Phase 2 Authentication Integration Tests', () => {
  const mailer = new ConsoleMailer();
  const app = createApp({ env: testEnv, mailer, enableRateLimit: false });
  const origin = 'https://app.apibreak.dev';

  beforeAll(async () => {
    // Ensure DB connection is ready
    await getPrisma().$queryRaw`SELECT 1`;
  });

  afterAll(async () => {
    await disconnectPrisma();
  });

  it('rejects weak, >72-byte, email-containing, common passwords, and mass-assignment', async () => {
    // Short password
    const shortRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'weak1@example.test', password: 'short', name: 'Weak' });
    expect(shortRes.status).toBe(400);

    // >72 bytes UTF-8 password
    const longRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'weak2@example.test', password: 'A'.repeat(73), name: 'Long' });
    expect(longRes.status).toBe(400);
    expect(longRes.body.error.code).toBe('PASSWORD_TOO_LONG');

    // Contains email local part
    const emailPartRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'vedika@example.test', password: 'MyVedikaPassword99!', name: 'EmailPart' });
    expect(emailPartRes.status).toBe(400);
    expect(emailPartRes.body.error.code).toBe('PASSWORD_CONTAINS_EMAIL');

    // Common password
    const commonRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'weak3@example.test', password: 'password123', name: 'Common' });
    expect(commonRes.status).toBe(400);
    expect(commonRes.body.error.code).toBe('COMMON_PASSWORD');

    // Mass-assignment attempt (unknown "roles" field)
    const massRes = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: 'weak4@example.test',
        password: 'ValidStrongPassword!99',
        name: 'Mass',
        roles: ['admin'],
      });
    expect(massRes.status).toBe(400);
    expect(massRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('completes register -> verify -> login -> /me -> refresh rotation -> reuse detection -> logout-all', async () => {
    const email = 'alice.auth@example.test';
    const password = 'CorrectHorseBatteryStaple!99';

    // 1. Register
    const regRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email, password, name: 'Alice Auth' });
    expect(regRes.status).toBe(201);
    expect(regRes.body.user.email).toBe(email);
    expect(regRes.body.user.passwordHash).toBeUndefined();

    // 2. Unverified login fails with uniform message
    const unverifiedLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password });
    expect(unverifiedLogin.status).toBe(401);
    expect(unverifiedLogin.body.error.message).toBe('Invalid email or password');

    // 3. Resend verification always returns 202
    const resendRes = await request(app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: 'nobody@example.test' });
    expect(resendRes.status).toBe(202);

    // 4. Verify email (single use)
    const verifyToken = extractTokenFromMailer(mailer);
    const verifyRes = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: verifyToken });
    expect(verifyRes.status).toBe(200);

    // Reuse verification token must fail
    const verifyReuse = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: verifyToken });
    expect(verifyReuse.status).toBe(400);

    // 5. Login succeeds, sets HttpOnly cookie, no refreshToken in JSON body
    const loginRes = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.accessToken).toBeTypeOf('string');
    expect(loginRes.body.refreshToken).toBeUndefined();
    expect(loginRes.body.user.roles).toEqual(['user']);

    const cookie1 = loginRes.headers['set-cookie']?.[0];
    expect(cookie1).toContain('HttpOnly');
    expect(cookie1).toContain('Path=/api/v1/auth');

    // 6. GET /me with Bearer token works; query-string token is rejected; alg=none rejected
    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.accessToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.roles).toEqual(['user']);

    const queryRes = await request(app).get(`/api/v1/auth/me?token=${loginRes.body.accessToken}`);
    expect(queryRes.status).toBe(401);

    const forgedNone = jwt.sign({ sub: regRes.body.user.id, sid: 'x', jti: 'y', roles: ['admin'] }, '', {
      algorithm: 'none',
    });
    const forgedRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${forgedNone}`);
    expect(forgedRes.status).toBe(401);

    // 7. CSRF guard on /refresh requires Origin + X-Requested-With: api-break
    const csrfFail = await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie1!);
    expect(csrfFail.status).toBe(403);

    // 8. Refresh rotation succeeds
    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('X-Requested-With', 'api-break')
      .set('Cookie', cookie1!);
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.accessToken).toBeTypeOf('string');
    const cookie2 = refreshRes.headers['set-cookie']?.[0];
    expect(cookie2).toBeDefined();

    // 9. Presenting old cookie1 again triggers reuse detection & revokes entire family (cookie2 also invalid)
    const reuseRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('X-Requested-With', 'api-break')
      .set('Cookie', cookie1!);
    expect(reuseRes.status).toBe(401);
    expect(reuseRes.body.error.code).toBe('TOKEN_REUSE_DETECTED');

    const afterReuse = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('X-Requested-With', 'api-break')
      .set('Cookie', cookie2!);
    expect(afterReuse.status).toBe(401);

    // 10. Forgot-password (202) -> reset-password revokes all sessions; change-password works
    const forgotRes = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email });
    expect(forgotRes.status).toBe(202);

    const resetToken = extractTokenFromMailer(mailer);
    const newPassword = 'EvenStrongerPassword!2026';
    const resetRes = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: resetToken, newPassword });
    expect(resetRes.status).toBe(200);

    // Login with new password, then change-password, then logout-all
    const login2 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: newPassword });
    expect(login2.status).toBe(200);

    const changeRes = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${login2.body.accessToken}`)
      .send({ currentPassword: newPassword, newPassword: 'ThirdStrongPassword!2026' });
    expect(changeRes.status).toBe(200);

    // Old access token is now rejected because change-password revoked all sessions
    const meAfterChange = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login2.body.accessToken}`);
    expect(meAfterChange.status).toBe(401);

    // Login again and test logout & logout-all
    const login3 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'ThirdStrongPassword!2026' });
    expect(login3.status).toBe(200);

    const logoutAllRes = await request(app)
      .post('/api/v1/auth/logout-all')
      .set('Authorization', `Bearer ${login3.body.accessToken}`);
    expect(logoutAllRes.status).toBe(200);
    expect(logoutAllRes.body.revokedCount).toBeGreaterThanOrEqual(1);
  }, 30_000);

  it('enforces progressive brute-force throttling after 5 failed logins', async () => {
    const email = 'brute@example.test';
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/v1/auth/login')
        .send({ email, password: 'WrongPassword123!' });
      expect(r.status).toBe(401);
    }

    const throttled = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'WrongPassword123!' });
    expect(throttled.status).toBe(429);
    expect(throttled.headers['retry-after']).toBeDefined();
    expect(throttled.body.error.code).toBe('LOGIN_THROTTLED');
  }, 20_000);
});
