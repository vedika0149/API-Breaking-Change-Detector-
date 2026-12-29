import { z } from 'zod';
import { createPaginationSchema } from '../../lib/pagination';

export const createComparisonSchema = z
  .object({
    oldSpecId: z.string().uuid('oldSpecId must be a valid UUID'),
    newSpecId: z.string().uuid('newSpecId must be a valid UUID'),
  })
  .strict()
  .refine((d) => d.oldSpecId !== d.newSpecId, {
    message: 'oldSpecId and newSpecId must be different specifications',
    path: ['newSpecId'],
  });

export const listComparisonsQuerySchema = createPaginationSchema(
  ['createdAt', 'status'] as const,
  'createdAt',
).extend({
  status: z.enum(['pending', 'running', 'completed', 'failed']).optional(),
});

export const listChangesQuerySchema = createPaginationSchema(
  ['path', 'severity', 'changeType', 'createdAt'] as const,
  'path',
).extend({
  severity: z.enum(['critical', 'major', 'minor', 'info']).optional(),
  isBreaking: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  method: z
    .enum(['GET', 'PUT', 'POST', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH', 'TRACE', 'ALL'])
    .optional(),
  path: z.string().trim().min(1).max(512).optional(),
  pathPrefix: z.string().trim().min(1).max(512).optional(),
});
