import type { Express } from 'express';
import { requireAuth } from '../middleware/requireAuth';

export interface RegisteredRoute {
  method: string;
  path: string;
  protected: boolean;
}

interface RouterLayer {
  name?: string;
  path?: string;
  regexp?: RegExp;
  route?: {
    path: string | string[];
    methods: Record<string, boolean>;
    stack: Array<{ handle: unknown }>;
  };
  handle?: {
    stack?: RouterLayer[];
  } & ((...args: unknown[]) => unknown);
}

export const PUBLIC_ROUTE_ALLOWLIST: ReadonlyArray<{ method: string; path: string }> = [
  { method: 'GET', path: '/health' },
  { method: 'GET', path: '/ready' },
  { method: 'POST', path: '/api/v1/auth/register' },
  { method: 'POST', path: '/api/v1/auth/login' },
  { method: 'POST', path: '/api/v1/auth/refresh' },
  { method: 'POST', path: '/api/v1/auth/logout' },
  { method: 'POST', path: '/api/v1/auth/forgot-password' },
  { method: 'POST', path: '/api/v1/auth/reset-password' },
  { method: 'POST', path: '/api/v1/auth/verify-email' },
  { method: 'POST', path: '/api/v1/auth/resend-verification' },
];

const KNOWN_MOUNT_PREFIXES = [
  '/api/v1/projects',
  '/api/v1/auth',
  '/api/v1/admin',
  '/api/v1/example-resources',
  '/api/v1',
];

function extractMountPrefix(layer: RouterLayer): string {
  if (typeof layer.path === 'string') {
    return layer.path === '/' ? '' : layer.path;
  }
  const matchers = (
    layer as unknown as { matchers?: Array<(input: string) => { path: string } | false> }
  ).matchers;
  const matcher = matchers?.[0];
  if (typeof matcher === 'function') {
    // Root-mounted router (e.g., healthRouter mounted via app.use(router))
    const rootMatch = matcher('/');
    if (rootMatch && rootMatch.path === '/') {
      return '';
    }
    for (const candidate of KNOWN_MOUNT_PREFIXES) {
      const matched = matcher(candidate);
      if (matched && matched.path === candidate) {
        return candidate;
      }
    }
    // Parameterized sub-router mounted at /:projectId/specs
    const specsSubMatch = matcher('/00000000-0000-0000-0000-000000000000/specs');
    if (specsSubMatch && specsSubMatch.path === '/00000000-0000-0000-0000-000000000000/specs') {
      return '/:projectId/specs';
    }
    // Parameterized sub-router mounted at /:projectId/comparisons
    const comparisonsSubMatch = matcher('/00000000-0000-0000-0000-000000000000/comparisons');
    if (
      comparisonsSubMatch &&
      comparisonsSubMatch.path === '/00000000-0000-0000-0000-000000000000/comparisons'
    ) {
      return '/:projectId/comparisons';
    }
    throw new Error(
      'Unknown router mount prefix detected in routeRegistry; register it in KNOWN_MOUNT_PREFIXES',
    );
  }
  throw new Error('Unable to determine router mount prefix in routeRegistry');
}

function collectRoutes(
  stack: RouterLayer[],
  prefix: string,
  parentHandles: unknown[],
  out: RegisteredRoute[],
): void {
  const activeHandles = [...parentHandles];

  for (const layer of stack) {
    if (layer.route) {
      const routePaths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      const handlers = [...activeHandles, ...layer.route.stack.map((s) => s.handle)];
      const isProtected = handlers.includes(requireAuth);

      for (const p of routePaths) {
        const fullPath = `${prefix}${p === '/' ? '' : p}` || '/';
        for (const [method, enabled] of Object.entries(layer.route.methods)) {
          if (enabled) {
            out.push({
              method: method.toUpperCase(),
              path: fullPath,
              protected: isProtected,
            });
          }
        }
      }
    } else if (layer.handle && Array.isArray(layer.handle.stack)) {
      const mountPrefix = extractMountPrefix(layer);
      const nextPrefix = `${prefix}${mountPrefix}`;
      collectRoutes(layer.handle.stack, nextPrefix, activeHandles, out);
    } else if (layer.handle === requireAuth) {
      activeHandles.push(requireAuth);
    }
  }
}

export function listRegisteredRoutes(app: Express): RegisteredRoute[] {
  const router = (app as unknown as { router?: { stack?: RouterLayer[] } }).router;
  if (!router?.stack) return [];
  const routes: RegisteredRoute[] = [];
  collectRoutes(router.stack, '', [], routes);
  return routes;
}

export function assertAllRoutesProtected(
  app: Express,
  allowlist: ReadonlyArray<{ method: string; path: string }> = PUBLIC_ROUTE_ALLOWLIST,
): RegisteredRoute[] {
  const routes = listRegisteredRoutes(app);
  const unprotected = routes.filter(
    (r) =>
      !r.protected &&
      !allowlist.some((pub) => pub.method === r.method && pub.path === r.path),
  );

  if (unprotected.length > 0) {
    const details = unprotected.map((r) => `${r.method} ${r.path}`).join(', ');
    throw new Error(`Fail-closed route guard: unprotected routes detected: ${details}`);
  }

  return routes;
}
