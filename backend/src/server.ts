import { createApp } from './app';
import { getEnv } from './config/env';
import { disconnectPrisma } from './db/prisma';
import { logger } from './lib/logger';
import { ComparisonJobWorker } from './modules/comparison/worker/comparisonJob.service';

function startServer(): void {
  const env = getEnv();
  const app = createApp({ env });
  const comparisonWorker = new ComparisonJobWorker(env);

  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'API BREAK backend listening');
    comparisonWorker.start();
  });

  let shuttingDown = false;

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');

    server.close(async (closeErr) => {
      if (closeErr) {
        logger.error({ err: closeErr }, 'Error closing HTTP server');
        process.exit(1);
      }
      try {
        await comparisonWorker.stop();
        await disconnectPrisma();
        logger.info('Prisma disconnected cleanly');
        process.exit(0);
      } catch (dbErr) {
        logger.error({ err: dbErr }, 'Error disconnecting Prisma');
        process.exit(1);
      }
    });

    // Force exit if connections hang beyond 10 seconds
    setTimeout(() => {
      logger.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer();
