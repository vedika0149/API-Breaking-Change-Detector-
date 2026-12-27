import fs from 'node:fs';
import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Env } from '../src/config/env';
import { disconnectPrisma, getPrisma, withUserContext } from '../src/db/prisma';
import { ConsoleMailer } from '../src/modules/auth/mailer/console.mailer';

const hasLiveDb = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

function readSpecFixture(
  name:
    | 'petstore-2.0.json'
    | 'petstore-2.0.yaml'
    | 'petstore-3.0.json'
    | 'petstore-3.0.yaml'
    | 'petstore-3.1.json'
    | 'petstore-3.1.yaml',
): Buffer {
  switch (name) {
    case 'petstore-2.0.json':
      return fs.readFileSync('tests/fixtures/specs/petstore-2.0.json');
    case 'petstore-2.0.yaml':
      return fs.readFileSync('tests/fixtures/specs/petstore-2.0.yaml');
    case 'petstore-3.0.json':
      return fs.readFileSync('tests/fixtures/specs/petstore-3.0.json');
    case 'petstore-3.0.yaml':
      return fs.readFileSync('tests/fixtures/specs/petstore-3.0.yaml');
    case 'petstore-3.1.json':
      return fs.readFileSync('tests/fixtures/specs/petstore-3.1.json');
    case 'petstore-3.1.yaml':
      return fs.readFileSync('tests/fixtures/specs/petstore-3.1.yaml');
  }
}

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
  MAX_PROJECTS_PER_USER: 3, // Low quota for fast quota testing
  MAX_SPECS_PER_PROJECT: 7, // Allows 6 valid fixtures + 1 extra before hitting quota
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

describe.skipIf(!hasLiveDb)('Phase 4 Projects & Hardened Spec Upload Tests', () => {
  const mailer = new ConsoleMailer();
  const app = createApp({ env: testEnv, mailer, enableRateLimit: false });

  let userA: { userId: string; accessToken: string };
  let userB: { userId: string; accessToken: string };
  let projectAId: string;

  beforeAll(async () => {
    await getPrisma().$queryRaw`SELECT 1`;
    userA = await registerVerifyAndLogin(
      app,
      mailer,
      'p4.usera@example.test',
      'ProjectStrongPass!111',
      'Phase4 User A',
    );
    userB = await registerVerifyAndLogin(
      app,
      mailer,
      'p4.userb@example.test',
      'ProjectStrongPass!222',
      'Phase4 User B',
    );
  }, 30_000);

  afterAll(async () => {
    await disconnectPrisma();
  });

  it('1. Valid OpenAPI 2.0, 3.0, 3.1 (JSON & YAML) upload, metadata, content (preserving $refs), headers, and soft delete', async () => {
    const createProj = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ name: 'Petstore API', description: 'Core petstore service' });
    expect(createProj.status).toBe(201);
    projectAId = createProj.body.project.id as string;

    const fixtures: Array<{
      file:
        | 'petstore-2.0.json'
        | 'petstore-2.0.yaml'
        | 'petstore-3.0.json'
        | 'petstore-3.0.yaml'
        | 'petstore-3.1.json'
        | 'petstore-3.1.yaml';
      versionLabel: string;
      expectedFormat: string;
      expectedVersion: string;
    }> = [
      { file: 'petstore-2.0.json', versionLabel: 'v2.0-json', expectedFormat: 'json', expectedVersion: 'openapi2' },
      { file: 'petstore-2.0.yaml', versionLabel: 'v2.0-yaml', expectedFormat: 'yaml', expectedVersion: 'openapi2' },
      { file: 'petstore-3.0.json', versionLabel: 'v3.0-json', expectedFormat: 'json', expectedVersion: 'openapi3.0' },
      { file: 'petstore-3.0.yaml', versionLabel: 'v3.0-yaml', expectedFormat: 'yaml', expectedVersion: 'openapi3.0' },
      { file: 'petstore-3.1.json', versionLabel: 'v3.1-json', expectedFormat: 'json', expectedVersion: 'openapi3.1' },
      { file: 'petstore-3.1.yaml', versionLabel: 'v3.1-yaml', expectedFormat: 'yaml', expectedVersion: 'openapi3.1' },
    ];

    let lastSpecId = '';
    for (const fx of fixtures) {
      const buf = readSpecFixture(fx.file);
      const up = await request(app)
        .post(`/api/v1/projects/${projectAId}/specs`)
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .field('versionLabel', fx.versionLabel)
        // Path-traversal filename should be completely ignored
        .attach('file', buf, '../../ignored-traversal-name.txt');

      expect(up.status).toBe(201);
      expect(up.body.spec.format).toBe(fx.expectedFormat);
      expect(up.body.spec.specVersion).toBe(fx.expectedVersion);
      expect(up.body.spec.contentSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(up.body.spec.content).toBeUndefined();
      lastSpecId = up.body.spec.id as string;
    }

    // List returns metadata only (no content)
    const listRes = await request(app)
      .get(`/api/v1/projects/${projectAId}/specs`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.items).toHaveLength(6);
    expect(listRes.body.items[0].content).toBeUndefined();

    // GET /:specId returns metadata; GET /:specId/content returns JSON + nosniff + preserved $ref
    const metaRes = await request(app)
      .get(`/api/v1/projects/${projectAId}/specs/${lastSpecId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(metaRes.status).toBe(200);
    expect(metaRes.body.spec.content).toBeUndefined();

    const contentRes = await request(app)
      .get(`/api/v1/projects/${projectAId}/specs/${lastSpecId}/content`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(contentRes.status).toBe(200);
    expect(contentRes.headers['content-type']).toContain('application/json');
    expect(contentRes.headers['x-content-type-options']).toBe('nosniff');
    expect(contentRes.body.content.info.title).toContain('Petstore');
    expect(
      contentRes.body.content.paths['/pets'].get.responses['200'].content['application/json'].schema.$ref,
    ).toBe('#/components/schemas/Pet');

    // Duplicate versionLabel returns 409
    const dupRes = await request(app)
      .post(`/api/v1/projects/${projectAId}/specs`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .field('versionLabel', 'v3.1-yaml')
      .attach('file', readSpecFixture('petstore-3.1.yaml'), 'spec.yaml');
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe('SPEC_VERSION_CONFLICT');

    // Exponentially expanding internal $ref chain (diamond $ref) is stored safely with $refs intact
    const schemas: Record<string, unknown> = {};
    for (let i = 0; i < 20; i++) {
      schemas[`N${i}`] =
        i === 19
          ? { type: 'string' }
          : {
              type: 'object',
              properties: {
                left: { $ref: `#/components/schemas/N${i + 1}` },
                right: { $ref: `#/components/schemas/N${i + 1}` },
              },
            };
    }
    const diamondSpec = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Diamond Ref', version: '1.0.0' },
      paths: {
        '/d': {
          get: {
            responses: {
              '200': {
                description: 'ok',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/N0' } } },
              },
            },
          },
        },
      },
      components: { schemas },
    });
    const diamondUp = await request(app)
      .post(`/api/v1/projects/${projectAId}/specs`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .field('versionLabel', 'v-diamond')
      .attach('file', Buffer.from(diamondSpec), 'diamond.json');
    expect(diamondUp.status).toBe(201);
    const diamondId = diamondUp.body.spec.id as string;

    const diamondContent = await request(app)
      .get(`/api/v1/projects/${projectAId}/specs/${diamondId}/content`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(diamondContent.status).toBe(200);
    expect(diamondContent.body.content.components.schemas.N0.properties.left.$ref).toBe(
      '#/components/schemas/N1',
    );

    // Spec quota enforcement (MAX_SPECS_PER_PROJECT = 7; 7 active specs exist -> 8th fails with 409)
    const quotaFail = await request(app)
      .post(`/api/v1/projects/${projectAId}/specs`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .field('versionLabel', 'v-over-quota')
      .attach('file', readSpecFixture('petstore-3.0.json'), 'spec.json');
    expect(quotaFail.status).toBe(409);
    expect(quotaFail.body.error.code).toBe('SPEC_QUOTA_EXCEEDED');

    // Soft-delete spec -> cannot be read afterwards
    const delSpec = await request(app)
      .delete(`/api/v1/projects/${projectAId}/specs/${lastSpecId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(delSpec.status).toBe(204);

    const getDeletedSpec = await request(app)
      .get(`/api/v1/projects/${projectAId}/specs/${lastSpecId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(getDeletedSpec.status).toBe(404);
  }, 45_000);

  describe('2. Hostile payload rejection (individual cases)', () => {
    let httpHits = 0;
    let srv: http.Server;
    let port = 0;

    beforeAll(async () => {
      srv = http.createServer((_req, res) => {
        httpHits += 1;
        res.writeHead(200);
        res.end('{}');
      });
      await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
      port = (srv.address() as { port: number }).port;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    });

    const hostileCases: Array<{
      name: string;
      label: string;
      filename: string;
      expectedStatus: number;
      expectedCode?: string;
      buildPayload: (httpPort: number) => Buffer;
      assertZeroHttp?: boolean;
    }> = [
      {
        name: 'YAML billion-laughs alias bomb',
        label: 'hostile-alias',
        filename: 'spec.yaml',
        expectedStatus: 422,
        buildPayload: () =>
          Buffer.from(
            [
              'openapi: "3.0.0"',
              'info: { title: x, version: "1" }',
              'paths: {}',
              'x-a: &a ["lol","lol","lol","lol","lol","lol","lol","lol","lol"]',
              'x-b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]',
              'x-c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]',
              'x-d: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c]',
              'x-e: &e [*d,*d,*d,*d,*d,*d,*d,*d,*d]',
              'x-f: [*e,*e,*e,*e,*e,*e,*e,*e,*e]',
            ].join('\n'),
          ),
      },
      {
        name: '100,000-level depth bomb (iterative walk)',
        label: 'hostile-depth',
        filename: 'spec.json',
        expectedStatus: 422,
        buildPayload: () => Buffer.from('['.repeat(100_000) + '1' + ']'.repeat(100_000)),
      },
      {
        name: 'wide array (>10,000 items)',
        label: 'hostile-wide',
        filename: 'spec.json',
        expectedStatus: 422,
        expectedCode: 'SPEC_TOO_COMPLEX',
        buildPayload: () =>
          Buffer.from(
            JSON.stringify({
              openapi: '3.0.0',
              info: { title: 'Wide', version: '1' },
              paths: {},
              'x-wide': new Array(10_500).fill(1),
            }),
          ),
      },
      {
        name: '6 MB upload (413)',
        label: 'hostile-6mb',
        filename: 'spec.json',
        expectedStatus: 413,
        expectedCode: 'SPEC_TOO_LARGE',
        buildPayload: () => Buffer.alloc(6 * 1024 * 1024, 'a'),
      },
      {
        name: '__proto__ key in JSON',
        label: 'hostile-proto-json',
        filename: 'spec.json',
        expectedStatus: 422,
        expectedCode: 'SPEC_INVALID_STRUCTURE',
        buildPayload: () =>
          Buffer.from(
            '{"openapi":"3.0.0","info":{"title":"p","version":"1"},"paths":{},"__proto__":{"polluted":true}}',
          ),
      },
      {
        name: 'constructor.prototype key in YAML',
        label: 'hostile-ctor-yaml',
        filename: 'spec.yaml',
        expectedStatus: 422,
        expectedCode: 'SPEC_INVALID_STRUCTURE',
        buildPayload: () =>
          Buffer.from(
            'openapi: "3.0.0"\ninfo:\n  title: p\n  version: "1"\npaths: {}\nconstructor:\n  prototype:\n    polluted: true\n',
          ),
      },
      {
        name: 'http:// external $ref (0 HTTP requests recorded)',
        label: 'hostile-http-ref',
        filename: 'spec.json',
        expectedStatus: 422,
        expectedCode: 'SPEC_EXTERNAL_REF',
        assertZeroHttp: true,
        buildPayload: (httpPort) =>
          Buffer.from(
            JSON.stringify({
              openapi: '3.0.0',
              info: { title: 'ext', version: '1' },
              paths: {},
              components: { schemas: { X: { $ref: `http://127.0.0.1:${httpPort}/x` } } },
            }),
          ),
      },
      {
        name: 'file:///etc/passwd external $ref',
        label: 'hostile-file-ref',
        filename: 'spec.json',
        expectedStatus: 422,
        expectedCode: 'SPEC_EXTERNAL_REF',
        buildPayload: () =>
          Buffer.from(
            JSON.stringify({
              openapi: '3.0.0',
              info: { title: 'ext', version: '1' },
              paths: {},
              components: { schemas: { X: { $ref: 'file:///etc/passwd' } } },
            }),
          ),
      },
      {
        name: 'relative file $ref',
        label: 'hostile-rel-ref',
        filename: 'spec.json',
        expectedStatus: 422,
        expectedCode: 'SPEC_EXTERNAL_REF',
        buildPayload: () =>
          Buffer.from(
            JSON.stringify({
              openapi: '3.0.0',
              info: { title: 'ext', version: '1' },
              paths: {},
              components: { schemas: { X: { $ref: './other.yaml#/Foo' } } },
            }),
          ),
      },
      {
        name: 'remote $ref hidden inside nested schema (0 HTTP requests recorded)',
        label: 'hostile-nested-ref',
        filename: 'spec.json',
        expectedStatus: 422,
        expectedCode: 'SPEC_EXTERNAL_REF',
        assertZeroHttp: true,
        buildPayload: (httpPort) =>
          Buffer.from(
            JSON.stringify({
              openapi: '3.0.0',
              info: { title: 'ext', version: '1' },
              paths: {},
              components: {
                schemas: {
                  Outer: {
                    type: 'object',
                    properties: {
                      items: { type: 'array', items: { $ref: `http://127.0.0.1:${httpPort}/hidden` } },
                    },
                  },
                },
              },
            }),
          ),
      },
      {
        name: 'NUL byte (\\u0000)',
        label: 'hostile-nul',
        filename: 'spec.json',
        expectedStatus: 422,
        expectedCode: 'SPEC_INVALID_FORMAT',
        buildPayload: () =>
          Buffer.from('{"openapi":"3.0.0","info":{"title":"a\u0000b","version":"1"},"paths":{}}'),
      },
      {
        name: 'invalid UTF-8 bytes',
        label: 'hostile-utf8',
        filename: 'spec.json',
        expectedStatus: 422,
        expectedCode: 'SPEC_INVALID_FORMAT',
        buildPayload: () => Buffer.from([0xff, 0xfe, 0xfd]),
      },
      {
        name: 'binary file named .json',
        label: 'hostile-binary',
        filename: 'binary.json',
        expectedStatus: 422,
        expectedCode: 'SPEC_INVALID_FORMAT',
        buildPayload: () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe]),
      },
      {
        name: 'XML file named .json',
        label: 'hostile-xml',
        filename: 'spec.json',
        expectedStatus: 422,
        expectedCode: 'SPEC_INVALID_FORMAT',
        buildPayload: () => Buffer.from('<?xml version="1.0"?><!DOCTYPE foo><foo/>'),
      },
      {
        name: 'HTML payload',
        label: 'hostile-html',
        filename: 'spec.html',
        expectedStatus: 422,
        expectedCode: 'SPEC_INVALID_FORMAT',
        buildPayload: () => Buffer.from('<html><body>hi</body></html>'),
      },
      {
        name: 'YAML custom tag !!js/function',
        label: 'hostile-tag-js',
        filename: 'spec.yaml',
        expectedStatus: 422,
        expectedCode: 'SPEC_INVALID_FORMAT',
        buildPayload: () =>
          Buffer.from('openapi: "3.0.0"\ninfo:\n  title: !!js/function "function(){}"\n  version: "1"\npaths: {}\n'),
      },
      {
        name: 'YAML custom tag !!binary',
        label: 'hostile-tag-bin',
        filename: 'spec.yaml',
        expectedStatus: 422,
        expectedCode: 'SPEC_INVALID_FORMAT',
        buildPayload: () =>
          Buffer.from('openapi: "3.0.0"\ninfo:\n  title: !!binary "SGVsbG8="\n  version: "1"\npaths: {}\n'),
      },
      {
        name: 'YAML duplicate keys',
        label: 'hostile-dupkey',
        filename: 'spec.yaml',
        expectedStatus: 422,
        expectedCode: 'SPEC_INVALID_FORMAT',
        buildPayload: () =>
          Buffer.from('openapi: "3.0.0"\ninfo:\n  title: a\n  title: b\n  version: "1"\npaths: {}\n'),
      },
      {
        name: 'YAML merge keys (<<)',
        label: 'hostile-merge',
        filename: 'spec.yaml',
        expectedStatus: 422,
        expectedCode: 'SPEC_INVALID_FORMAT',
        buildPayload: () =>
          Buffer.from('base: &b\n  title: a\nopenapi: "3.0.0"\ninfo:\n  <<: *b\n  version: "1"\npaths: {}\n'),
      },
    ];

    it.each(hostileCases)('rejects $name', async (tc) => {
      const res = await request(app)
        .post(`/api/v1/projects/${projectAId}/specs`)
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .field('versionLabel', tc.label)
        .attach('file', tc.buildPayload(port), tc.filename);

      expect(res.status).toBe(tc.expectedStatus);
      if (tc.expectedCode) {
        expect(res.body.error.code).toBe(tc.expectedCode);
      }
      if (tc.assertZeroHttp) {
        expect(httpHits).toBe(0);
      }
    }, 15_000);
  });

  it('3. Rejects bad multipart requests (2 files, missing file, wrong field name, non-multipart)', async () => {
    const validBuf = readSpecFixture('petstore-3.0.json');

    const missingFile = await request(app)
      .post(`/api/v1/projects/${projectAId}/specs`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .field('versionLabel', 'v-missing');
    expect(missingFile.status).toBe(400);

    const wrongField = await request(app)
      .post(`/api/v1/projects/${projectAId}/specs`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .field('versionLabel', 'v-wrongfield')
      .attach('spec', validBuf, 'spec.json');
    expect(wrongField.status).toBe(400);

    const twoFiles = await request(app)
      .post(`/api/v1/projects/${projectAId}/specs`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .field('versionLabel', 'v-twofiles')
      .attach('file', validBuf, 'a.json')
      .attach('file', validBuf, 'b.json');
    expect(twoFiles.status).toBe(400);

    const nonMultipart = await request(app)
      .post(`/api/v1/projects/${projectAId}/specs`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ versionLabel: 'v-json' });
    expect(nonMultipart.status).toBe(415);
  });

  it('4. Worker timeout aborts slow parse while /health remains responsive', async () => {
    const shortTimeoutApp = createApp({
      env: testEnv,
      mailer,
      enableRateLimit: false,
      parserOptions: { timeoutMs: 20 },
    });

    const bigPaths: Record<string, unknown> = {};
    for (let i = 0; i < 4000; i++) {
      bigPaths[`/r${i}`] = {
        get: { responses: { '200': { description: 'ok' } } },
      };
    }
    const bigBuf = Buffer.from(
      JSON.stringify({
        openapi: '3.0.0',
        info: { title: 'Big', version: '1' },
        paths: bigPaths,
      }),
    );

    const uploadPromise = request(shortTimeoutApp)
      .post(`/api/v1/projects/${projectAId}/specs`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .field('versionLabel', 'v-timeout')
      .attach('file', bigBuf, 'big.json');

    const healthPromise = request(shortTimeoutApp).get('/health');
    const [upRes, healthRes] = await Promise.all([uploadPromise, healthPromise]);

    expect(healthRes.status).toBe(200);
    expect(upRes.status).toBe(422);
    expect(upRes.body.error.code).toBe('SPEC_PARSE_TIMEOUT');
  }, 20_000);

  it('5. Enforces ownership isolation (404), quotas, conflict (409), SQLi-as-data, soft-delete protections, and audit_log', async () => {
    const validBuf = readSpecFixture('petstore-3.0.json');

    // User B cannot list, read, upload to, or delete User A's project/specs (always 404)
    expect(
      (
        await request(app)
          .get(`/api/v1/projects/${projectAId}`)
          .set('Authorization', `Bearer ${userB.accessToken}`)
      ).status,
    ).toBe(404);

    expect(
      (
        await request(app)
          .get(`/api/v1/projects/${projectAId}/specs`)
          .set('Authorization', `Bearer ${userB.accessToken}`)
      ).status,
    ).toBe(404);

    expect(
      (
        await request(app)
          .post(`/api/v1/projects/${projectAId}/specs`)
          .set('Authorization', `Bearer ${userB.accessToken}`)
          .field('versionLabel', 'v-idor')
          .attach('file', validBuf, 'spec.json')
      ).status,
    ).toBe(404);

    expect(
      (
        await request(app)
          .delete(`/api/v1/projects/${projectAId}`)
          .set('Authorization', `Bearer ${userB.accessToken}`)
      ).status,
    ).toBe(404);

    // Duplicate project name (case-insensitive) -> 409
    const dupProj = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ name: 'petstore api' });
    expect(dupProj.status).toBe(409);
    expect(dupProj.body.error.code).toBe('PROJECT_NAME_CONFLICT');

    // SQLi string in name, description & versionLabel is stored purely as literal data
    const sqliName = "'; DROP TABLE projects;--";
    const sqliProj = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ name: sqliName, description: "' OR 1=1 --" });
    expect(sqliProj.status).toBe(201);
    expect(sqliProj.body.project.name).toBe(sqliName);

    const sqliLabel = 'v1.0_DROP-TABLE';
    const sqliSpec = await request(app)
      .post(`/api/v1/projects/${sqliProj.body.project.id}/specs`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .field('versionLabel', sqliLabel)
      .attach('file', validBuf, 'spec.json');
    expect(sqliSpec.status).toBe(201);
    expect(sqliSpec.body.spec.versionLabel).toBe(sqliLabel);

    // Project quota (MAX_PROJECTS_PER_USER = 3)
    const p3 = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ name: 'Project Three' });
    expect(p3.status).toBe(201);

    const p4 = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ name: 'Project Four' });
    expect(p4.status).toBe(409);
    expect(p4.body.error.code).toBe('PROJECT_QUOTA_EXCEEDED');

    // Delete projectA -> also soft-deletes its specs; owner cannot edit or un-delete soft-deleted project
    const delProj = await request(app)
      .delete(`/api/v1/projects/${projectAId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(delProj.status).toBe(204);

    const editDeleted = await request(app)
      .patch(`/api/v1/projects/${projectAId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ name: 'Resurrected' });
    expect(editDeleted.status).toBe(404);

    const undeleteAttempt = await request(app)
      .patch(`/api/v1/projects/${projectAId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ deletedAt: null });
    expect(undeleteAttempt.status).toBe(400);
    expect(undeleteAttempt.body.error.code).toBe('VALIDATION_ERROR');

    const auditRows = await withUserContext(userA.userId, (tx) =>
      tx.auditLog.findMany({
        where: { actorUserId: userA.userId },
        select: { eventType: true, metadata: true },
      }),
    );
    const events = auditRows.map((r) => r.eventType);
    expect(events).toContain('project.created');
    expect(events).toContain('project.deleted');
    expect(events).toContain('spec.uploaded');
    expect(events).toContain('spec.deleted');
    expect(JSON.stringify(auditRows)).not.toContain('Petstore 3.0');
  }, 30_000);
});
