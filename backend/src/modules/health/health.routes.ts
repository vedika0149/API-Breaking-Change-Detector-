import { Router } from 'express';
import { ServiceUnavailableError } from '../../lib/errors';

export type DbHealthChecker = () => Promise<void>;

export function createHealthRouter(checkDb: DbHealthChecker): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/ready', async (_req, res, next) => {
    try {
      await checkDb();
      res.status(200).json({
        status: 'ready',
        database: 'ok',
        timestamp: new Date().toISOString(),
      });
    } catch {
      next(new ServiceUnavailableError('Database is not reachable', 'DB_UNAVAILABLE'));
    }
  });

  return router;
}
