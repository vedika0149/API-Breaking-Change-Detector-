import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import type { Env } from '../../config/env';
import { BadRequestError, UnauthorizedError } from '../../lib/errors';
import { REFRESH_TOKEN_TTL_DAYS } from './token.service';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from './auth.schemas';
import type { AuthService, RequestMeta } from './auth.service';

export const REFRESH_COOKIE_NAME = 'apibreak_refresh';

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
    throw new BadRequestError(msg, 'VALIDATION_ERROR');
  }
  return parsed.data;
}

function getRequestMeta(req: Request): RequestMeta {
  return {
    ipAddress: req.ip ?? '0.0.0.0',
    userAgent: req.header('user-agent') ?? null,
  };
}

export class AuthController {
  private readonly service: AuthService;
  private readonly env: Env;

  constructor(service: AuthService, env: Env) {
    this.service = service;
    this.env = env;
  }

  private setRefreshCookie(res: Response, token: string): void {
    res.cookie(REFRESH_COOKIE_NAME, token, {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: this.env.COOKIE_SAMESITE,
      path: '/api/v1/auth',
      maxAge: REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    });
  }

  private clearRefreshCookie(res: Response): void {
    res.clearCookie(REFRESH_COOKIE_NAME, {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: this.env.COOKIE_SAMESITE,
      path: '/api/v1/auth',
    });
  }

  register = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseBody(registerSchema, req.body);
      const user = await this.service.register(body, getRequestMeta(req));
      res.status(201).json({
        message: 'Registration successful. Please verify your email.',
        user,
      });
    } catch (err) {
      next(err);
    }
  };

  verifyEmail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseBody(verifyEmailSchema, req.body);
      await this.service.verifyEmail(body.token, getRequestMeta(req));
      res.status(200).json({ message: 'Email verified successfully.' });
    } catch (err) {
      next(err);
    }
  };

  resendVerification = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseBody(resendVerificationSchema, req.body);
      await this.service.resendVerification(body.email, getRequestMeta(req));
      res.status(202).json({
        message: 'If an unverified account exists for that email, a verification link has been sent.',
      });
    } catch (err) {
      next(err);
    }
  };

  login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseBody(loginSchema, req.body);
      const result = await this.service.login(body, getRequestMeta(req));
      this.setRefreshCookie(res, result.refreshToken);
      res.status(200).json({
        accessToken: result.accessToken,
        user: result.user,
      });
    } catch (err) {
      next(err);
    }
  };

  refresh = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawToken =
        typeof req.cookies?.apibreak_refresh === 'string' ? req.cookies.apibreak_refresh : undefined;
      if (!rawToken) {
        throw new UnauthorizedError('Missing refresh cookie', 'MISSING_REFRESH_TOKEN');
      }

      try {
        const rotated = await this.service.refresh(rawToken, getRequestMeta(req));
        this.setRefreshCookie(res, rotated.refreshToken);
        res.status(200).json({ accessToken: rotated.accessToken });
      } catch (err) {
        this.clearRefreshCookie(res);
        throw err;
      }
    } catch (err) {
      next(err);
    }
  };

  logout = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawToken =
        typeof req.cookies?.apibreak_refresh === 'string' ? req.cookies.apibreak_refresh : undefined;
      await this.service.logout(rawToken, getRequestMeta(req));
      this.clearRefreshCookie(res);
      res.status(200).json({ message: 'Logged out successfully.' });
    } catch (err) {
      next(err);
    }
  };

  logoutAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const revokedCount = await this.service.logoutAll(req.auth.userId, getRequestMeta(req));
      this.clearRefreshCookie(res);
      res.status(200).json({ message: 'All sessions revoked.', revokedCount });
    } catch (err) {
      next(err);
    }
  };

  forgotPassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseBody(forgotPasswordSchema, req.body);
      await this.service.forgotPassword(body.email, getRequestMeta(req));
      res.status(202).json({
        message: 'If an account exists for that email, a password reset link has been sent.',
      });
    } catch (err) {
      next(err);
    }
  };

  resetPassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseBody(resetPasswordSchema, req.body);
      await this.service.resetPassword(body, getRequestMeta(req));
      this.clearRefreshCookie(res);
      res.status(200).json({ message: 'Password reset successfully.' });
    } catch (err) {
      next(err);
    }
  };

  changePassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const body = parseBody(changePasswordSchema, req.body);
      await this.service.changePassword(req.auth.userId, body, getRequestMeta(req));
      this.clearRefreshCookie(res);
      res.status(200).json({ message: 'Password changed successfully.' });
    } catch (err) {
      next(err);
    }
  };

  me = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const user = await this.service.getMe(req.auth.userId);
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  };
}
