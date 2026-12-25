import { Router } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { parseEnv, type Env } from '../src/config/env';
import { specUploadJsonBodyParser } from '../src/middleware/bodyLimits';

const validEnv: Env = {
  NODE_ENV: 'production',
  PORT: 4000,
  DATABASE_URL: 'postgresql://app_rw:secret@localhost:5432/apibreak',
  CORS_ORIGINS: ['https://app.apibreak.dev', 'http://localhost:5173'],
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  JWT_ISSUER: 'api-break',
  JWT_AUDIENCE: 'api-break-web',
  BCRYPT_COST: 12,
  COOKIE_SAMESITE: 'strict',
  COOKIE_SECURE: true,
  FRONTEND_URL: 'https://app.apibreak.dev',
  TRUST_PROXY: 1,
  LOG_LEVEL: 'info',
};

describe('Phase 1 Foundation Acceptance Tests', () => {
  it('3. fails fast with a clear message when required env vars are missing or invalid', () => {
    expect(() => parseEnv({ NODE_ENV: 'production' })).toThrowError(
      /Invalid environment configuration/,
    );
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://app_rw:pass@localhost:5432/db',
        CORS_ORIGINS: '*',
        JWT_ACCESS_SECRET: 'short',
        JWT_REFRESH_SECRET: 'short',
      }),
    ).toThrowError(/Wildcard "\*" is prohibited/);
  });

  it('4a. GET /health returns 200', async () => {
    const app = createApp({ env: validEnv, checkDb: async () => {} });
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.headers['x-request-id']).toBeDefined();
  });

  it('4b. GET /ready returns 503 when the DB is unreachable, and 200 when reachable', async () => {
    const failingApp = createApp({
      env: validEnv,
      checkDb: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    const failRes = await request(failingApp).get('/ready');
    expect(failRes.status).toBe(503);
    expect(failRes.body.error.code).toBe('DB_UNAVAILABLE');

    const okApp = createApp({ env: validEnv, checkDb: async () => {} });
    const okRes = await request(okApp).get('/ready');
    expect(okRes.status).toBe(200);
    expect(okRes.body.status).toBe('ready');
  });

  it('5a. Unknown route returns uniform 404 JSON', async () => {
    const app = createApp({ env: validEnv, checkDb: async () => {} });
    const res = await request(app).get('/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found: GET /does-not-exist',
        requestId: expect.any(String),
      },
    });
  });

  it('5b. Thrown errors return 500 with no stack trace or SQL details when NODE_ENV=production', async () => {
    const extraRouter = Router();
    extraRouter.get('/boom', () => {
      throw new Error('SELECT * FROM users failed: secret SQL syntax error');
    });

    const app = createApp({
      env: { ...validEnv, NODE_ENV: 'production' },
      checkDb: async () => {},
      extraRouter,
    });

    const res = await request(app).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(res.body.error.message).toBe('An unexpected internal error occurred');
    expect(JSON.stringify(res.body)).not.toContain('SELECT * FROM users');
    expect(JSON.stringify(res.body)).not.toContain('stack');
  });

  it('6. Responses include helmet security headers and x-powered-by is absent', async () => {
    const app = createApp({ env: validEnv, checkDb: async () => {} });
    const res = await request(app).get('/health');

    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('7. A request from a non-allowlisted origin is rejected by CORS, while allowlisted origin succeeds', async () => {
    const app = createApp({ env: validEnv, checkDb: async () => {} });

    const rejected = await request(app).get('/health').set('Origin', 'https://evil.example.com');
    expect(rejected.status).toBe(403);
    expect(rejected.body.error.code).toBe('CORS_FORBIDDEN');

    const allowed = await request(app).get('/health').set('Origin', 'https://app.apibreak.dev');
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('https://app.apibreak.dev');
  });

  it('8. A 2 MB JSON body to a normal route is rejected with 413', async () => {
    const extraRouter = Router();
    extraRouter.post('/echo', (req, res) => {
      res.status(200).json({ received: Boolean(req.body) });
    });

    const app = createApp({ env: validEnv, checkDb: async () => {}, extraRouter });
    const twoMbPayload = { data: 'x'.repeat(2 * 1024 * 1024) };

    const res = await request(app).post('/echo').send(twoMbPayload);
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('9. specUploadJsonBodyParser allows a 2 MB JSON body and rejects >5 MB with 413', async () => {
    const specUploadRouter = Router();
    specUploadRouter.post('/spec-upload', specUploadJsonBodyParser, (req, res) => {
      res.status(200).json({ size: JSON.stringify(req.body).length });
    });

    const app = createApp({ env: validEnv, checkDb: async () => {}, specUploadRouter });

    const twoMbPayload = { openapi: '3.0.0', data: 'x'.repeat(2 * 1024 * 1024) };
    const okRes = await request(app).post('/spec-upload').send(twoMbPayload);
    expect(okRes.status).toBe(200);

    const sixMbPayload = { openapi: '3.0.0', data: 'x'.repeat(6 * 1024 * 1024) };
    const failRes = await request(app).post('/spec-upload').send(sixMbPayload);
    expect(failRes.status).toBe(413);
    expect(failRes.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});
