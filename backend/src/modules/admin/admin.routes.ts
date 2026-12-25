import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { requireAuth } from '../../middleware/requireAuth';
import { requireRole } from '../../middleware/requireRole';
import { AdminController } from './admin.controller';

export interface AdminRouterOptions {
  enableRateLimit?: boolean;
}

export function createAdminRouter(options: AdminRouterOptions = {}): Router {
  const router = Router();
  const controller = new AdminController();

  // Stricter rate limit on admin endpoints (30 req / 15 min / IP)
  if (options.enableRateLimit !== false) {
    router.use(
      rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 30,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        handler: (req, res) => {
          res.status(429).json({
            error: {
              code: 'RATE_LIMITED',
              message: 'Too many admin requests, please try again later.',
              requestId: req.requestId ?? null,
            },
          });
        },
      }),
    );
  }

  router.use(express.json({ limit: '16kb' }));
  router.use(requireAuth, requireRole('admin'));

  router.get('/users', controller.listUsers);
  router.get('/users/:id', controller.getUserDetail);
  router.patch('/users/:id/status', controller.updateUserStatus);
  router.put('/users/:id/roles', controller.updateUserRoles);
  router.post('/users/:id/revoke-sessions', controller.revokeUserSessions);
  router.get('/audit-log', controller.listAuditLogs);

  return router;
}
