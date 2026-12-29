import express, { Router } from 'express';
import type { Env } from '../../config/env';
import { requireAuth } from '../../middleware/requireAuth';
import { ComparisonsRepository } from '../../repositories/comparisons.repository';
import { SpecsRepository } from '../../repositories/specs.repository';
import { ComparisonController } from './comparison.controller';
import { ComparisonService } from './comparison.service';

export function createComparisonsRouter(env: Env): Router {
  const router = Router({ mergeParams: true });
  const service = new ComparisonService(
    new ComparisonsRepository(),
    new SpecsRepository(),
    env,
  );
  const controller = new ComparisonController(service);

  router.use(express.json({ limit: '1mb' }));
  router.use(requireAuth);

  router.post('/', controller.create);
  router.get('/', controller.list);
  router.get('/:comparisonId', controller.getOne);
  router.get('/:comparisonId/changes', controller.listChanges);

  return router;
}
