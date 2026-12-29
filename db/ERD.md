# API BREAK — Entity-Relationship Diagram & Schema Design

Synchronized with `backend/prisma/schema.prisma` and `backend/prisma/migrations/*/migration.sql`.

```mermaid
erDiagram
    USERS {
        uuid id PK "gen_random_uuid()"
        varchar name "NOT NULL, non-empty"
        varchar email UK "UNIQUE lower(email)"
        varchar password_hash "CHECK bcrypt cost >= 12"
        timestamptz created_at
        timestamptz updated_at
    }

    PROJECTS {
        uuid id PK "gen_random_uuid()"
        uuid owner_id FK "-> users.id ON DELETE CASCADE"
        varchar name "UQ (owner_id, lower(name)) WHERE deleted_at IS NULL"
        varchar description
        timestamptz deleted_at "Soft delete"
        timestamptz created_at
        timestamptz updated_at
    }

    API_SPECS {
        uuid id PK "gen_random_uuid()"
        uuid project_id FK "-> projects.id ON DELETE CASCADE; UQ(project_id, id)"
        varchar version_label "UQ (project_id, version_label) WHERE deleted_at IS NULL"
        varchar format "CHECK IN ('json','yaml')"
        varchar spec_version "CHECK IN ('openapi2','openapi3.0','openapi3.1')"
        char content_sha256 "64-hex SHA-256"
        jsonb content "CHECK pg_column_size <= 5MB"
        uuid uploaded_by FK "-> users.id ON DELETE RESTRICT"
        timestamptz deleted_at "Soft delete"
        timestamptz created_at
        timestamptz updated_at
    }

    COMPARISONS {
        uuid id PK "gen_random_uuid()"
        uuid project_id FK "-> projects.id; UQ(project_id, id)"
        uuid old_spec_id FK "Composite FK (project_id, old_spec_id) -> api_specs"
        uuid new_spec_id FK "Composite FK (project_id, new_spec_id) -> api_specs; <> old_spec_id"
        uuid created_by FK "Nullable -> users.id ON DELETE SET NULL"
        varchar status "CHECK IN ('pending','running','completed','failed')"
        int attempts "CHECK >= 0"
        timestamptz locked_at "Worker lease timestamp"
        boolean truncated "True if changes exceeded cap"
        int breaking_count "CHECK >= 0"
        int non_breaking_count "CHECK >= 0"
        int critical_count "CHECK >= 0"
        int major_count "CHECK >= 0"
        int minor_count "CHECK >= 0"
        int info_count "CHECK >= 0"
        timestamptz started_at
        timestamptz finished_at
        varchar triggered_by "CHECK IN ('manual','github_pr')"
        varchar error_code "Safe error code only"
        timestamptz created_at
        timestamptz updated_at
    }

    CHANGES {
        uuid id PK "gen_random_uuid()"
        uuid comparison_id FK "-> comparisons.id ON DELETE CASCADE"
        varchar change_type
        varchar severity "CHECK IN ('critical','major','minor','info')"
        boolean is_breaking
        varchar method
        varchar path
        varchar location "Dotted pointer <= 512 chars"
        jsonb old_value
        jsonb new_value
        varchar description "<= 1000 chars"
        timestamptz created_at
    }

    REPORTS {
        uuid id PK "gen_random_uuid()"
        uuid comparison_id FK "-> comparisons.id ON DELETE CASCADE"
        varchar format "CHECK IN ('pdf','json','markdown')"
        varchar storage_key "Object storage reference"
        uuid created_by FK "-> users.id ON DELETE RESTRICT"
        timestamptz expires_at
        timestamptz created_at
    }

    GITHUB_INSTALLATIONS {
        uuid id PK "gen_random_uuid()"
        uuid user_id FK "-> users.id ON DELETE CASCADE"
        bigint installation_id UK "Unique GitHub App installation"
        bytea access_token_encrypted "App-layer AES-256-GCM"
        varchar webhook_secret_ref "Reference only, never plaintext"
        timestamptz created_at
        timestamptz updated_at
    }

    GITHUB_REPOSITORIES {
        uuid id PK "gen_random_uuid()"
        uuid installation_id FK "-> github_installations.id ON DELETE CASCADE"
        uuid project_id FK "-> projects.id ON DELETE CASCADE; UQ(project_id, id)"
        varchar repo_full_name "UQ (installation_id, repo_full_name)"
        varchar base_spec_path
        timestamptz created_at
        timestamptz updated_at
    }

    PULL_REQUEST_CHECKS {
        uuid id PK "gen_random_uuid()"
        uuid project_id FK "Composite FK -> github_repositories & comparisons"
        uuid repository_id FK "-> github_repositories(project_id, id) ON DELETE CASCADE"
        int pr_number "CHECK > 0; UQ (repository_id, pr_number, head_sha)"
        char head_sha "40-hex commit SHA"
        uuid comparison_id FK "-> comparisons(project_id, id) ON DELETE CASCADE"
        varchar conclusion "CHECK IN ('success','failure','neutral')"
        bigint github_check_run_id
        timestamptz created_at
        timestamptz updated_at
    }

    WEBHOOK_DELIVERIES {
        varchar delivery_id PK "X-GitHub-Delivery"
        varchar event_type
        timestamptz received_at
        timestamptz processed_at
    }

    AUDIT_LOG {
        uuid id PK "gen_random_uuid()"
        uuid actor_user_id FK "Nullable -> users.id ON DELETE SET NULL"
        varchar event_type
        varchar entity_type
        uuid entity_id
        uuid project_id FK "Nullable -> projects.id ON DELETE SET NULL"
        jsonb metadata "Redacted JSONB <= 32KB"
        timestamptz created_at
    }

    USERS ||--o{ PROJECTS : "owns"
    USERS ||--o{ API_SPECS : "uploads"
    USERS ||--o{ REPORTS : "creates"
    USERS ||--o{ GITHUB_INSTALLATIONS : "connects"
    USERS ||--o{ AUDIT_LOG : "acts in"

    PROJECTS ||--o{ API_SPECS : "contains"
    PROJECTS ||--o{ COMPARISONS : "tracks"
    PROJECTS ||--o{ GITHUB_REPOSITORIES : "links"
    PROJECTS ||--o{ PULL_REQUEST_CHECKS : "scopes"
    PROJECTS ||--o{ AUDIT_LOG : "audited under"

    API_SPECS ||--o{ COMPARISONS : "old_spec / new_spec (same project)"
    COMPARISONS ||--o{ CHANGES : "detects (CASCADE)"
    COMPARISONS ||--o{ REPORTS : "generates (CASCADE)"
    COMPARISONS ||--o{ PULL_REQUEST_CHECKS : "evaluates (same project)"

    GITHUB_INSTALLATIONS ||--o{ GITHUB_REPOSITORIES : "authorizes"
    GITHUB_REPOSITORIES ||--o{ PULL_REQUEST_CHECKS : "runs checks on"
```

## Key Design Decisions

0. **PostgreSQL Version Parity:** Development, CI, and production standardize on **PostgreSQL 19** (`19.x`).
1. **Cross-Project Isolation via Composite Foreign Keys:**
   - `api_specs` exposes `UNIQUE (project_id, id)`. `comparisons` uses composite FKs `(project_id, old_spec_id)` and `(project_id, new_spec_id)` referencing `api_specs(project_id, id)`, making cross-project comparisons impossible at the database level.
   - Similarly, `github_repositories` and `comparisons` expose `UNIQUE (project_id, id)`, and `pull_request_checks` carries `project_id` with composite FKs to both, guaranteeing a PR check's comparison belongs to the repository's configured project.
2. **Soft Delete + Partial Expression Indexes:**
   - `projects` uses `UNIQUE (owner_id, lower(name)) WHERE deleted_at IS NULL` so deleted project names can be reused without losing historical audit links.
   - `api_specs` uses `UNIQUE (project_id, version_label) WHERE deleted_at IS NULL`.
3. **RLS & Worker Role Separation:**
   - `app_rw` is strictly isolated per `app.current_user_id` via `FORCE ROW LEVEL SECURITY`.
   - `github_worker` has scoped DML (`SELECT` on projects/specs/repos, `INSERT`/`UPDATE` on `comparisons`, `pull_request_checks`, `webhook_deliveries`, `INSERT` on `changes`, `audit_log`) and cannot modify `users`, `projects`, `github_installations`, or `DELETE` any row.
4. **Append-Only Audit Trail:**
   - `audit_log` revokes `UPDATE`/`DELETE` from all app roles and enforces immutability via `trg_audit_log_immutable`.
