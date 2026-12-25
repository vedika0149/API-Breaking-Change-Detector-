import { logger } from '../../../lib/logger';
import type { Mailer, MailMessage } from './mailer.interface';

/**
 * Development/Test mailer. Logs delivery metadata ONLY (never logs tokens or
 * verification/reset URLs) to comply with the no-tokens-in-logs rule.
 */
export class ConsoleMailer implements Mailer {
  public readonly sentMessages: MailMessage[] = [];

  async send(message: MailMessage): Promise<void> {
    this.sentMessages.push(message);
    logger.info({ to: message.to, subject: message.subject }, 'Email dispatched (ConsoleMailer)');
  }
}
