import { z } from 'zod';

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;

export function createPaginationSchema<T extends readonly [string, ...string[]]>(
  allowedSortFields: T,
  defaultSort: T[number] = allowedSortFields[0],
) {
  return z
    .object({
      limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
      offset: z.coerce.number().int().min(0).default(0),
      sortBy: z.enum(allowedSortFields).default(defaultSort),
      sortOrder: z.enum(['asc', 'desc']).default('desc'),
    })
    .strict();
}

export interface PaginatedResult<T> {
  items: T[];
  pagination: {
    limit: number;
    offset: number;
    total: number;
  };
}
