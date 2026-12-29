import express, { Router } from 'express';
import type { Env } from '../../config/env';
import { requireAuth } from '../../middleware/requireAuth';
import { ProjectsRepository } from '../../repositories/projects.repository';
import { createComparisonsRouter } from '../comparison/comparison.routes';
import type { WorkerParseOptions } from '../specs/parser/specParser.service';
import { createSpecsRouter } from '../specs/specs.routes';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

export interface ProjectsRouterOptions {
  env: Env;
  enableRateLimit?: boolean;
  parserOptions?: WorkerParseOptions;
}

export function createProjectsRouter(options: ProjectsRouterOptions): Router {
  const router = Router();
  const service = new ProjectsService(new ProjectsRepository(), options.env);
  const controller = new ProjectsController(service);

  router.use(requireAuth);

  // Mount specs sub-router before express.json() so multipart uploads are handled by multer
  router.use(
    '/:projectId/specs',
    createSpecsRouter({
      env: options.env,
      enableRateLimit: options.enableRateLimit,
      parserOptions: options.parserOptions,
    }),
  );

  router.use('/:projectId/comparisons', createComparisonsRouter(options.env));

  router.use(express.json({ limit: '1mb' }));

  router.post('/', controller.create);
  router.get('/', controller.list);
  router.get('/:projectId', controller.getOne);
  router.patch('/:projectId', controller.update);
  router.delete('/:projectId', controller.remove);

  return router;
}
