import express, { Router } from 'express';
import { z } from 'zod';
import { createPaginationSchema } from '../../lib/pagination';
import { parseStrictSchema, parseUuidParam } from '../../lib/validation';
import { requireAuth } from '../../middleware/requireAuth';
import { EXAMPLE_SORT_FIELDS, ExampleResourceRepository } from './exampleResource.repository';

const createBodySchema = z.object({ name: z.string().trim().min(1).max(120) }).strict();
const listQuerySchema = createPaginationSchema(EXAMPLE_SORT_FIELDS, 'createdAt');

export function createExampleResourceRouter(
  repo: ExampleResourceRepository = new ExampleResourceRepository(),
): Router {
  const router = Router();
  router.use(express.json({ limit: '1mb' }));
  router.use(requireAuth);

  router.get('/', async (req, res, next) => {
    try {
      const query = parseStrictSchema(listQuerySchema, req.query);
      const result = await repo.listForOwner({ ownerId: req.auth!.userId }, query);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const body = parseStrictSchema(createBodySchema, req.body);
      const item = await repo.createForOwner({ ownerId: req.auth!.userId }, body.name);
      res.status(201).json({ item });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const id = parseUuidParam(req.params.id);
      const item = await repo.findForOwnerOrThrow({ ownerId: req.auth!.userId }, id);
      res.status(200).json({ item });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', async (req, res, next) => {
    try {
      const id = parseUuidParam(req.params.id);
      const body = parseStrictSchema(createBodySchema, req.body);
      const item = await repo.updateForOwnerOrThrow({ ownerId: req.auth!.userId }, id, body.name);
      res.status(200).json({ item });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      const id = parseUuidParam(req.params.id);
      await repo.deleteForOwnerOrThrow({ ownerId: req.auth!.userId }, id);
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  });

  return router;
}
