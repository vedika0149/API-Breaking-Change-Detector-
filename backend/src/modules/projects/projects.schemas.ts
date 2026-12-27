import { z } from 'zod';
import { createPaginationSchema } from '../../lib/pagination';

// Reject ASCII control characters (0x00-0x1F, 0x7F)
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

const projectNameSchema = z
  .string()
  .trim()
  .min(1, 'Project name is required')
  .max(100, 'Project name must be at most 100 characters')
  .refine((s) => !CONTROL_CHARS_RE.test(s), 'Project name contains invalid control characters');

const projectDescriptionSchema = z
  .string()
  .trim()
  .max(1000, 'Description must be at most 1000 characters')
  .nullable()
  .optional();

export const createProjectSchema = z
  .object({
    name: projectNameSchema,
    description: projectDescriptionSchema,
  })
  .strict();

export const updateProjectSchema = z
  .object({
    name: projectNameSchema.optional(),
    description: projectDescriptionSchema,
  })
  .strict()
  .refine((d) => d.name !== undefined || d.description !== undefined, {
    message: 'At least one field (name or description) must be provided',
  });

export const listProjectsQuerySchema = createPaginationSchema(
  ['createdAt', 'updatedAt', 'name'] as const,
  'createdAt',
);
