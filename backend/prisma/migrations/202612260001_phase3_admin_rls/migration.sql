-- =============================================================================
-- Migration: 202612260001_phase3_admin_rls
-- Purpose  : Add narrow SECURITY DEFINER admin-check helper and explicit
--            admin-scoped RLS policies on account/audit tables (users,
--            user_roles, sessions, audit_log) while keeping customer domain
--            data (projects, api_specs, comparisons, etc.) inaccessible to
--            admin routes.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Narrow SECURITY DEFINER function to check active admin role without RLS
--    recursion. Pinned search_path, schema-qualified, minimal owner.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_app_user_is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.user_roles ur
        JOIN public.roles r ON r.id = ur.role_id
        JOIN public.users u ON u.id = ur.user_id
        WHERE ur.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
          AND r.name = 'admin'
          AND u.is_active = true
          AND u.deleted_at IS NULL
    );
$$;

GRANT SELECT ON public.users, public.roles, public.user_roles TO migration_owner;
ALTER FUNCTION public.current_app_user_is_admin() OWNER TO migration_owner;
REVOKE ALL ON FUNCTION public.current_app_user_is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_app_user_is_admin() TO migration_owner, app_rw, app_ro;

-- -----------------------------------------------------------------------------
-- 2. Explicit Admin RLS Policies (Account & Audit Oversight Only)
--    Note: No admin policies are added to projects, api_specs, comparisons,
--    changes, reports, github_installations, github_repositories, or
--    pull_request_checks.
-- -----------------------------------------------------------------------------
CREATE POLICY users_select_admin ON public.users
    FOR SELECT USING (public.current_app_user_is_admin());

CREATE POLICY users_update_admin ON public.users
    FOR UPDATE
    USING (public.current_app_user_is_admin())
    WITH CHECK (public.current_app_user_is_admin());

CREATE POLICY user_roles_select_admin ON public.user_roles
    FOR SELECT USING (public.current_app_user_is_admin());

CREATE POLICY user_roles_insert_admin ON public.user_roles
    FOR INSERT WITH CHECK (public.current_app_user_is_admin());

CREATE POLICY user_roles_update_admin ON public.user_roles
    FOR UPDATE
    USING (public.current_app_user_is_admin())
    WITH CHECK (public.current_app_user_is_admin());

CREATE POLICY user_roles_delete_admin ON public.user_roles
    FOR DELETE USING (public.current_app_user_is_admin());

CREATE POLICY sessions_select_admin ON public.sessions
    FOR SELECT USING (public.current_app_user_is_admin());

CREATE POLICY sessions_update_admin ON public.sessions
    FOR UPDATE
    USING (public.current_app_user_is_admin())
    WITH CHECK (public.current_app_user_is_admin());

CREATE POLICY audit_log_select_admin ON public.audit_log
    FOR SELECT USING (public.current_app_user_is_admin());

COMMIT;
