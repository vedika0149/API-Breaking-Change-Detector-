import type { NextFunction, Request, Response } from 'express';
import { BadRequestError, UnauthorizedError } from '../../lib/errors';
import { parseStrictSchema, parseUuidParam } from '../../lib/validation';
import { listSpecsQuerySchema, uploadSpecFieldsSchema } from './specs.schemas';
import { SpecsService } from './specs.service';

export class SpecsController {
  private readonly service: SpecsService;

  constructor(service: SpecsService = new SpecsService()) {
    this.service = service;
  }

  upload = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      const fields = parseStrictSchema(uploadSpecFieldsSchema, req.body);

      if (!req.file) {
        throw new BadRequestError('Specification file is required in "file" field', 'FILE_REQUIRED');
      }

      const spec = await this.service.uploadSpec(
        req.auth.userId,
        projectId,
        fields.versionLabel,
        req.file.buffer,
      );

      res.status(201).json({ spec });
    } catch (err) {
      next(err);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      const query = parseStrictSchema(listSpecsQuerySchema, req.query);
      const result = await this.service.listSpecs(req.auth.userId, projectId, query);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  getOne = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      const specId = parseUuidParam(req.params.specId, 'specId');
      const spec = await this.service.getSpecMetadata(req.auth.userId, projectId, specId);
      res.status(200).json({ spec });
    } catch (err) {
      next(err);
    }
  };

  getContent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      const specId = parseUuidParam(req.params.specId, 'specId');
      const content = await this.service.getSpecContent(req.auth.userId, projectId, specId);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).json({ content });
    } catch (err) {
      next(err);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      const specId = parseUuidParam(req.params.specId, 'specId');
      await this.service.deleteSpec(req.auth.userId, projectId, specId);
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  };
}
