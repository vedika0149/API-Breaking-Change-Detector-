-- =============================================================================
-- Migration: 202612240002_rls_and_audit
-- Purpose  : Least-privilege grants for app_rw, app_ro, and github_worker;
--            ENABLE + FORCE Row-Level Security (RLS) policies;
--            append-only audit_log enforcement and audit triggers.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Helper Functions for RLS Context
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_app_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION public.current_app_auth_context()
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    SELECT NULLIF(current_setting('app.auth_context', true), '');
$$;

REVOKE ALL ON FUNCTION public.current_app_user_id()      FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_app_auth_context() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.current_app_user_id()      TO migration_owner, app_rw, app_ro, github_worker;
GRANT EXECUTE ON FUNCTION public.current_app_auth_context() TO migration_owner, app_rw, app_ro, github_worker;

-- -----------------------------------------------------------------------------
-- 2. Least-Privilege Table & Column Grants
-- -----------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;

-- app_rw: full runtime DML on operational tables; SELECT+INSERT only on audit_log
GRANT SELECT, INSERT, UPDATE, DELETE ON public.users                TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.projects             TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.api_specs            TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.comparisons          TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.changes              TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.reports              TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.github_installations TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.github_repositories  TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pull_request_checks  TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.webhook_deliveries   TO app_rw;
GRANT SELECT, INSERT                 ON public.audit_log            TO app_rw;
GRANT SELECT, INSERT                 ON public.audit_log            TO migration_owner;

-- app_ro: read-only reporting (excluding password_hash & access_token_encrypted)
GRANT SELECT (id, name, email, created_at, updated_at) ON public.users TO app_ro;
GRANT SELECT ON public.projects            TO app_ro;
GRANT SELECT ON public.api_specs           TO app_ro;
GRANT SELECT ON public.comparisons         TO app_ro;
GRANT SELECT ON public.changes             TO app_ro;
GRANT SELECT ON public.reports             TO app_ro;
GRANT SELECT (id, user_id, installation_id, webhook_secret_ref, created_at, updated_at)
    ON public.github_installations         TO app_ro;
GRANT SELECT ON public.github_repositories TO app_ro;
GRANT SELECT ON public.pull_request_checks TO app_ro;
GRANT SELECT ON public.webhook_deliveries  TO app_ro;
GRANT SELECT ON public.audit_log           TO app_ro;

-- github_worker: restricted background worker role (cannot modify users/projects/installations or DELETE)
GRANT SELECT                         ON public.projects             TO github_worker;
GRANT SELECT, INSERT                 ON public.api_specs            TO github_worker;
GRANT SELECT, INSERT, UPDATE         ON public.comparisons          TO github_worker;
GRANT SELECT, INSERT                 ON public.changes              TO github_worker;
GRANT SELECT                         ON public.github_installations TO github_worker;
GRANT SELECT                         ON public.github_repositories  TO github_worker;
GRANT SELECT, INSERT, UPDATE         ON public.pull_request_checks  TO github_worker;
GRANT SELECT, INSERT, UPDATE         ON public.webhook_deliveries   TO github_worker;
GRANT SELECT, INSERT                 ON public.audit_log            TO github_worker;

-- -----------------------------------------------------------------------------
-- 3. Enable and FORCE Row-Level Security
-- -----------------------------------------------------------------------------
ALTER TABLE public.users                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users                FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.projects             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects             FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.api_specs            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_specs            FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.comparisons          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comparisons          FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.changes              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.changes              FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.reports              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports              FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.github_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.github_installations FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.github_repositories  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.github_repositories  FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.pull_request_checks  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pull_request_checks  FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.audit_log            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log            FORCE  ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 4. RLS Policies
-- -----------------------------------------------------------------------------

-- USERS
CREATE POLICY users_select_self ON public.users
    FOR SELECT USING (id = public.current_app_user_id());

CREATE POLICY users_insert_auth ON public.users
    FOR INSERT WITH CHECK (
        public.current_app_user_id() IS NULL
        AND public.current_app_auth_context() = 'public_auth'
    );

CREATE POLICY users_update_self ON public.users
    FOR UPDATE
    USING (id = public.current_app_user_id())
    WITH CHECK (id = public.current_app_user_id());

-- PROJECTS (owner isolation + read-only visibility for github_worker on linked repos)
CREATE POLICY projects_select_owner_or_worker ON public.projects
    FOR SELECT USING (
        (owner_id = public.current_app_user_id() AND deleted_at IS NULL)
        OR (current_user = 'github_worker' AND deleted_at IS NULL)
    );

CREATE POLICY projects_insert_owner ON public.projects
    FOR INSERT WITH CHECK (owner_id = public.current_app_user_id());

CREATE POLICY projects_update_owner ON public.projects
    FOR UPDATE
    USING (owner_id = public.current_app_user_id())
    WITH CHECK (owner_id = public.current_app_user_id());

CREATE POLICY projects_delete_owner ON public.projects
    FOR DELETE USING (owner_id = public.current_app_user_id());

-- API_SPECS (project owner or github_worker)
CREATE POLICY api_specs_select_owner_or_worker ON public.api_specs
    FOR SELECT USING (
        deleted_at IS NULL AND (
            EXISTS (
                SELECT 1 FROM public.projects p
                WHERE p.id = api_specs.project_id
                  AND p.owner_id = public.current_app_user_id()
                  AND p.deleted_at IS NULL
            )
            OR current_user = 'github_worker'
        )
    );

CREATE POLICY api_specs_insert_owner_or_worker ON public.api_specs
    FOR INSERT WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = api_specs.project_id
              AND p.deleted_at IS NULL
              AND (
                  (p.owner_id = public.current_app_user_id() AND api_specs.uploaded_by = public.current_app_user_id())
                  OR current_user = 'github_worker'
              )
        )
    );

CREATE POLICY api_specs_update_owner ON public.api_specs
    FOR UPDATE
    USING (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = api_specs.project_id
              AND p.owner_id = public.current_app_user_id()
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = api_specs.project_id
              AND p.owner_id = public.current_app_user_id()
        )
    );

CREATE POLICY api_specs_delete_owner ON public.api_specs
    FOR DELETE USING (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = api_specs.project_id
              AND p.owner_id = public.current_app_user_id()
        )
    );

-- COMPARISONS
CREATE POLICY comparisons_select_owner_or_worker ON public.comparisons
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = comparisons.project_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR current_user = 'github_worker'
    );

CREATE POLICY comparisons_insert_owner_or_worker ON public.comparisons
    FOR INSERT WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = comparisons.project_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR (current_user = 'github_worker' AND triggered_by = 'github_pr')
    );

CREATE POLICY comparisons_update_owner_or_worker ON public.comparisons
    FOR UPDATE
    USING (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = comparisons.project_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR (current_user = 'github_worker' AND triggered_by = 'github_pr')
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = comparisons.project_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR (current_user = 'github_worker' AND triggered_by = 'github_pr')
    );

CREATE POLICY comparisons_delete_owner ON public.comparisons
    FOR DELETE USING (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = comparisons.project_id
              AND p.owner_id = public.current_app_user_id()
        )
    );

-- CHANGES
CREATE POLICY changes_select_owner_or_worker ON public.changes
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM public.comparisons c
            JOIN public.projects p ON p.id = c.project_id
            WHERE c.id = changes.comparison_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR current_user = 'github_worker'
    );

CREATE POLICY changes_insert_owner_or_worker ON public.changes
    FOR INSERT WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.comparisons c
            JOIN public.projects p ON p.id = c.project_id
            WHERE c.id = changes.comparison_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR current_user = 'github_worker'
    );

CREATE POLICY changes_delete_owner ON public.changes
    FOR DELETE USING (
        EXISTS (
            SELECT 1 FROM public.comparisons c
            JOIN public.projects p ON p.id = c.project_id
            WHERE c.id = changes.comparison_id
              AND p.owner_id = public.current_app_user_id()
        )
    );

-- REPORTS (ownership-based access)
CREATE POLICY reports_select_owner ON public.reports
    FOR SELECT USING (
        created_by = public.current_app_user_id()
        OR EXISTS (
            SELECT 1 FROM public.comparisons c
            JOIN public.projects p ON p.id = c.project_id
            WHERE c.id = reports.comparison_id
              AND p.owner_id = public.current_app_user_id()
        )
    );

CREATE POLICY reports_insert_owner ON public.reports
    FOR INSERT WITH CHECK (
        created_by = public.current_app_user_id()
        AND EXISTS (
            SELECT 1 FROM public.comparisons c
            JOIN public.projects p ON p.id = c.project_id
            WHERE c.id = reports.comparison_id
              AND p.owner_id = public.current_app_user_id()
        )
    );

CREATE POLICY reports_delete_owner ON public.reports
    FOR DELETE USING (created_by = public.current_app_user_id());

-- GITHUB_INSTALLATIONS
CREATE POLICY gh_inst_select_owner_or_worker ON public.github_installations
    FOR SELECT USING (
        user_id = public.current_app_user_id()
        OR current_user = 'github_worker'
    );

CREATE POLICY gh_inst_insert_owner ON public.github_installations
    FOR INSERT WITH CHECK (user_id = public.current_app_user_id());

CREATE POLICY gh_inst_update_owner ON public.github_installations
    FOR UPDATE
    USING (user_id = public.current_app_user_id())
    WITH CHECK (user_id = public.current_app_user_id());

CREATE POLICY gh_inst_delete_owner ON public.github_installations
    FOR DELETE USING (user_id = public.current_app_user_id());

-- GITHUB_REPOSITORIES (enforce both installation ownership and project ownership)
CREATE POLICY gh_repos_select_owner_or_worker ON public.github_repositories
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = github_repositories.project_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR current_user = 'github_worker'
    );

CREATE POLICY gh_repos_insert_owner ON public.github_repositories
    FOR INSERT WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = github_repositories.project_id
              AND p.owner_id = public.current_app_user_id()
        )
        AND EXISTS (
            SELECT 1 FROM public.github_installations gi
            WHERE gi.id = github_repositories.installation_id
              AND gi.user_id = public.current_app_user_id()
        )
    );

CREATE POLICY gh_repos_update_owner ON public.github_repositories
    FOR UPDATE
    USING (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = github_repositories.project_id
              AND p.owner_id = public.current_app_user_id()
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = github_repositories.project_id
              AND p.owner_id = public.current_app_user_id()
        )
    );

CREATE POLICY gh_repos_delete_owner ON public.github_repositories
    FOR DELETE USING (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = github_repositories.project_id
              AND p.owner_id = public.current_app_user_id()
        )
    );

-- PULL_REQUEST_CHECKS
CREATE POLICY pr_checks_select_owner_or_worker ON public.pull_request_checks
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = pull_request_checks.project_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR current_user = 'github_worker'
    );

CREATE POLICY pr_checks_insert_owner_or_worker ON public.pull_request_checks
    FOR INSERT WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = pull_request_checks.project_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR current_user = 'github_worker'
    );

CREATE POLICY pr_checks_update_owner_or_worker ON public.pull_request_checks
    FOR UPDATE
    USING (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = pull_request_checks.project_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR current_user = 'github_worker'
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = pull_request_checks.project_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR current_user = 'github_worker'
    );

-- AUDIT_LOG (append-only; actor or project owner can read; INSERT allowed for active actors/worker)
CREATE POLICY audit_log_select_owner ON public.audit_log
    FOR SELECT USING (
        actor_user_id = public.current_app_user_id()
        OR EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = audit_log.project_id
              AND p.owner_id = public.current_app_user_id()
        )
    );

CREATE POLICY audit_log_insert_actor ON public.audit_log
    FOR INSERT WITH CHECK (
        public.current_app_user_id() IS NOT NULL
        OR public.current_app_auth_context() = 'public_auth'
        OR current_user IN ('github_worker', 'migration_owner')
    );

-- -----------------------------------------------------------------------------
-- 5. Append-Only Audit Enforcement & Automatic Triggers
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'public.audit_log is append-only; % is prohibited', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_audit_log_mutation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.prevent_audit_log_mutation() TO migration_owner, app_rw, github_worker;

CREATE TRIGGER trg_audit_log_immutable
    BEFORE UPDATE OR DELETE ON public.audit_log
    FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

CREATE OR REPLACE FUNCTION public.audit_domain_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_actor_id   uuid;
    v_entity_id  uuid;
    v_project_id uuid;
    v_event_type text;
BEGIN
    v_actor_id := NULLIF(current_setting('app.current_user_id', true), '')::uuid;
    v_event_type := TG_TABLE_NAME || '.' || lower(TG_OP);

    IF TG_OP = 'DELETE' THEN
        v_entity_id := OLD.id;
        IF TG_TABLE_NAME = 'projects' THEN
            v_project_id := OLD.id;
        ELSE
            v_project_id := NULLIF(to_jsonb(OLD)->>'project_id', '')::uuid;
        END IF;
    ELSE
        v_entity_id := NEW.id;
        IF TG_TABLE_NAME = 'projects' THEN
            v_project_id := NEW.id;
        ELSE
            v_project_id := NULLIF(to_jsonb(NEW)->>'project_id', '')::uuid;
        END IF;
    END IF;

    INSERT INTO public.audit_log (
        actor_user_id,
        event_type,
        entity_type,
        entity_id,
        project_id,
        metadata
    ) VALUES (
        v_actor_id,
        v_event_type,
        TG_TABLE_NAME,
        v_entity_id,
        v_project_id,
        jsonb_build_object('op', TG_OP, 'db_role', current_user)
    );

    RETURN NULL;
END;
$$;

ALTER FUNCTION public.audit_domain_event() OWNER TO migration_owner;
REVOKE ALL ON FUNCTION public.audit_domain_event() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.audit_domain_event() TO migration_owner, app_rw, github_worker;

CREATE TRIGGER trg_audit_projects
    AFTER INSERT OR UPDATE OR DELETE ON public.projects
    FOR EACH ROW EXECUTE FUNCTION public.audit_domain_event();

CREATE TRIGGER trg_audit_api_specs
    AFTER INSERT OR UPDATE OR DELETE ON public.api_specs
    FOR EACH ROW EXECUTE FUNCTION public.audit_domain_event();

CREATE TRIGGER trg_audit_comparisons
    AFTER INSERT OR UPDATE OR DELETE ON public.comparisons
    FOR EACH ROW EXECUTE FUNCTION public.audit_domain_event();

CREATE TRIGGER trg_audit_github_installations
    AFTER INSERT OR UPDATE OR DELETE ON public.github_installations
    FOR EACH ROW EXECUTE FUNCTION public.audit_domain_event();

CREATE TRIGGER trg_audit_github_repositories
    AFTER INSERT OR UPDATE OR DELETE ON public.github_repositories
    FOR EACH ROW EXECUTE FUNCTION public.audit_domain_event();

CREATE TRIGGER trg_audit_pull_request_checks
    AFTER INSERT OR UPDATE OR DELETE ON public.pull_request_checks
    FOR EACH ROW EXECUTE FUNCTION public.audit_domain_event();

COMMIT;
