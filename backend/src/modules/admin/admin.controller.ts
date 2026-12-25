import type { NextFunction, Request, Response } from 'express';
import { UnauthorizedError } from '../../lib/errors';
import { parseStrictSchema, parseUuidParam } from '../../lib/validation';
import {
  listAuditLogQuerySchema,
  listUsersQuerySchema,
  updateUserRolesSchema,
  updateUserStatusSchema,
} from './admin.schemas';
import { AdminService } from './admin.service';

export class AdminController {
  private readonly service: AdminService;

  constructor(service: AdminService = new AdminService()) {
    this.service = service;
  }

  listUsers = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const query = parseStrictSchema(listUsersQuerySchema, req.query);
      const result = await this.service.listUsers(req.auth.userId, query);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  getUserDetail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const targetId = parseUuidParam(req.params.id);
      const user = await this.service.getUserDetail(req.auth.userId, targetId);
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  };

  updateUserStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const targetId = parseUuidParam(req.params.id);
      const body = parseStrictSchema(updateUserStatusSchema, req.body);
      const user = await this.service.updateUserStatus(req.auth.userId, targetId, body.isActive);
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  };

  updateUserRoles = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const targetId = parseUuidParam(req.params.id);
      const body = parseStrictSchema(updateUserRolesSchema, req.body);
      const user = await this.service.updateUserRoles(req.auth.userId, targetId, body.roles);
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  };

  revokeUserSessions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const targetId = parseUuidParam(req.params.id);
      const revokedCount = await this.service.revokeUserSessions(req.auth.userId, targetId);
      res.status(200).json({ message: 'User sessions revoked.', revokedCount });
    } catch (err) {
      next(err);
    }
  };

  listAuditLogs = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const query = parseStrictSchema(listAuditLogQuerySchema, req.query);
      const result = await this.service.listAuditLogs(req.auth.userId, query);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}
