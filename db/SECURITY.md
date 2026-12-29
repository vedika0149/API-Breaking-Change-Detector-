# Database Security Architecture & Verification

## 1. Threat Model

| Threat | Mitigation | Layer |
| :--- | :--- | :--- |
| **Broken Object-Level Authorization (BOLA/IDOR)** | `ENABLE` + `FORCE ROW LEVEL SECURITY` on every table; default-deny; per-operation `USING` / `WITH CHECK` policies keyed to `app.current_user_id`. | PostgreSQL RLS |
| **SQL Injection** | Parameterized queries only; no `SECURITY DEFINER` without pinned `search_path`; Semgrep rule `.semgrep/sql-injection.yml` blocks raw SQL string concatenation in CI. | App + CI + DB |
| **Privilege Escalation / Schema Tampering** | Least-privilege roles (`migration_owner` DDL-only, `app_rw` DML-only, `app_ro` read-only); `REVOKE ALL ON SCHEMA public FROM PUBLIC`; `NOBYPASSRLS`. | PostgreSQL RBAC |
| **Credential / Token Theft** | Passwords hashed in app with `argon2id` (`CHECK` enforces `$argon2id$%`); session/reset/verification tokens stored as 32-byte SHA-256 digests only. | App + DB Constraints |
| **Token Replay & Race Conditions** | `UNIQUE` on `token_hash`, `(user_id, idempotency_key)`, and `enforce_single_use_token()` trigger blocking reuse or mutation after `used_at` is set. | DB Triggers + Indexes |
| **Audit Tampering** | `REVOKE UPDATE, DELETE` on `app.audit_log` for `app_rw`/`app_ro` + `prevent_audit_log_mutation()` trigger + automatic redaction of secret columns. | DB Privileges + Trigger |
| **Brute-Force / Payload Abuse** | `app.login_attempts` tracking + `locked_until` on `app.users`; strict `CHECK` limits on text lengths and `pg_column_size()` on JSONB; per-role timeouts. | DB Constraints + App |
| **XML / XXE Injection** | No `xml` column types; no `xpath()`/`xmltable()` usage anywhere. | DB Schema |
| **Transport Interception** | `sslmode=verify-full` enforced in connection strings; private networking / IP allowlists on managed DB. | Platform / Transport |

---

## 2. Security Controls Checklist

| Control | Status | Details / Where Configured |
| :--- | :--- | :--- |
| Least-privilege roles (`migration_owner`, `app_rw`, `app_ro`) | **Implemented** | `0001_extensions_roles.sql`, `0002_core_schema.sql` |
| `REVOKE ALL ON SCHEMA public FROM PUBLIC` & dedicated `app` schema | **Implemented** | `0001_extensions_roles.sql` |
| Revoke default `PUBLIC` execute on functions | **Implemented** | `0001_extensions_roles.sql` + explicit `REVOKE` per function |
| Per-role `statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout` | **Implemented** | `0001_extensions_roles.sql` |
| `ENABLE` + `FORCE ROW LEVEL SECURITY` on all tables | **Implemented** | `0003_rls_policies.sql` |
| Separate `SELECT`/`INSERT`/`UPDATE`/`DELETE` policies with `USING` & `WITH CHECK` | **Implemented** | `0003_rls_policies.sql` |
| Explicit admin RLS access (no `BYPASSRLS` / superuser at runtime) | **Implemented** | `app.current_user_is_admin()` in `0003_rls_policies.sql` |
| `SECURITY DEFINER` functions pinned with `SET search_path` & minimal owner | **Implemented** | `0003_rls_policies.sql`, `0004_audit_triggers.sql` |
| Argon2id password hash format & SHA-256 token hash length checks | **Implemented** | `0002_core_schema.sql` |
| Single-use token immutability enforcement | **Implemented** | `app.enforce_single_use_token()` in `0002_core_schema.sql` |
| Append-only `audit_log` with secret redaction | **Implemented** | `0002_core_schema.sql`, `0004_audit_triggers.sql` |
| Text length & JSONB size `CHECK` constraints | **Implemented** | `0002_core_schema.sql` |
| CI check against raw SQL string concatenation | **Implemented** | `.semgrep/sql-injection.yml` |
| `.env.example` & `.env` gitignored | **Implemented** | `.env.example`, `.gitignore` |
| `SET LOCAL app.current_user_id` / `app.auth_context` per request transaction | **Implemented** | `withUserContext()` / `withPublicAuthRlsContext()` in `backend/src/db/prisma.ts` |
| Argon2id / bcrypt (cost >= 12) hashing & SHA-256 token generation | **Implemented** | `bcrypt` cost >= 12 & 32-byte SHA-256 tokens in `backend/src/modules/auth/` |
| Fail-closed route registry & DB-backed `requireRole` | **Implemented** | `backend/src/lib/routeRegistry.ts`, `backend/src/middleware/requireRole.ts` |
| IDOR protection (`OwnershipScope` + 404 on cross-owner access) | **Implemented** | `backend/src/repositories/base.repository.ts`, `backend/src/modules/example-resource/` |
| Admin oversight safeguards (no self-demote/disable, last-admin protection, audit) | **Implemented** | `backend/src/modules/admin/` + `202612260001_phase3_admin_rls` |
| Lockout / progressive throttling reading `login_attempts` | **Implemented** | `AuthService.login()` + `loginAttempts.repository.ts` (429 + `Retry-After`) |
| Hardened worker-thread OpenAPI/YAML parser (AST bounds, no external `$ref`) | **Implemented** | `backend/src/modules/specs/parser/` (`yaml` core schema, `resourceLimits`, 5s timeout) |
| OpenAPI 3.1 structural validation (`oas31.schema.json` + Ajv) | **Implemented (custom subset)** | Validates top-level `openapi` (`3.1.x`), `info`, `paths`/`webhooks`/`components`, `pathItem` operations, `servers`, `tags`, `externalDocs`. **Does NOT** validate deep JSON Schema 2020-12 keywords inside `components.schemas`, `responses`, `parameters`, `requestBody`, `callbacks`, `links`, `discriminator`, `xml`, or `securitySchemes`. The Phase 5 comparison engine MUST inspect sub-objects defensively. |
| Multipart-only spec upload (5 MB, per-user 20/hr rate limit, no disk write) | **Implemented** | `backend/src/modules/specs/specs.routes.ts` (`multer` memoryStorage) |
| Pure worker-thread comparison engine (`no fs/network/db`, `FOR UPDATE SKIP LOCKED`, `comparison_worker` RLS) | **Implemented** | `backend/src/modules/comparison/`, `202612280001_phase5_comparisons` |
| Frontend plain-text rendering of untrusted spec descriptions (XSS prevention) | **Needs application code** | Frontend MUST render OpenAPI `description` / `summary` fields as plain text (never `dangerouslySetInnerHTML`) |
| Application-layer AEAD encryption for `access_token_encrypted` | **Needs application code** | Planned for Phase 5+ GitHub integration (`APP_ENCRYPTION_KEY`) |
| TLS `sslmode=verify-full` & IP allowlist / private VPC | **Needs platform setting** | Configure on Neon / Supabase / AWS RDS |
| Connection pooler (PgBouncer / Neon pooler / Supabase Supavisor) | **Needs platform setting** | Enable transaction pooling; size ~15–20 connections for 100 users |
| `pgaudit` extension & log shipping | **Needs platform setting** | Enable `pgaudit` in RDS parameter group / Supabase; if unavailable on Neon free/standard, rely on `app.audit_log` + platform query logs |
| Automated backups & PITR (Point-in-Time Recovery) | **Needs platform setting** | Enable 7–30 day PITR on Neon/Supabase/RDS |

---

## 3. `public_auth` RLS Policy Scope

`withPublicAuthRlsContext()` sets `SET LOCAL app.auth_context = 'public_auth'` and is restricted by ESLint (`no-restricted-imports`) to `backend/src/modules/auth/` only. Under `app.auth_context = 'public_auth'`, PostgreSQL RLS permits **only** the following tables and operations:

| Table | Allowed Operations under `public_auth` | Purpose |
| :--- | :--- | :--- |
| `public.users` | `SELECT`, `INSERT`, `UPDATE` | Registration, login lookup, email verification, password reset |
| `public.roles` | `SELECT` | Default `user` role lookup on registration |
| `public.user_roles` | `SELECT`, `INSERT` | Assigning default `user` role on registration |
| `public.sessions` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Login, refresh rotation, reuse detection, logout, 30-day cleanup |
| `public.password_reset_tokens` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Forgot/reset password & 30-day cleanup |
| `public.email_verification_tokens` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Registration/verify/resend & 30-day cleanup |
| `public.login_attempts` | `SELECT`, `INSERT` | Brute-force throttling & attempt logging |
| `public.audit_log` | `INSERT` (append-only) | Auth event auditing |

All domain tables (`projects`, `api_specs`, `comparisons`, `changes`, `reports`, `github_installations`, `github_repositories`, `pull_request_checks`) have **no** `public_auth` policies and return 0 rows / reject mutations under `public_auth`.

---

## 4. How to Verify

1. **Run the automated security test suite** against a seeded dev/CI database:
   ```bash
   psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f db/tests/security_tests.sql
   ```
   All 7 test blocks (`T1`–`T7`) must emit `PASS` and exit with code `0`.
2. **Run Semgrep in CI** to catch raw SQL concatenation:
   ```bash
   semgrep --config .semgrep/sql-injection.yml --error backend/
   ```

---

## 4. Residual Risks (Honest Assessment)

No system is "unhackable." Remaining risks include:
- **Application-layer `SET LOCAL` omission:** If an endpoint forgets to wrap queries in a transaction with `SET LOCAL app.current_user_id`, RLS will fail closed (good), OR if a connection leaks transaction-local settings without pooling reset, a wrong user ID could persist (mitigated by `SET LOCAL`, which resets on `COMMIT`/`ROLLBACK`).
- **Compromised `migration_owner` or superuser credentials:** Anyone holding `migration_owner` or platform superuser credentials can alter RLS policies or `audit_log`. Protect these credentials in a secrets manager and restrict to CI/CD + break-glass access.
- **Side-channel / timing attacks on login:** Database constraints cannot prevent timing differences in application auth handlers; the app must use constant-time comparisons and dummy argon2id verification for unknown emails.
- **DDoS / connection exhaustion:** Role timeouts (`statement_timeout = 10s`) limit query duration, but L7 rate limiting and pooler sizing are still required to prevent connection saturation.
