import type { NextFunction, Request, Response } from 'express';
import { UnauthorizedError } from '../../lib/errors';
import { parseStrictSchema, parseUuidParam } from '../../lib/validation';
import {
  createProjectSchema,
  listProjectsQuerySchema,
  updateProjectSchema,
} from './projects.schemas';
import { ProjectsService } from './projects.service';

export class ProjectsController {
  private readonly service: ProjectsService;

  constructor(service: ProjectsService = new ProjectsService()) {
    this.service = service;
  }

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const body = parseStrictSchema(createProjectSchema, req.body);
      const project = await this.service.createProject(req.auth.userId, body);
      res.status(201).json({ project });
    } catch (err) {
      next(err);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const query = parseStrictSchema(listProjectsQuerySchema, req.query);
      const result = await this.service.listProjects(req.auth.userId, query);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  getOne = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      const project = await this.service.getProject(req.auth.userId, projectId);
      res.status(200).json({ project });
    } catch (err) {
      next(err);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      const body = parseStrictSchema(updateProjectSchema, req.body);
      const project = await this.service.updateProject(req.auth.userId, projectId, body);
      res.status(200).json({ project });
    } catch (err) {
      next(err);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) throw new UnauthorizedError();
      const projectId = parseUuidParam(req.params.projectId, 'projectId');
      await this.service.deleteProject(req.auth.userId, projectId);
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  };
}
