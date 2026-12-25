import type { NextFunction, Request, Response } from 'express';
import { ForbiddenError } from '../lib/errors';

/**
 * CSRF defense for cookie-authenticated endpoints (/refresh, /logout):
 * 1. Validates `Origin` against the configured CORS allowlist.
 * 2. Requires custom header `X-Requested-With: api-break` (browsers cannot send
 *    custom headers cross-origin without a CORS preflight approved by our allowlist).
 * Combined with `SameSite=Strict` (in production), this provides defense-in-depth
 * against cross-site form submissions and cross-origin cookie-CSRF.
 */
export function createCsrfGuard(allowedOrigins: string[]) {
  const allowlist = new Set(allowedOrigins);

  return function csrfGuard(req: Request, _res: Response, next: NextFunction): void {
    const origin = req.header('origin');
    if (!origin || !allowlist.has(origin)) {
      next(new ForbiddenError('Invalid or missing Origin header', 'CSRF_ORIGIN_INVALID'));
      return;
    }

    const requestedWith = req.header('x-requested-with');
    if (requestedWith !== 'api-break') {
      next(
        new ForbiddenError(
          'Missing or invalid X-Requested-With header',
          'CSRF_HEADER_REQUIRED',
        ),
      );
      return;
    }

    next();
  };
}
