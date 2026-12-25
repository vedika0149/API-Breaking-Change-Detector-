import { z } from 'zod';
import { BadRequestError } from './errors';

export const uuidSchema = z.string().uuid('Must be a valid UUID');

export function parseUuidParam(value: unknown, paramName = 'id'): string {
  const result = uuidSchema.safeParse(value);
  if (!result.success) {
    throw new BadRequestError(`Invalid ${paramName}: must be a valid UUID`, 'INVALID_UUID');
  }
  return result.data;
}

export function parseStrictSchema<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
      .join('; ');
    throw new BadRequestError(msg, 'VALIDATION_ERROR');
  }
  return parsed.data;
}
