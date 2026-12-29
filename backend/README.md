# API BREAK — Backend

Secure Node.js 22 + Express + TypeScript + Prisma ORM backend for **API BREAK**.

---

## 1. Runtime & Database Requirements

- **Node.js:** `22.x`
- **PostgreSQL:** **Major version `19`** (`19.x`) in development, CI, and production (must match across all environments).

### Local Setup

```bash
cd backend
cp .env.example .env
# Fill in DATABASE_URL, MIGRATION_DATABASE_URL, CORS_ORIGINS, JWT_ACCESS_SECRET, JWT_REFRESH_SECRET

npm ci
npx prisma generate
npx prisma migrate deploy
npm run dev
```

---

## 2. Environment Variables

| Variable | Required | Description |
| :--- | :---: | :--- |
| `NODE_ENV` | Yes | `development`, `test`, or `production` |
| `PORT` | No | HTTP listen port (default `4000`) |
| `DATABASE_URL` | Yes | PostgreSQL connection string (`app_rw` role; TLS enforced in `production`) |
| `MIGRATION_DATABASE_URL` | Migrations | PostgreSQL connection string (`migration_owner` role) |
| `CORS_ORIGINS` | Yes | Comma-separated allowlist of `http://` or `https://` origins (`*` prohibited) |
| `JWT_ACCESS_SECRET` | Yes | Access token signing secret (≥ 32 characters) |
| `JWT_REFRESH_SECRET` | Yes | Refresh token signing secret (≥ 32 characters, must differ from `JWT_ACCESS_SECRET`) |
| `MAX_PROJECTS_PER_USER` | No | Active projects quota per user (default `20`) |
| `MAX_SPECS_PER_PROJECT` | No | Active specs quota per project (default `50`) |
| `MAX_COMPARISONS_PER_HOUR` | No | Hourly comparison quota per user (default `30`) |
| `MAX_ACTIVE_COMPARISONS_PER_USER` | No | Concurrent active comparisons per user (default `3`) |
| `COMPARISON_TIMEOUT_MS` | No | Hard worker timeout per comparison (default `30000`) |
| `TRUST_PROXY` | No | Proxy hop count (default `1` for Render) |
| `LOG_LEVEL` | No | `fatal`, `error`, `warn`, `info`, `debug`, `trace` (default `info`) |

---

## 3. Commands

| Script | Purpose |
| :--- | :--- |
| `npm run dev` | Start dev server with `tsx watch` |
| `npm run build` | Compile strict TypeScript to `dist/` |
| `npm start` | Run compiled production server (`node dist/server.js`) |
| `npm run typecheck` | Run `tsc --noEmit` |
| `npm run lint` | Run ESLint with `eslint-plugin-security` |
| `npm test` | Run Vitest + Supertest suite |
| `npm run prisma:validate` | Validate `prisma/schema.prisma` |
| `npm run prisma:generate` | Generate Prisma Client |
| `npm run prisma:deploy` | Apply migrations via `prisma migrate deploy` |

### Render Deployment Build Command

Because `prisma` CLI is in `devDependencies` (keeping the production `Dockerfile` runner stage free of dev-CLI tools via `npm ci --omit=dev`), configure Render's build command to install dev dependencies for migration generation/deployment:

```bash
npm ci --include=dev && npx prisma generate && npx prisma migrate deploy && npm run build
```

---

## 4. Added Dependencies & Justification

- `pino` / `pino-http`: High-throughput structured JSON logging with built-in secret redaction.
- `express-rate-limit`: Global and per-route brute-force / DoS rate limiting.
- `pg` / `@prisma/adapter-pg`: Required by Prisma 7 driver-adapter architecture for PostgreSQL pooling (`max: 10` for ~100 users) and production TLS enforcement.
- `typescript`, `tsx`, `@types/*`: Strict TypeScript compilation and local dev execution.
- `vitest`, `supertest`: Fast unit and HTTP integration testing.
- `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-plugin-security`, `prettier`: Static security linting and code formatting.
