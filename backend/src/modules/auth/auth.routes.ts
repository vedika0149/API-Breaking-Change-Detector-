import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Env } from '../../config/env';
import { createCsrfGuard } from '../../middleware/csrf';
import { requireAuth } from '../../middleware/requireAuth';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { ConsoleMailer } from './mailer/console.mailer';
import type { Mailer } from './mailer/mailer.interface';

export interface AuthRouterOptions {
  env: Env;
  mailer?: Mailer;
  enableRateLimit?: boolean;
}

function makeLimiter(windowMs: number, limit: number) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests, please try again later.',
          requestId: req.requestId ?? null,
        },
      });
    },
  });
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const router = Router();
  const mailer = options.mailer ?? new ConsoleMailer();
  const service = new AuthService(mailer, options.env);
  const controller = new AuthController(service, options.env);
  const csrfGuard = createCsrfGuard(options.env.CORS_ORIGINS);

  // Strict small body limit (16 KB) on all auth endpoints
  router.use(express.json({ limit: '16kb' }));

  const useLimits = options.enableRateLimit !== false;
  const noop = (_req: express.Request, _res: express.Response, next: express.NextFunction) => next();

  const loginLimiter = useLimits ? makeLimiter(15 * 60 * 1000, 10) : noop;
  const registerLimiter = useLimits ? makeLimiter(60 * 60 * 1000, 5) : noop;
  const emailLimiter = useLimits ? makeLimiter(60 * 60 * 1000, 5) : noop;
  const refreshLimiter = useLimits ? makeLimiter(15 * 60 * 1000, 60) : noop;

  router.post('/register', registerLimiter, controller.register);
  router.post('/verify-email', controller.verifyEmail);
  router.post('/resend-verification', emailLimiter, controller.resendVerification);
  router.post('/login', loginLimiter, controller.login);
  router.post('/refresh', refreshLimiter, csrfGuard, controller.refresh);
  router.post('/logout', csrfGuard, controller.logout);
  router.post('/logout-all', requireAuth, controller.logoutAll);
  router.post('/forgot-password', emailLimiter, controller.forgotPassword);
  router.post('/reset-password', controller.resetPassword);
  router.post('/change-password', requireAuth, controller.changePassword);
  router.get('/me', requireAuth, controller.me);

  return router;
}
