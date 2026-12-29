-- =============================================================================
-- Migration: 202612280001_phase5_comparisons
-- Purpose  : Add worker/queue/summary columns to comparisons, widen
--            changes.location for dotted pointers, add active-pair partial
--            index & hourly user index, and add narrow comparison_worker RLS.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Extend public.comparisons with worker, summary, and ownership fields
-- -----------------------------------------------------------------------------
ALTER TABLE public.comparisons
    ADD COLUMN IF NOT EXISTS created_by     uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS attempts       integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS locked_at      timestamptz(6) NULL,
    ADD COLUMN IF NOT EXISTS truncated      boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS critical_count integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS major_count    integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS minor_count    integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS info_count     integer NOT NULL DEFAULT 0;

ALTER TABLE public.comparisons
    ADD CONSTRAINT chk_comparisons_attempts_nonneg CHECK (attempts >= 0),
    ADD CONSTRAINT chk_comparisons_sev_counts_nonneg CHECK (
        critical_count >= 0 AND major_count >= 0 AND minor_count >= 0 AND info_count >= 0
    );

CREATE INDEX IF NOT EXISTS idx_comparisons_created_by_time
    ON public.comparisons (created_by, created_at DESC)
    WHERE created_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_comparisons_pending_queue
    ON public.comparisons (created_at ASC)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_comparisons_running_locked
    ON public.comparisons (locked_at ASC)
    WHERE status = 'running';

-- -----------------------------------------------------------------------------
-- 2. Widen changes.location to support deep dotted pointers
-- -----------------------------------------------------------------------------
ALTER TABLE public.changes
    ALTER COLUMN location TYPE varchar(512);

CREATE INDEX IF NOT EXISTS idx_changes_comparison_sort
    ON public.changes (comparison_id, path, method, location, change_type);

-- -----------------------------------------------------------------------------
-- 3. Narrow RLS policies for comparison_worker context
--    Allows reading non-deleted specs, claiming/updating comparisons,
--    inserting changes, and appending audit_log — nothing else.
-- -----------------------------------------------------------------------------
CREATE POLICY api_specs_select_comparison_worker ON public.api_specs
    FOR SELECT USING (
        deleted_at IS NULL
        AND public.current_app_auth_context() = 'comparison_worker'
    );

CREATE POLICY comparisons_select_comparison_worker ON public.comparisons
    FOR SELECT USING (
        public.current_app_auth_context() = 'comparison_worker'
    );

CREATE POLICY comparisons_update_comparison_worker ON public.comparisons
    FOR UPDATE
    USING (public.current_app_auth_context() = 'comparison_worker')
    WITH CHECK (public.current_app_auth_context() = 'comparison_worker');

CREATE POLICY changes_select_comparison_worker ON public.changes
    FOR SELECT USING (
        public.current_app_auth_context() = 'comparison_worker'
    );

CREATE POLICY changes_insert_comparison_worker ON public.changes
    FOR INSERT WITH CHECK (
        public.current_app_auth_context() = 'comparison_worker'
    );

CREATE POLICY audit_log_insert_comparison_worker ON public.audit_log
    FOR INSERT WITH CHECK (
        public.current_app_auth_context() = 'comparison_worker'
    );

COMMIT;
