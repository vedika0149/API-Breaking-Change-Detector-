import { disconnectPrisma } from '../db/prisma';
import { logger } from '../lib/logger';
import { cleanupExpiredAuthRecords } from '../modules/auth/auth.cleanup';

export { cleanupExpiredAuthRecords };

if (require.main === module) {
  cleanupExpiredAuthRecords()
    .then((res) => {
      logger.info(res, 'Auth cleanup completed');
      return disconnectPrisma();
    })
    .then(() => process.exit(0))
    .catch((err) => {
      logger.error({ err }, 'Auth cleanup failed');
      process.exit(1);
    });
}
