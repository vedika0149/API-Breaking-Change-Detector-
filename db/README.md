# Database Setup, Prisma Migrate & Operations

## 1. PostgreSQL Version & Canonical Migration System

- **PostgreSQL Major Version:** **PostgreSQL 19** (`19.x`, verified locally on `19.0`). Development, CI, and production MUST run the same PostgreSQL major version (`19.x`) to prevent planner, `pg_dump`/`pg_restore`, or SQL syntax drift.
- **Canonical Migration Location:** `backend/prisma/migrations/` (managed via **Prisma Migrate** with `prisma@7.10.1` and `@prisma/client@7.10.1`).

Configuration is loaded from `backend/prisma.config.js`, which reads `MIGRATION_DATABASE_URL` (or `DATABASE_URL`) from environment variables.

---

## 2. Migration Order & Commands

1. `backend/prisma/migrations/202612240001_init_api_break/migration.sql` — Creates roles (`migration_owner`, `app_rw`, `app_ro`, `github_worker`), all 11 API BREAK tables, `CHECK` constraints, partial/expression unique indexes, composite foreign keys, performance indexes, and `updated_at` triggers.
2. `backend/prisma/migrations/202612240002_rls_and_audit/migration.sql` — Grants least-privilege table/column permissions, enables and forces Row-Level Security (`FORCE ROW LEVEL SECURITY`), and enforces append-only `audit_log` triggers.

```bash
cd backend

# Validate Prisma schema and generate Prisma Client
npx prisma validate
npx prisma generate

# Deploy migrations to a clean or existing database
npx prisma migrate deploy

# Check migration history status
npx prisma migrate status

# Run the 19-case PostgreSQL security test suite
psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f ../db/tests/security_tests.sql
```

---

## 3. Connection Pooling & Transport (Scale: ~100 Users)

- **TLS:** Always require `sslmode=verify-full` in `DATABASE_URL`.
- **Pooler:** Use PgBouncer (or Neon/Supabase built-in transaction pooler) in **transaction pooling** mode.
- **Recommended Pool Size:** For ~100 real users, set application pool `max = 10` per backend instance (`10–20` total pooled connections).
- **RLS Compatibility:** Use `SET LOCAL app.current_user_id = ...` inside a transaction for every authenticated request; `SET LOCAL` resets automatically on `COMMIT`/`ROLLBACK` and is safe with transaction pooling.

---

## 4. Backups, PITR & Restore Runbook

- **Automated Backups & PITR:** Enable daily snapshots + continuous WAL archiving (7–30 day retention) on Neon, Supabase, or AWS RDS.
- **Restore Runbook:**
  1. Restore to an isolated PostgreSQL 16+ instance at the target PITR timestamp.
  2. Run `npx prisma migrate status` and `db/tests/security_tests.sql` against the restored database.
  3. Rotate `app_rw`, `app_ro`, and `github_worker` credentials if exposure is suspected, then cut over `DATABASE_URL`.
