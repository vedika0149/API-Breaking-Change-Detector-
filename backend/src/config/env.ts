import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const httpUrlSchema = z
  .string()
  .min(1)
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Must be a valid http:// or https:// URL');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z
      .string()
      .min(1, 'DATABASE_URL is required')
      .refine(
        (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
        'DATABASE_URL must be a valid PostgreSQL connection string',
      ),
    CORS_ORIGINS: z
      .string()
      .min(1, 'CORS_ORIGINS is required')
      .transform((val) =>
        val
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .refine((origins) => origins.length > 0, 'CORS_ORIGINS must contain at least one origin')
      .refine(
        (origins) => !origins.includes('*'),
        'Wildcard "*" is prohibited in CORS_ORIGINS; list explicit origins',
      )
      .refine(
        (origins) =>
          origins.every((o) => {
            try {
              const parsed = new URL(o);
              return parsed.protocol === 'http:' || parsed.protocol === 'https:';
            } catch {
              return false;
            }
          }),
        'All CORS_ORIGINS entries must be valid http:// or https:// URLs',
      ),
    JWT_ACCESS_SECRET: z
      .string()
      .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters (256 bits)'),
    JWT_REFRESH_SECRET: z
      .string()
      .min(32, 'JWT_REFRESH_SECRET must be at least 32 characters (256 bits)'),
    JWT_ISSUER: z.string().min(1).default('api-break'),
    JWT_AUDIENCE: z.string().min(1).default('api-break-web'),
    BCRYPT_COST: z.coerce.number().int().min(12).max(16).default(12),
    COOKIE_SAMESITE: z.enum(['strict', 'lax']).default('strict'),
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === 'true')),
    FRONTEND_URL: httpUrlSchema.default('http://localhost:5173'),
    MAX_PROJECTS_PER_USER: z.coerce.number().int().min(1).max(1000).default(20),
    MAX_SPECS_PER_PROJECT: z.coerce.number().int().min(1).max(1000).default(50),
    MAX_COMPARISONS_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(30),
    MAX_ACTIVE_COMPARISONS_PER_USER: z.coerce.number().int().min(1).max(50).default(3),
    COMPARISON_WORKER_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(1000),
    COMPARISON_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
    COMPARISON_TIMEOUT_MS: z.coerce.number().int().min(50).max(120_000).default(30_000),
    COMPARISON_STALE_MS: z.coerce.number().int().min(100).max(600_000).default(60_000),
    COMPARISON_MAX_CHANGES: z.coerce.number().int().min(10).max(50_000).default(5000),
    COMPARISON_MAX_VISITED_NODES: z.coerce.number().int().min(100).max(2_000_000).default(500_000),
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(1),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  })
  .refine((data) => data.JWT_ACCESS_SECRET !== data.JWT_REFRESH_SECRET, {
    message: 'JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be distinct',
    path: ['JWT_REFRESH_SECRET'],
  })
  .transform((data) => ({
    ...data,
    COOKIE_SECURE: data.COOKIE_SECURE ?? data.NODE_ENV === 'production',
  }));

export type Env = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${formatted}`);
  }
  return result.data;
}

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}
