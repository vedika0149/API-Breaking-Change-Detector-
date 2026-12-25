import { z } from 'zod';
import { createPaginationSchema } from '../../lib/pagination';

export const listUsersQuerySchema = createPaginationSchema(
  ['createdAt', 'email', 'name'] as const,
  'createdAt',
).extend({
  status: z.enum(['active', 'disabled']).optional(),
  role: z.string().trim().min(1).max(32).optional(),
  search: z.string().trim().min(1).max(120).optional(),
});

export const updateUserStatusSchema = z
  .object({
    isActive: z.boolean(),
  })
  .strict();

export const updateUserRolesSchema = z
  .object({
    roles: z
      .array(z.string().trim().min(1).max(32))
      .min(1, 'At least one role is required')
      .max(10)
      .refine((arr) => new Set(arr).size === arr.length, 'Duplicate roles are not allowed'),
  })
  .strict();

export const listAuditLogQuerySchema = createPaginationSchema(
  ['createdAt', 'eventType'] as const,
  'createdAt',
).extend({
  eventType: z.string().trim().min(1).max(64).optional(),
  entityType: z.string().trim().min(1).max(64).optional(),
  actorUserId: z.string().uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
