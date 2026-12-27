import { z } from 'zod';
import { createPaginationSchema } from '../../lib/pagination';

export const uploadSpecFieldsSchema = z
  .object({
    versionLabel: z
      .string()
      .trim()
      .min(1, 'versionLabel is required')
      .max(64, 'versionLabel must be at most 64 characters')
      .regex(
        /^[A-Za-z0-9._-]+$/,
        'versionLabel may only contain letters, digits, dots, underscores, and hyphens',
      ),
  })
  .strict();

export const listSpecsQuerySchema = createPaginationSchema(
  ['createdAt', 'versionLabel'] as const,
  'createdAt',
);
