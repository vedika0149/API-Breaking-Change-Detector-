-- =============================================================================
-- Migration: 202612270001_soft_delete_rls_fix
-- Purpose  : Allow owners to soft-delete projects and api_specs (setting
--            deleted_at = now()) without violating SELECT RLS checks during
--            UPDATE, while keeping deleted_at IS NULL enforced for
--            github_worker and in all application repository queries.
-- =============================================================================

BEGIN;

DROP POLICY IF EXISTS projects_select_owner_or_worker ON public.projects;
CREATE POLICY projects_select_owner_or_worker ON public.projects
    FOR SELECT USING (
        owner_id = public.current_app_user_id()
        OR (current_user = 'github_worker' AND deleted_at IS NULL)
    );

DROP POLICY IF EXISTS api_specs_select_owner_or_worker ON public.api_specs;
CREATE POLICY api_specs_select_owner_or_worker ON public.api_specs
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM public.projects p
            WHERE p.id = api_specs.project_id
              AND p.owner_id = public.current_app_user_id()
        )
        OR (deleted_at IS NULL AND current_user = 'github_worker')
    );

COMMIT;
