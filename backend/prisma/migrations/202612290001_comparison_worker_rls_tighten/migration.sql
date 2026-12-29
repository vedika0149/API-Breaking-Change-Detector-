BEGIN;

DROP POLICY IF EXISTS comparisons_update_comparison_worker ON public.comparisons;

CREATE POLICY comparisons_update_comparison_worker ON public.comparisons
    FOR UPDATE
    USING (
        public.current_app_auth_context() = 'comparison_worker'
        AND status IN ('pending', 'running')
    )
    WITH CHECK (
        public.current_app_auth_context() = 'comparison_worker'
    );

COMMIT;
