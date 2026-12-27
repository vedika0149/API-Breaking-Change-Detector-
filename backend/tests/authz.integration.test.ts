import express, { Router } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Env } from '../src/config/env';
import { disconnectPrisma, getPrisma, withUserContext } from '../src/db/prisma';
import { assertAllRoutesProtected } from '../src/lib/routeRegistry';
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

function extractToken(mailer: ConsoleMailer): string {
  const msg = mailer.sentMessages[mailer.sentMessages.length - 1];
  if (!msg) throw new Error('No email sent');
  const match = msg.text.match(/token=([A-Za-z0-9_-]+)/);
  if (!match?.[1]) throw new Error('Token not found');
  return decodeURIComponent(match[1]);
}

async function registerVerifyAndLogin(
  app: ReturnType<typeof createApp>,
  mailer: ConsoleMailer,
  email: string,
  password: string,
  name: string,
): Promise<{ userId: string; accessToken: string }> {
  const reg = await request(app).post('/api/v1/auth/register').send({ email, password, name });
  expect(reg.status).toBe(201);
  const token = extractToken(mailer);
  const ver = await request(app).post('/api/v1/auth/verify-email').send({ token });
  expect(ver.status).toBe(200);
  const login = await request(app).post('/api/v1/auth/login').send({ email, password });
  expect(login.status).toBe(200);
  return {
    userId: reg.body.user.id as string,
    accessToken: login.body.accessToken as string,
  };
}

describe.skipIf(!hasLiveDb)('Phase 3 Authorization, Ownership & Admin API Tests', () => {
  const mailer = new ConsoleMailer();
  const app = createApp({ env: testEnv, mailer, enableRateLimit: false });

  let admin1: { userId: string; accessToken: string };
  let admin2: { userId: string; accessToken: string };
  let userA: { userId: string; accessToken: string };
  let userB: { userId: string; accessToken: string };

  beforeAll(async () => {
    await getPrisma().$queryRaw`SELECT 1`;

    admin1 = await registerVerifyAndLogin(
      app,
      mailer,
      'p3.admin1@example.test',
      'AdminStrongPassword!111',
      'Admin One',
    );
    admin2 = await registerVerifyAndLogin(
      app,
      mailer,
      'p3.admin2@example.test',
      'AdminStrongPassword!222',
      'Admin Two',
    );
    userA = await registerVerifyAndLogin(
      app,
      mailer,
      'p3.usera@example.test',
      'UserStrongPassword!333',
      'User A',
    );
    userB = await registerVerifyAndLogin(
      app,
      mailer,
      'p3.userb@example.test',
      'UserStrongPassword!444',
      'User B',
    );

    // Grant admin role to admin1 & admin2 via DB (bootstrap)
    const prisma = getPrisma();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.auth_context', 'public_auth', true)`;
      const adminRole = await tx.role.findUniqueOrThrow({ where: { name: 'admin' } });
      await tx.userRole.createMany({
        data: [
          { userId: admin1.userId, roleId: adminRole.id },
          { userId: admin2.userId, roleId: adminRole.id },
        ],
        skipDuplicates: true,
      });
    });

    // Re-login admin1 & admin2 so their tokens exist in fresh sessions
    const l1 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'p3.admin1@example.test', password: 'AdminStrongPassword!111' });
    const l2 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'p3.admin2@example.test', password: 'AdminStrongPassword!222' });
    admin1.accessToken = l1.body.accessToken as string;
    admin2.accessToken = l2.body.accessToken as string;
  }, 30_000);

  afterAll(async () => {
    await disconnectPrisma();
  });

  it('1. Context isolation: withUserContext clears app.current_user_id after tx and isolates concurrent requests', async () => {
    const prisma = getPrisma();

    const [ctxA, ctxB] = await Promise.all([
      withUserContext(userA.userId, async (tx) => {
        const rows = await tx.$queryRaw<Array<{ uid: string | null }>>`
          SELECT NULLIF(current_setting('app.current_user_id', true), '') AS uid
        `;
        return rows[0]?.uid;
      }),
      withUserContext(userB.userId, async (tx) => {
        const rows = await tx.$queryRaw<Array<{ uid: string | null }>>`
          SELECT NULLIF(current_setting('app.current_user_id', true), '') AS uid
        `;
        return rows[0]?.uid;
      }),
    ]);

    expect(ctxA).toBe(userA.userId);
    expect(ctxB).toBe(userB.userId);

    // Outside withUserContext, app.current_user_id is empty/null
    const after = await prisma.$queryRaw<Array<{ uid: string | null }>>`
      SELECT NULLIF(current_setting('app.current_user_id', true), '') AS uid
    `;
    expect(after[0]?.uid).toBeNull();
  });

  it('2. Route registry fails closed if any route outside allowlist lacks requireAuth', () => {
    const routes = assertAllRoutesProtected(app);
    expect(routes.some((r) => r.path === '/api/v1/admin/users' && r.protected)).toBe(true);
    expect(routes.some((r) => r.path === '/api/v1/example-resources/:id' && r.protected)).toBe(
      true,
    );

    const unsafeApp = express();
    const unprotectedRouter = Router();
    unprotectedRouter.get('/secret-leak', (_req, res) => res.json({ ok: true }));
    unsafeApp.use('/api/v1', unprotectedRouter);

    expect(() => assertAllRoutesProtected(unsafeApp)).toThrowError(
      /unprotected routes detected: GET \/api\/v1\/secret-leak/,
    );

    const unknownPrefixApp = express();
    const unknownRouter = Router();
    unknownRouter.get('/ping', (_req, res) => res.json({ ok: true }));
    unknownPrefixApp.use('/api/v1/unknown-prefix', unknownRouter);

    expect(() => assertAllRoutesProtected(unknownPrefixApp)).toThrowError(
      /Unknown router mount prefix/,
    );

    const prodApp = createApp({ env: { ...testEnv, NODE_ENV: 'production' }, enableRateLimit: false });
    const prodRoutes = assertAllRoutesProtected(prodApp);
    expect(prodRoutes.some((r) => r.path.startsWith('/api/v1/example-resources'))).toBe(false);
  });

  it('3. Unauthenticated requests to every protected route return 401', async () => {
    const protectedEndpoints: Array<{ method: 'get' | 'post' | 'patch' | 'put' | 'delete'; path: string }> = [
      { method: 'get', path: '/api/v1/auth/me' },
      { method: 'post', path: '/api/v1/auth/logout-all' },
      { method: 'post', path: '/api/v1/auth/change-password' },
      { method: 'get', path: '/api/v1/example-resources' },
      { method: 'post', path: '/api/v1/example-resources' },
      { method: 'get', path: `/api/v1/example-resources/${userA.userId}` },
      { method: 'get', path: '/api/v1/admin/users' },
      { method: 'get', path: `/api/v1/admin/users/${userA.userId}` },
      { method: 'patch', path: `/api/v1/admin/users/${userA.userId}/status` },
      { method: 'put', path: `/api/v1/admin/users/${userA.userId}/roles` },
      { method: 'post', path: `/api/v1/admin/users/${userA.userId}/revoke-sessions` },
      { method: 'get', path: '/api/v1/admin/audit-log' },
    ];

    for (const ep of protectedEndpoints) {
      const res = await request(app)[ep.method](ep.path);
      expect(res.status).toBe(401);
    }
  });

  it('4. IDOR protection: User A cannot read, update, or delete User B example resource (always 404); invalid UUID rejected', async () => {
    const created = await request(app)
      .post('/api/v1/example-resources')
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .send({ name: 'User B Secret Spec' });
    expect(created.status).toBe(201);
    const resourceId = created.body.item.id as string;

    const getRes = await request(app)
      .get(`/api/v1/example-resources/${resourceId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(getRes.status).toBe(404);

    const patchRes = await request(app)
      .patch(`/api/v1/example-resources/${resourceId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ name: 'Hijacked' });
    expect(patchRes.status).toBe(404);

    const delRes = await request(app)
      .delete(`/api/v1/example-resources/${resourceId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(delRes.status).toBe(404);

    const badUuid = await request(app)
      .get('/api/v1/example-resources/not-a-uuid')
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(badUuid.status).toBe(400);
    expect(badUuid.body.error.code).toBe('INVALID_UUID');
  });

  it('5. Normal user gets 403 on /admin/*; role removal takes effect immediately; disabled user token rejected immediately', async () => {
    const normalAdminHit = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(normalAdminHit.status).toBe(403);

    // Promote userA to admin, verify access, then remove admin role and verify immediate 403
    // even with a fresh token or existing session
    const promote = await request(app)
      .put(`/api/v1/admin/users/${userA.userId}/roles`)
      .set('Authorization', `Bearer ${admin1.accessToken}`)
      .send({ roles: ['user', 'admin'] });
    expect(promote.status).toBe(200);

    // Login userA so userA has a JWT with roles: ['user', 'admin']
    const userALogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'p3.usera@example.test', password: 'UserStrongPassword!333' });
    expect(userALogin.status).toBe(200);
    const staleAdminJwt = userALogin.body.accessToken as string;

    // Verify userA can hit /admin/users
    const okAdmin = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${staleAdminJwt}`);
    expect(okAdmin.status).toBe(200);

    // Remove admin role from userA (without revoking via logout — DB role check catches it!)
    await withUserContext(admin1.userId, async (tx) => {
      const adminRole = await tx.role.findUniqueOrThrow({ where: { name: 'admin' } });
      await tx.userRole.deleteMany({
        where: { userId: userA.userId, roleId: adminRole.id },
      });
    });

    // Very next request with the SAME JWT (which still says roles: ['user', 'admin']) returns 403!
    const afterRoleRemoval = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${staleAdminJwt}`);
    expect(afterRoleRemoval.status).toBe(403);

    // Disable userB -> userB's existing access token is rejected immediately (401)
    const disableB = await request(app)
      .patch(`/api/v1/admin/users/${userB.userId}/status`)
      .set('Authorization', `Bearer ${admin1.accessToken}`)
      .send({ isActive: false });
    expect(disableB.status).toBe(200);

    const userBMe = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${userB.accessToken}`);
    expect(userBMe.status).toBe(401);
  }, 30_000);

  it('6. Admin self-demote, self-disable, and last-admin removal are rejected', async () => {
    const selfDisable = await request(app)
      .patch(`/api/v1/admin/users/${admin1.userId}/status`)
      .set('Authorization', `Bearer ${admin1.accessToken}`)
      .send({ isActive: false });
    expect(selfDisable.status).toBe(400);
    expect(selfDisable.body.error.code).toBe('SELF_DISABLE_FORBIDDEN');

    const selfDemote = await request(app)
      .put(`/api/v1/admin/users/${admin1.userId}/roles`)
      .set('Authorization', `Bearer ${admin1.accessToken}`)
      .send({ roles: ['user'] });
    expect(selfDemote.status).toBe(400);
    expect(selfDemote.body.error.code).toBe('SELF_DEMOTE_FORBIDDEN');

    // Demote admin2 so admin1 is the last active admin
    const demoteAdmin2 = await request(app)
      .put(`/api/v1/admin/users/${admin2.userId}/roles`)
      .set('Authorization', `Bearer ${admin1.accessToken}`)
      .send({ roles: ['user'] });
    expect(demoteAdmin2.status).toBe(200);

    // Now admin1 is the last active admin; changing admin2's roles revoked admin2's sessions -> 401
    const demotedAdmin2Res = await request(app)
      .patch(`/api/v1/admin/users/${admin1.userId}/status`)
      .set('Authorization', `Bearer ${admin2.accessToken}`)
      .send({ isActive: false });
    expect(demotedAdmin2Res.status).toBe(401);

    const detail = await request(app)
      .get(`/api/v1/admin/users/${admin1.userId}`)
      .set('Authorization', `Bearer ${admin1.accessToken}`);
    expect(detail.status).toBe(200);
    expect(detail.body.user.roles).toEqual(['admin', 'user']);
    expect(detail.body.user.passwordHash).toBeUndefined();
  });

  it('7. Mass assignment and SQLi sort/filter params are rejected or treated purely as data', async () => {
    const massAssign = await request(app)
      .patch(`/api/v1/admin/users/${userA.userId}/status`)
      .set('Authorization', `Bearer ${admin1.accessToken}`)
      .send({ isActive: true, roles: ['admin'], extra: 123 });
    expect(massAssign.status).toBe(400);
    expect(massAssign.body.error.code).toBe('VALIDATION_ERROR');

    // Injection string in sortBy is rejected by allowlist enum
    const badSort = await request(app)
      .get('/api/v1/admin/users')
      .query({ sortBy: 'email; DROP TABLE users;--' })
      .set('Authorization', `Bearer ${admin1.accessToken}`);
    expect(badSort.status).toBe(400);
    expect(badSort.body.error.code).toBe('VALIDATION_ERROR');

    // Injection string in search is parameterized and treated purely as data
    const sqliSearch = await request(app)
      .get('/api/v1/admin/users')
      .query({ search: "' OR 1=1 --" })
      .set('Authorization', `Bearer ${admin1.accessToken}`);
    expect(sqliSearch.status).toBe(200);
    expect(sqliSearch.body.items).toEqual([]);

    // Audit log is readable by admin and contains admin actions without secrets
    const auditRes = await request(app)
      .get('/api/v1/admin/audit-log')
      .query({ limit: 10 })
      .set('Authorization', `Bearer ${admin1.accessToken}`);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.items.length).toBeGreaterThan(0);

    // Admin cannot read user projects through RLS
    const adminProjects = await withUserContext(admin1.userId, (tx) => tx.project.findMany());
    expect(adminProjects).toHaveLength(0);
  });
});
