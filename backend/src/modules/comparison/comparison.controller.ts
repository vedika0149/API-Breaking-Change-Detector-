import type { NextFunction, Request, Response } from 'express';
import { UnauthorizedError } from '../../lib/errors';
import { parseStrictSchema, parseUuidParam } from '../../lib/validation';
import {
  createComparisonSchema,
  listChangesQuerySchema,
  listComparisonsQuerySchema,
} from './comparison.schemas';
import { ComparisonService } from './comparison.service';

export class ComparisonController {
  private readonly service: ComparisonService;

  constructor(service: ComparisonService = new ComparisonService()) {
    this.service = service;
  }

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      const body = parseStrictSchema(createComparisonSchema, req.body);
      const result = await this.service.createComparison(req.auth.userId, projectId, body);
      res.status(202).json({ id: result.id, status: result.status });
    } catch (err) {
      next(err);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      const query = parseStrictSchema(listComparisonsQuerySchema, req.query);
      const result = await this.service.listComparisons(req.auth.userId, projectId, query);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  getOne = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      const comparisonId = parseUuidParam(req.params.comparisonId, 'comparisonId');
      const comparison = await this.service.getComparison(
        req.auth.userId,
        projectId,
        comparisonId,
      );
      res.status(200).json({ comparison });
    } catch (err) {
      next(err);
    }
  };

  listChanges = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      const comparisonId = parseUuidParam(req.params.comparisonId, 'comparisonId');
      const query = parseStrictSchema(listChangesQuerySchema, req.query);
      const result = await this.service.listChanges(
        req.auth.userId,
        projectId,
        comparisonId,
        query,
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}
