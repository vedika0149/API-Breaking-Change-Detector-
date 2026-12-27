-- =============================================================================
-- Migration: 202612270002_soft_delete_immutable_rls
-- Purpose  : Prevent owners from updating or un-deleting already soft-deleted
--            projects or api_specs rows via RLS USING (deleted_at IS NULL).
-- =============================================================================

BEGIN;

DROP POLICY IF EXISTS projects_update_owner ON public.projects;
CREATE POLICY projects_update_owner ON public.projects
    FOR UPDATE
    USING (owner_id = public.current_app_user_id() AND deleted_at IS NULL)
    WITH CHECK (owner_id = public.current_app_user_id());

DROP POLICY IF EXISTS api_specs_update_owner ON public.api_specs;
CREATE POLICY api_specs_update_owner ON public.api_specs
    FOR UPDATE
    USING (
        deleted_at IS NULL
        AND EXISTS (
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

COMMIT;
