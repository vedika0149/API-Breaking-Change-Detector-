import { disconnectPrisma, withPublicAuthRlsContext } from '../db/prisma';
import { logger } from '../lib/logger';

/**
 * Deletes expired sessions and expired/used verification & reset tokens
 * older than `retentionDays` (default 30 days). Run via cron or Render scheduled job.
 */
export async function cleanupExpiredAuthRecords(retentionDays = 30): Promise<{
  sessionsDeleted: number;
  resetTokensDeleted: number;
  verificationTokensDeleted: number;
}> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

  return withPublicAuthRlsContext(async (tx) => {
    const sessions = await tx.session.deleteMany({
      where: { expiresAt: { lt: cutoff } },
    });
    const resets = await tx.passwordResetToken.deleteMany({
      where: { expiresAt: { lt: cutoff } },
    });
    const verifications = await tx.emailVerificationToken.deleteMany({
      where: { expiresAt: { lt: cutoff } },
    });

    return {
      sessionsDeleted: sessions.count,
      resetTokensDeleted: resets.count,
      verificationTokensDeleted: verifications.count,
    };
  });
}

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
