import path from 'node:path';
import { ESLint } from 'eslint';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Env } from '../src/config/env';
import {
  disconnectPrisma,
  getPrisma,
  withComparisonWorkerContext,
  withUserContext,
} from '../src/db/prisma';
import { assertAllRoutesProtected } from '../src/lib/routeRegistry';
import { ConsoleMailer } from '../src/modules/auth/mailer/console.mailer';
import { ComparisonJobWorker } from '../src/modules/comparison/worker/comparisonJob.service';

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
  MAX_PROJECTS_PER_USER: 20,
  MAX_SPECS_PER_PROJECT: 50,
  MAX_COMPARISONS_PER_HOUR: 30,
  MAX_ACTIVE_COMPARISONS_PER_USER: 3,
  COMPARISON_WORKER_POLL_MS: 200,
  COMPARISON_WORKER_CONCURRENCY: 1,
  COMPARISON_TIMEOUT_MS: 30_000,
  COMPARISON_STALE_MS: 60_000,
  COMPARISON_MAX_CHANGES: 5000,
  COMPARISON_MAX_VISITED_NODES: 500_000,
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

describe.skipIf(!hasLiveDb)('Phase 5 Comparisons API, Worker & Security Integration Tests', () => {
  const mailer = new ConsoleMailer();
  const app = createApp({ env: testEnv, mailer, enableRateLimit: false });

  let userA: { userId: string; accessToken: string };
  let userB: { userId: string; accessToken: string };
  let projectAId: string;
  let projectBId: string;
  let specV1Id: string;
  let specV2Id: string;
  let specV3Id: string;
  let specBId: string;
  let specSwagger2Id: string;

  beforeAll(async () => {
    await getPrisma().$queryRaw`SELECT 1`;
    userA = await registerVerifyAndLogin(
      app,
      mailer,
      'p5.usera@example.test',
      'CompareStrongPass!111',
      'Phase5 User A',
    );
    userB = await registerVerifyAndLogin(
      app,
      mailer,
      'p5.userb@example.test',
      'CompareStrongPass!222',
      'Phase5 User B',
    );

    const pA = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ name: 'Compare Project A' });
    projectAId = pA.body.project.id as string;

    const pB = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .send({ name: 'Compare Project B' });
    projectBId = pB.body.project.id as string;

    const v1Spec = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Shop', version: '1.0.0' },
      paths: {
        '/items': {
          get: {
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { type: 'object', properties: { id: { type: 'string' } } },
                  },
                },
              },
            },
          },
        },
      },
    });

    const v2Spec = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Shop', version: '2.0.0' },
      paths: {
        '/items': {
          get: {
            parameters: [{ name: 'limit', in: 'query', required: true, schema: { type: 'integer' } }],
            responses: { '200': { description: 'ok', content: { 'application/json': { schema: { type: 'object', properties: {} } } } } },
          },
        },
      },
    });

    const v3Spec = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Shop', version: '3.0.0' },
      paths: { '/orders': { get: { responses: { '200': { description: 'ok' } } } } },
    });

    const sw2Spec = JSON.stringify({
      swagger: '2.0',
      info: { title: 'Legacy', version: '1.0.0' },
      paths: { '/legacy': { get: { responses: { '200': { description: 'ok' } } } } },
    });

    const up = async (projId: string, token: string, label: string, body: string) => {
      const r = await request(app)
        .post(`/api/v1/projects/${projId}/specs`)
        .set('Authorization', `Bearer ${token}`)
        .field('versionLabel', label)
        .attach('file', Buffer.from(body), 'spec.json');
      expect(r.status).toBe(201);
      return r.body.spec.id as string;
    };

    specV1Id = await up(projectAId, userA.accessToken, 'v1', v1Spec);
    specV2Id = await up(projectAId, userA.accessToken, 'v2', v2Spec);
    specV3Id = await up(projectAId, userA.accessToken, 'v3', v3Spec);
    specSwagger2Id = await up(projectAId, userA.accessToken, 'sw2', sw2Spec);
    specBId = await up(projectBId, userB.accessToken, 'vb1', v1Spec);
  }, 30_000);

  afterAll(async () => {
    await disconnectPrisma();
  });

  let completedCompId: string;

  it('1. Route registry verifies all comparison routes requireAuth', () => {
    const routes = assertAllRoutesProtected(app);
    expect(
      routes.some((r) => r.path === '/api/v1/projects/:projectId/comparisons' && r.protected),
    ).toBe(true);
    expect(
      routes.some(
        (r) =>
          r.path === '/api/v1/projects/:projectId/comparisons/:comparisonId/changes' && r.protected,
      ),
    ).toBe(true);
  });

  it('2. POST /comparisons creates pending job (202) and deduplicates active identical pair', async () => {
    const created = await request(app)
      .post(`/api/v1/projects/${projectAId}/comparisons`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ oldSpecId: specV1Id, newSpecId: specV2Id });
    expect(created.status).toBe(202);
    expect(created.body.status).toBe('pending');
    completedCompId = created.body.id as string;

    const dedup = await request(app)
      .post(`/api/v1/projects/${projectAId}/comparisons`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ oldSpecId: specV1Id, newSpecId: specV2Id });
    expect(dedup.status).toBe(202);
    expect(dedup.body.id).toBe(completedCompId);
  });

  it('3. Worker processes job end-to-end, updates counts/timestamps, and writes audit_log', async () => {
    const worker = new ComparisonJobWorker(testEnv);
    const processed = await worker.processOneJob();
    expect(processed).toBe(true);

    const detail = await request(app)
      .get(`/api/v1/projects/${projectAId}/comparisons/${completedCompId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(detail.status).toBe(200);
    expect(detail.body.comparison.status).toBe('completed');
    expect(detail.body.comparison.breakingCount).toBe(2);
    expect(detail.body.comparison.perSeverityCounts.critical).toBe(2);

    const audits = await withUserContext(userA.userId, (tx) =>
      tx.auditLog.findMany({
        where: { entityId: completedCompId },
        select: { eventType: true, metadata: true },
      }),
    );
    expect(audits.map((a) => a.eventType)).toEqual(
      expect.arrayContaining(['comparison.created', 'comparison.completed']),
    );
  });

  it('4. GET /comparisons filters by status and paginates', async () => {
    const listRes = await request(app)
      .get(`/api/v1/projects/${projectAId}/comparisons`)
      .query({ status: 'completed', limit: 10 })
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.items.some((c: { id: string }) => c.id === completedCompId)).toBe(true);
  });

  it('5. GET /comparisons/:id/changes filters by severity, isBreaking, method, and pathPrefix', async () => {
    const changesRes = await request(app)
      .get(`/api/v1/projects/${projectAId}/comparisons/${completedCompId}/changes`)
      .query({ severity: 'critical', isBreaking: 'true', method: 'GET', pathPrefix: '/items' })
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(changesRes.status).toBe(200);
    expect(changesRes.body.items).toHaveLength(2);
  });

  it.each([
    {
      name: 'SQLi in path filter is treated as literal data',
      query: { path: "'; DROP TABLE changes;--" },
      expectedStatus: 200,
    },
    {
      name: 'SQLi in pathPrefix filter is treated as literal data',
      query: { pathPrefix: "' OR 1=1 --" },
      expectedStatus: 200,
    },
    {
      name: 'SQLi in sortBy is rejected with 400',
      query: { sortBy: 'path; DROP TABLE users;--' },
      expectedStatus: 400,
    },
    {
      name: 'SQLi in severity is rejected with 400',
      query: { severity: "critical' OR '1'='1" },
      expectedStatus: 400,
    },
  ])('6. Filter/sort injection handling: $name', async ({ query, expectedStatus }) => {
    const res = await request(app)
      .get(`/api/v1/projects/${projectAId}/comparisons/${completedCompId}/changes`)
      .query(query)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(res.status).toBe(expectedStatus);
    if (expectedStatus === 200) {
      expect(res.body.items).toEqual([]);
    }
  });

  it.each([
    {
      name: 'GET /comparisons rejects limit > 100',
      url: () => `/api/v1/projects/${projectAId}/comparisons`,
    },
    {
      name: 'GET /comparisons/:id/changes rejects limit > 100',
      url: () => `/api/v1/projects/${projectAId}/comparisons/${completedCompId}/changes`,
    },
  ])('7. $name', async ({ url }) => {
    const res = await request(app)
      .get(url())
      .query({ limit: 101 })
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(res.status).toBe(400);
  });

  it('8. Concurrent workers (SKIP LOCKED) never double-process the same job', async () => {
    const c1 = await request(app)
      .post(`/api/v1/projects/${projectAId}/comparisons`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ oldSpecId: specV1Id, newSpecId: specV3Id });
    expect(c1.status).toBe(202);
    const jobId = c1.body.id as string;

    const w1 = new ComparisonJobWorker(testEnv);
    const w2 = new ComparisonJobWorker(testEnv);
    const [claim1, claim2] = await Promise.all([w1.claimNextJob(), w2.claimNextJob()]);

    const claimedIds = [claim1?.id, claim2?.id].filter(Boolean);
    expect(claimedIds).toEqual([jobId]);

    // Clean up claimed job so it doesn't count toward active cap later
    await withComparisonWorkerContext(async (tx) => {
      await tx.comparison.update({
        where: { id: jobId },
        data: { status: 'failed', errorCode: 'TEST_CLEANUP', lockedAt: null },
      });
    });
  });

  it('9. Stale running job recovery retries once then marks failed (COMPARISON_STALE_TIMEOUT)', async () => {
    const c1 = await request(app)
      .post(`/api/v1/projects/${projectAId}/comparisons`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ oldSpecId: specV1Id, newSpecId: specV3Id });
    expect(c1.status).toBe(202);
    const jobId = c1.body.id as string;

    const w1 = new ComparisonJobWorker(testEnv);
    const claimed = await w1.claimNextJob();
    expect(claimed?.id).toBe(jobId);

    // First stale lock (attempts=1) -> recoverStaleJobs resets to pending
    await withComparisonWorkerContext(async (tx) => {
      await tx.comparison.update({
        where: { id: jobId },
        data: { lockedAt: new Date(Date.now() - 120_000), attempts: 1 },
      });
    });
    const rec1 = await w1.recoverStaleJobs();
    expect(rec1.retried).toBe(1);

    // Second claim (attempts=2), then stale lock again -> marks failed
    const reclaimed = await w1.claimNextJob();
    expect(reclaimed?.id).toBe(jobId);

    await withComparisonWorkerContext(async (tx) => {
      await tx.comparison.update({
        where: { id: jobId },
        data: { lockedAt: new Date(Date.now() - 120_000) },
      });
    });
    const rec2 = await w1.recoverStaleJobs();
    expect(rec2.failed).toBe(1);

    const detail = await request(app)
      .get(`/api/v1/projects/${projectAId}/comparisons/${jobId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(detail.body.comparison.status).toBe('failed');
    expect(detail.body.comparison.errorCode).toBe('COMPARISON_STALE_TIMEOUT');
  });

  it('10. Mixed 2.0/3.x job fails cleanly with COMPARISON_UNSUPPORTED_VERSION_PAIR', async () => {
    const mixed = await request(app)
      .post(`/api/v1/projects/${projectAId}/comparisons`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ oldSpecId: specSwagger2Id, newSpecId: specV1Id });
    expect(mixed.status).toBe(202);
    const mixedId = mixed.body.id as string;

    const worker = new ComparisonJobWorker(testEnv);
    await worker.processOneJob();

    const mixedDetail = await request(app)
      .get(`/api/v1/projects/${projectAId}/comparisons/${mixedId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(mixedDetail.body.comparison.status).toBe('failed');
    expect(mixedDetail.body.comparison.errorCode).toBe('COMPARISON_UNSUPPORTED_VERSION_PAIR');
  });

  it('11. Hung/slow engine hits COMPARISON_TIMEOUT while /health stays responsive', async () => {
    const cTimeout = await request(app)
      .post(`/api/v1/projects/${projectAId}/comparisons`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ oldSpecId: specV2Id, newSpecId: specV3Id });
    expect(cTimeout.status).toBe(202);

    const shortWorker = new ComparisonJobWorker(testEnv, { timeoutMs: 5 });
    const [processed, healthRes] = await Promise.all([
      shortWorker.processOneJob(),
      request(app).get('/health'),
    ]);
    expect(processed).toBe(true);
    expect(healthRes.status).toBe(200);

    const timeoutDetail = await request(app)
      .get(`/api/v1/projects/${projectAId}/comparisons/${cTimeout.body.id}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(timeoutDetail.body.comparison.status).toBe('failed');
    expect(timeoutDetail.body.comparison.errorCode).toBe('COMPARISON_TIMEOUT');
  });

  it('12. User B gets 404 on User A comparisons and changes (IDOR protection)', async () => {
    const listA = await request(app)
      .get(`/api/v1/projects/${projectAId}/comparisons`)
      .set('Authorization', `Bearer ${userB.accessToken}`);
    expect(listA.status).toBe(404);

    const detailA = await request(app)
      .get(`/api/v1/projects/${projectAId}/comparisons/${completedCompId}`)
      .set('Authorization', `Bearer ${userB.accessToken}`);
    expect(detailA.status).toBe(404);

    const changesA = await request(app)
      .get(`/api/v1/projects/${projectAId}/comparisons/${completedCompId}/changes`)
      .set('Authorization', `Bearer ${userB.accessToken}`);
    expect(changesA.status).toBe(404);
  });

  it('13. Rejects specs from another project or another user (404)', async () => {
    const crossSpec = await request(app)
      .post(`/api/v1/projects/${projectAId}/comparisons`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ oldSpecId: specV1Id, newSpecId: specBId });
    expect(crossSpec.status).toBe(404);
  });

  it('14. Rejects soft-deleted specs (404)', async () => {
    const tempSpecRes = await request(app)
      .post(`/api/v1/projects/${projectAId}/specs`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .field('versionLabel', 'v-del')
      .attach(
        'file',
        Buffer.from(
          JSON.stringify({
            openapi: '3.0.3',
            info: { title: 'Del', version: '1.0.0' },
            paths: {},
          }),
        ),
        'del.json',
      );
    expect(tempSpecRes.status).toBe(201);
    const deletedSpecId = tempSpecRes.body.spec.id as string;

    const delRes = await request(app)
      .delete(`/api/v1/projects/${projectAId}/specs/${deletedSpecId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(delRes.status).toBe(204);

    const compRes = await request(app)
      .post(`/api/v1/projects/${projectAId}/comparisons`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ oldSpecId: specV1Id, newSpecId: deletedSpecId });
    expect(compRes.status).toBe(404);
  });

  it('15. Enforces max active comparisons per user cap (COMPARISON_ACTIVE_LIMIT_EXCEEDED)', async () => {
    const pairs: Array<[string, string]> = [
      [specV1Id, specV2Id],
      [specV1Id, specV3Id],
      [specV2Id, specV3Id],
    ];
    for (const [o, n] of pairs) {
      const r = await request(app)
        .post(`/api/v1/projects/${projectAId}/comparisons`)
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .send({ oldSpecId: o, newSpecId: n });
      expect(r.status).toBe(202);
    }

    const activeCap = await request(app)
      .post(`/api/v1/projects/${projectAId}/comparisons`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ oldSpecId: specV3Id, newSpecId: specV1Id });
    expect(activeCap.status).toBe(409);
    expect(activeCap.body.error.code).toBe('COMPARISON_ACTIVE_LIMIT_EXCEEDED');
  });

  it('16. Enforces hourly comparison quota per user (COMPARISON_HOURLY_LIMIT_EXCEEDED)', async () => {
    const hourlyApp = createApp({
      env: {
        ...testEnv,
        MAX_COMPARISONS_PER_HOUR: 2,
        MAX_ACTIVE_COMPARISONS_PER_USER: 20,
      },
      mailer,
      enableRateLimit: false,
    });
    const hourlyUser = await registerVerifyAndLogin(
      hourlyApp,
      mailer,
      'p5.hourly@example.test',
      'CompareStrongPass!333',
      'Hourly User',
    );
    const pH = await request(hourlyApp)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${hourlyUser.accessToken}`)
      .send({ name: 'Hourly Project' });
    const hProjId = pH.body.project.id as string;

    const upH = async (label: string) => {
      const r = await request(hourlyApp)
        .post(`/api/v1/projects/${hProjId}/specs`)
        .set('Authorization', `Bearer ${hourlyUser.accessToken}`)
        .field('versionLabel', label)
        .attach(
          'file',
          Buffer.from(
            JSON.stringify({ openapi: '3.0.3', info: { title: label, version: '1.0.0' }, paths: {} }),
          ),
          `${label}.json`,
        );
      expect(r.status).toBe(201);
      return r.body.spec.id as string;
    };

    const s1 = await upH('h1');
    const s2 = await upH('h2');
    const s3 = await upH('h3');

    const r1 = await request(hourlyApp)
      .post(`/api/v1/projects/${hProjId}/comparisons`)
      .set('Authorization', `Bearer ${hourlyUser.accessToken}`)
      .send({ oldSpecId: s1, newSpecId: s2 });
    expect(r1.status).toBe(202);

    const r2 = await request(hourlyApp)
      .post(`/api/v1/projects/${hProjId}/comparisons`)
      .set('Authorization', `Bearer ${hourlyUser.accessToken}`)
      .send({ oldSpecId: s2, newSpecId: s3 });
    expect(r2.status).toBe(202);

    const r3 = await request(hourlyApp)
      .post(`/api/v1/projects/${hProjId}/comparisons`)
      .set('Authorization', `Bearer ${hourlyUser.accessToken}`)
      .send({ oldSpecId: s1, newSpecId: s3 });
    expect(r3.status).toBe(409);
    expect(r3.body.error.code).toBe('COMPARISON_HOURLY_QUOTA_EXCEEDED');
  }, 20_000);

  it('17. ESLint purity rule rejects fs import inside src/modules/comparison/engine/', async () => {
    const eslint = new ESLint({ cwd: process.cwd() });
    const [lintResult] = await eslint.lintText(
      "import fs from 'node:fs';\nexport const x = fs.existsSync;\n",
      {
        filePath: path.join(
          process.cwd(),
          'src',
          'modules',
          'comparison',
          'engine',
          '_purity_check.ts',
        ),
      },
    );
    expect(lintResult?.errorCount ?? 0).toBeGreaterThan(0);
    expect(lintResult?.messages.some((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
  }, 20_000);

  it('18. ESLint no-restricted-imports rejects withComparisonWorkerContext outside src/modules/comparison/worker/', async () => {
    const eslint = new ESLint({ cwd: process.cwd() });
    const [lintResult] = await eslint.lintText(
      "import { withComparisonWorkerContext } from '../../db/prisma';\nexport const y = withComparisonWorkerContext;\n",
      {
        filePath: path.join(
          process.cwd(),
          'src',
          'modules',
          'projects',
          '_worker_ctx_check.ts',
        ),
      },
    );
    expect(lintResult?.errorCount ?? 0).toBeGreaterThan(0);
    expect(lintResult?.messages.some((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
  }, 20_000);
});
