import cors from 'cors';
import helmet from 'helmet';
import type { Express, RequestHandler } from 'express';
import { ForbiddenError } from '../lib/errors';

export interface SecurityOptions {
  corsOrigins: string[];
  trustProxy: number;
}

export function applySecurityMiddleware(app: Express, options: SecurityOptions): void {
  app.disable('x-powered-by');
  app.set('trust proxy', options.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );

  const allowlist = new Set(options.corsOrigins);

  const corsMiddleware: RequestHandler = cors({
    origin(origin, callback) {
      // Allow non-browser requests with no Origin header (curl, healthchecks, server-to-server)
      if (!origin) {
        callback(null, true);
        return;
      }
      if (allowlist.has(origin)) {
        callback(null, true);
        return;
      }
      callback(new ForbiddenError('Origin not allowed by CORS policy', 'CORS_FORBIDDEN'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-Requested-With'],
  });

  app.use(corsMiddleware);
}
