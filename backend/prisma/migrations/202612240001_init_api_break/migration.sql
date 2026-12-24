-- =============================================================================
-- Migration: 202612240001_init_api_break
-- Purpose  : Create PostgreSQL roles, all API BREAK domain tables,
--            CHECK constraints, partial/expression unique indexes,
--            composite foreign keys, performance indexes, and updated_at triggers.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Least-Privilege Database Roles (idempotent)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'migration_owner') THEN
        CREATE ROLE migration_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
        CREATE ROLE app_rw LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
        CREATE ROLE app_ro LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'github_worker') THEN
        CREATE ROLE github_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. Utility Trigger: Maintain updated_at on UPDATE
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO migration_owner, app_rw, github_worker;

-- -----------------------------------------------------------------------------
-- 3. USERS
-- -----------------------------------------------------------------------------
CREATE TABLE public.users (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name          varchar(120) NOT NULL,
    email         varchar(254) NOT NULL,
    password_hash varchar(255) NOT NULL,
    created_at    timestamptz(6) NOT NULL DEFAULT now(),
    updated_at    timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT chk_users_name_nonempty
        CHECK (char_length(btrim(name)) >= 1),
    CONSTRAINT chk_users_email_format
        CHECK (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
    -- Enforce bcrypt ($2a$, $2b$, $2y$) with cost factor >= 12
    CONSTRAINT chk_users_password_bcrypt_cost12
        CHECK (password_hash ~ '^\$2[aby]\$(1[2-9]|[2-9][0-9])\$')
);

CREATE UNIQUE INDEX uq_users_email_lower ON public.users (lower(email));

CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON public.users
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. PROJECTS
-- -----------------------------------------------------------------------------
CREATE TABLE public.projects (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    name        varchar(120) NOT NULL,
    description varchar(1000) NULL,
    deleted_at  timestamptz(6) NULL,
    created_at  timestamptz(6) NOT NULL DEFAULT now(),
    updated_at  timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT chk_projects_name_nonempty
        CHECK (char_length(btrim(name)) >= 1)
);

CREATE UNIQUE INDEX uq_projects_owner_lower_name_active
    ON public.projects (owner_id, lower(name))
    WHERE deleted_at IS NULL;

CREATE INDEX idx_projects_owner_created
    ON public.projects (owner_id, created_at DESC);

CREATE TRIGGER trg_projects_updated_at
    BEFORE UPDATE ON public.projects
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 5. API_SPECS
-- -----------------------------------------------------------------------------
CREATE TABLE public.api_specs (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id     uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    version_label  varchar(64) NOT NULL,
    format         varchar(16) NOT NULL,
    spec_version   varchar(16) NOT NULL,
    content_sha256 char(64) NOT NULL,
    content        jsonb NOT NULL,
    uploaded_by    uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    deleted_at     timestamptz(6) NULL,
    created_at     timestamptz(6) NOT NULL DEFAULT now(),
    updated_at     timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT uq_api_specs_project_id_id UNIQUE (project_id, id),
    CONSTRAINT chk_api_specs_version_label_nonempty
        CHECK (char_length(btrim(version_label)) >= 1),
    CONSTRAINT chk_api_specs_format
        CHECK (format IN ('json', 'yaml')),
    CONSTRAINT chk_api_specs_spec_version
        CHECK (spec_version IN ('openapi2', 'openapi3.0', 'openapi3.1')),
    CONSTRAINT chk_api_specs_sha256_hex
        CHECK (content_sha256 ~ '^[0-9a-fA-F]{64}$'),
    CONSTRAINT chk_api_specs_content_size_5mb
        CHECK (pg_column_size(content) <= 5 * 1024 * 1024)
);

CREATE UNIQUE INDEX uq_api_specs_project_version_active
    ON public.api_specs (project_id, version_label)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_api_specs_uploaded_by
    ON public.api_specs (uploaded_by);

CREATE INDEX idx_api_specs_project_created
    ON public.api_specs (project_id, created_at DESC);

CREATE TRIGGER trg_api_specs_updated_at
    BEFORE UPDATE ON public.api_specs
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 6. COMPARISONS
-- -----------------------------------------------------------------------------
CREATE TABLE public.comparisons (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id         uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    old_spec_id        uuid NOT NULL,
    new_spec_id        uuid NOT NULL,
    status             varchar(16) NOT NULL DEFAULT 'pending',
    breaking_count     integer NOT NULL DEFAULT 0,
    non_breaking_count integer NOT NULL DEFAULT 0,
    started_at         timestamptz(6) NULL,
    finished_at        timestamptz(6) NULL,
    triggered_by       varchar(16) NOT NULL DEFAULT 'manual',
    error_code         varchar(64) NULL,
    created_at         timestamptz(6) NOT NULL DEFAULT now(),
    updated_at         timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT uq_comparisons_project_id_id UNIQUE (project_id, id),
    CONSTRAINT fk_comparisons_old_spec_same_project
        FOREIGN KEY (project_id, old_spec_id)
        REFERENCES public.api_specs (project_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_comparisons_new_spec_same_project
        FOREIGN KEY (project_id, new_spec_id)
        REFERENCES public.api_specs (project_id, id) ON DELETE RESTRICT,
    CONSTRAINT chk_comparisons_no_self_compare
        CHECK (old_spec_id <> new_spec_id),
    CONSTRAINT chk_comparisons_status
        CHECK (status IN ('pending', 'running', 'completed', 'failed')),
    CONSTRAINT chk_comparisons_triggered_by
        CHECK (triggered_by IN ('manual', 'github_pr')),
    CONSTRAINT chk_comparisons_counts_nonneg
        CHECK (breaking_count >= 0 AND non_breaking_count >= 0)
);

CREATE INDEX idx_comparisons_old_spec
    ON public.comparisons (old_spec_id);
CREATE INDEX idx_comparisons_new_spec
    ON public.comparisons (new_spec_id);
CREATE INDEX idx_comparisons_project_created
    ON public.comparisons (project_id, created_at DESC);
CREATE INDEX idx_comparisons_project_status
    ON public.comparisons (project_id, status);

CREATE TRIGGER trg_comparisons_updated_at
    BEFORE UPDATE ON public.comparisons
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 7. CHANGES
-- -----------------------------------------------------------------------------
CREATE TABLE public.changes (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    comparison_id uuid NOT NULL REFERENCES public.comparisons(id) ON DELETE CASCADE,
    change_type   varchar(64) NOT NULL,
    severity      varchar(16) NOT NULL,
    is_breaking   boolean NOT NULL,
    method        varchar(16) NOT NULL,
    path          varchar(512) NOT NULL,
    location      varchar(64) NOT NULL,
    old_value     jsonb NULL,
    new_value     jsonb NULL,
    description   varchar(1000) NOT NULL,
    created_at    timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT chk_changes_severity
        CHECK (severity IN ('critical', 'major', 'minor', 'info')),
    CONSTRAINT chk_changes_description_len
        CHECK (char_length(description) BETWEEN 1 AND 1000)
);

CREATE INDEX idx_changes_comparison_severity
    ON public.changes (comparison_id, severity);

-- -----------------------------------------------------------------------------
-- 8. REPORTS
-- -----------------------------------------------------------------------------
CREATE TABLE public.reports (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    comparison_id uuid NOT NULL REFERENCES public.comparisons(id) ON DELETE CASCADE,
    format        varchar(16) NOT NULL,
    storage_key   varchar(512) NOT NULL,
    created_by    uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    expires_at    timestamptz(6) NULL,
    created_at    timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT chk_reports_format
        CHECK (format IN ('pdf', 'json', 'markdown')),
    CONSTRAINT chk_reports_storage_key_nonempty
        CHECK (char_length(btrim(storage_key)) >= 1)
);

CREATE INDEX idx_reports_comparison ON public.reports (comparison_id);
CREATE INDEX idx_reports_created_by ON public.reports (created_by);
CREATE INDEX idx_reports_expires_at ON public.reports (expires_at);

-- -----------------------------------------------------------------------------
-- 9. GITHUB_INSTALLATIONS
-- -----------------------------------------------------------------------------
CREATE TABLE public.github_installations (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    installation_id        bigint NOT NULL UNIQUE,
    access_token_encrypted bytea NOT NULL,
    webhook_secret_ref     varchar(255) NOT NULL,
    created_at             timestamptz(6) NOT NULL DEFAULT now(),
    updated_at             timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT chk_gh_inst_token_nonempty
        CHECK (octet_length(access_token_encrypted) > 0),
    CONSTRAINT chk_gh_inst_webhook_ref_nonempty
        CHECK (char_length(btrim(webhook_secret_ref)) >= 1)
);

CREATE INDEX idx_github_installations_user
    ON public.github_installations (user_id);

CREATE TRIGGER trg_github_installations_updated_at
    BEFORE UPDATE ON public.github_installations
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 10. GITHUB_REPOSITORIES
-- -----------------------------------------------------------------------------
CREATE TABLE public.github_repositories (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    installation_id uuid NOT NULL REFERENCES public.github_installations(id) ON DELETE CASCADE,
    project_id      uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    repo_full_name  varchar(255) NOT NULL,
    base_spec_path  varchar(512) NOT NULL,
    created_at      timestamptz(6) NOT NULL DEFAULT now(),
    updated_at      timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT uq_github_repos_inst_name UNIQUE (installation_id, repo_full_name),
    CONSTRAINT uq_github_repos_project_id_id UNIQUE (project_id, id),
    CONSTRAINT chk_gh_repos_name_format
        CHECK (repo_full_name ~ '^[^/\s]+/[^/\s]+$')
);

CREATE INDEX idx_github_repos_installation ON public.github_repositories (installation_id);
CREATE INDEX idx_github_repos_project      ON public.github_repositories (project_id);

CREATE TRIGGER trg_github_repositories_updated_at
    BEFORE UPDATE ON public.github_repositories
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 11. PULL_REQUEST_CHECKS
-- -----------------------------------------------------------------------------
CREATE TABLE public.pull_request_checks (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id          uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    repository_id       uuid NOT NULL,
    pr_number           integer NOT NULL,
    head_sha            char(40) NOT NULL,
    comparison_id       uuid NOT NULL,
    conclusion          varchar(16) NOT NULL,
    github_check_run_id bigint NULL,
    created_at          timestamptz(6) NOT NULL DEFAULT now(),
    updated_at          timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT uq_pr_checks_repo_pr_sha UNIQUE (repository_id, pr_number, head_sha),
    CONSTRAINT fk_pr_checks_repo_same_project
        FOREIGN KEY (project_id, repository_id)
        REFERENCES public.github_repositories (project_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_pr_checks_comp_same_project
        FOREIGN KEY (project_id, comparison_id)
        REFERENCES public.comparisons (project_id, id) ON DELETE CASCADE,
    CONSTRAINT chk_pr_checks_pr_number_pos
        CHECK (pr_number > 0),
    CONSTRAINT chk_pr_checks_head_sha_hex
        CHECK (head_sha ~ '^[0-9a-fA-F]{40}$'),
    CONSTRAINT chk_pr_checks_conclusion
        CHECK (conclusion IN ('success', 'failure', 'neutral'))
);

CREATE INDEX idx_pr_checks_repository ON public.pull_request_checks (repository_id);
CREATE INDEX idx_pr_checks_comparison ON public.pull_request_checks (comparison_id);
CREATE INDEX idx_pr_checks_project    ON public.pull_request_checks (project_id);

CREATE TRIGGER trg_pull_request_checks_updated_at
    BEFORE UPDATE ON public.pull_request_checks
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 12. WEBHOOK_DELIVERIES
-- -----------------------------------------------------------------------------
CREATE TABLE public.webhook_deliveries (
    delivery_id  varchar(128) PRIMARY KEY,
    event_type   varchar(64) NOT NULL,
    received_at  timestamptz(6) NOT NULL DEFAULT now(),
    processed_at timestamptz(6) NULL,

    CONSTRAINT chk_webhook_delivery_id_nonempty
        CHECK (char_length(btrim(delivery_id)) >= 1)
);

CREATE INDEX idx_webhook_deliveries_event_time
    ON public.webhook_deliveries (event_type, received_at);

-- -----------------------------------------------------------------------------
-- 13. AUDIT_LOG (Append-only)
-- -----------------------------------------------------------------------------
CREATE TABLE public.audit_log (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
    event_type    varchar(64) NOT NULL,
    entity_type   varchar(64) NOT NULL,
    entity_id     uuid NULL,
    project_id    uuid NULL REFERENCES public.projects(id) ON DELETE SET NULL,
    metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at    timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT chk_audit_log_metadata_obj
        CHECK (jsonb_typeof(metadata) = 'object' AND pg_column_size(metadata) <= 32768)
);

CREATE INDEX idx_audit_log_actor         ON public.audit_log (actor_user_id);
CREATE INDEX idx_audit_log_project       ON public.audit_log (project_id);
CREATE INDEX idx_audit_log_entity        ON public.audit_log (entity_type, entity_id);
CREATE INDEX idx_audit_log_created_at    ON public.audit_log (created_at DESC);
CREATE INDEX idx_audit_log_event_created ON public.audit_log (event_type, created_at DESC);

COMMIT;
