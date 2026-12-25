import cookieParser from 'cookie-parser';
import express, { type Express, type Router } from 'express';
import pinoHttp from 'pino-http';
import { getEnv, type Env } from './config/env';
import { checkDatabaseHealth } from './db/prisma';
import { logger } from './lib/logger';
import { defaultJsonBodyParser } from './middleware/bodyLimits';
import { errorHandler } from './middleware/errorHandler';
import { notFoundHandler } from './middleware/notFound';
import { globalRateLimiter } from './middleware/rateLimit';
import { requestIdMiddleware } from './middleware/requestId';
import { applySecurityMiddleware } from './middleware/security';
import { createAdminRouter } from './modules/admin/admin.routes';
import { createAuthRouter } from './modules/auth/auth.routes';
import type { Mailer } from './modules/auth/mailer/mailer.interface';
import { createExampleResourceRouter } from './modules/example-resource/exampleResource.routes';
import { createHealthRouter, type DbHealthChecker } from './modules/health/health.routes';

export interface CreateAppOptions {
  env?: Env;
  checkDb?: DbHealthChecker;
  mailer?: Mailer;
  specUploadRouter?: Router;
  extraRouter?: Router;
  enableRateLimit?: boolean;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const env = options.env ?? getEnv();
  const checkDb = options.checkDb ?? checkDatabaseHealth;

  const app = express();

  app.use(requestIdMiddleware);
  applySecurityMiddleware(app, {
    corsOrigins: env.CORS_ORIGINS,
    trustProxy: env.TRUST_PROXY,
  });

  app.use(
    pinoHttp({
      logger,
      customProps: (req) => ({ requestId: req.requestId }),
    }),
  );

  app.use(cookieParser());

  if (options.enableRateLimit !== false) {
    app.use(globalRateLimiter);
  }

  app.use(
    '/api/v1/auth',
    createAuthRouter({
      env,
      mailer: options.mailer,
      enableRateLimit: options.enableRateLimit,
    }),
  );

  app.use(
    '/api/v1/admin',
    createAdminRouter({
      enableRateLimit: options.enableRateLimit,
    }),
  );

  app.use('/api/v1/example-resources', createExampleResourceRouter());

  if (options.specUploadRouter) {
    app.use(options.specUploadRouter);
  }

  app.use(defaultJsonBodyParser);

  app.use(createHealthRouter(checkDb));

  if (options.extraRouter) {
    app.use(options.extraRouter);
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
