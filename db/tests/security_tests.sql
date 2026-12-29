-- =============================================================================
-- File     : db/tests/security_tests.sql
-- Purpose  : 19 PostgreSQL-level security & integrity constraint tests for
--            API BREAK (Prisma schema + handwritten SQL migrations).
-- Usage    : psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f db/tests/security_tests.sql
-- =============================================================================

BEGIN;

-- Setup two isolated users, projects, specs, and GitHub entities as superuser/owner
DO $$
DECLARE
    v_u1      uuid := '11111111-1111-4111-8111-111111111111';
    v_u2      uuid := '22222222-2222-4222-8222-222222222222';
    v_p1      uuid := 'aaaa1111-1111-4111-8111-111111111111';
    v_p2      uuid := 'bbbb2222-2222-4222-8222-222222222222';
    v_s1_old  uuid := 'cccc1111-1111-4111-8111-111111111111';
    v_s1_new  uuid := 'cccc2222-2222-4222-8222-222222222222';
    v_s2_spec uuid := 'dddd2222-2222-4222-8222-222222222222';
    v_comp1   uuid := 'eeee1111-1111-4111-8111-111111111111';
    v_inst1   uuid := 'ffff1111-1111-4111-8111-111111111111';
    v_repo1   uuid := '99991111-1111-4111-8111-111111111111';
    v_hash    text := '$2b$12$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234';
    v_sha     char(64) := repeat('a', 64);
    v_pr_sha  char(40) := repeat('b', 40);
    v_cnt     bigint;
BEGIN
    INSERT INTO public.users (id, name, email, password_hash) VALUES
        (v_u1, 'User One', 'u1@example.test', v_hash),
        (v_u2, 'User Two', 'u2@example.test', v_hash);

    INSERT INTO public.projects (id, owner_id, name) VALUES
        (v_p1, v_u1, 'Project Alpha'),
        (v_p2, v_u2, 'Project Beta');

    INSERT INTO public.api_specs (id, project_id, version_label, format, spec_version, content_sha256, content, uploaded_by) VALUES
        (v_s1_old, v_p1, 'v1.0.0', 'json', 'openapi3.0', v_sha, '{"openapi":"3.0.0"}'::jsonb, v_u1),
        (v_s1_new, v_p1, 'v1.1.0', 'yaml', 'openapi3.1', v_sha, '{"openapi":"3.1.0"}'::jsonb, v_u1),
        (v_s2_spec, v_p2, 'v1.0.0', 'json', 'openapi2',  v_sha, '{"swagger":"2.0"}'::jsonb,  v_u2);

    INSERT INTO public.comparisons (id, project_id, old_spec_id, new_spec_id, status, triggered_by) VALUES
        (v_comp1, v_p1, v_s1_old, v_s1_new, 'completed', 'manual');

    INSERT INTO public.github_installations (id, user_id, installation_id, access_token_encrypted, webhook_secret_ref) VALUES
        (v_inst1, v_u1, 900001, decode('deadbeef', 'hex'), 'vault://gh/webhook-1');

    INSERT INTO public.github_repositories (id, installation_id, project_id, repo_full_name, base_spec_path) VALUES
        (v_repo1, v_inst1, v_p1, 'vedika0149/api-break', 'openapi.yaml');

    -- 1. Unauthorized project access (User 2 cannot see or update User 1's project)
    SET LOCAL ROLE app_rw;
    PERFORM set_config('app.current_user_id', v_u2::text, true);
    SELECT count(*) INTO v_cnt FROM public.projects WHERE id = v_p1;
    IF v_cnt <> 0 THEN RAISE EXCEPTION 'FAIL [1]: User 2 saw User 1 project'; END IF;
    UPDATE public.projects SET name = 'Hijacked' WHERE id = v_p1;
    GET DIAGNOSTICS v_cnt = ROW_COUNT;
    IF v_cnt <> 0 THEN RAISE EXCEPTION 'FAIL [1]: User 2 updated User 1 project'; END IF;
    RESET ROLE;
    RAISE NOTICE 'PASS [1]: Unauthorized project access blocked by RLS.';

    -- 2. Duplicate active project names (case-insensitive per owner)
    BEGIN
        INSERT INTO public.projects (owner_id, name) VALUES (v_u1, 'project alpha');
        RAISE EXCEPTION 'FAIL [2]: Duplicate active project name allowed';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [2]: Duplicate active project name rejected.';

    -- 3. Duplicate active API specification version labels
    BEGIN
        INSERT INTO public.api_specs (project_id, version_label, format, spec_version, content_sha256, content, uploaded_by)
        VALUES (v_p1, 'v1.0.0', 'json', 'openapi3.0', v_sha, '{}'::jsonb, v_u1);
        RAISE EXCEPTION 'FAIL [3]: Duplicate active version_label allowed';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [3]: Duplicate active api_specs version_label rejected.';

    -- 4. Invalid specification formats
    BEGIN
        INSERT INTO public.api_specs (project_id, version_label, format, spec_version, content_sha256, content, uploaded_by)
        VALUES (v_p1, 'v9.9.9', 'xml', 'openapi3.0', v_sha, '{}'::jsonb, v_u1);
        RAISE EXCEPTION 'FAIL [4]: Invalid format xml allowed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [4]: Invalid specification format rejected.';

    -- 5. Invalid OpenAPI versions
    BEGIN
        INSERT INTO public.api_specs (project_id, version_label, format, spec_version, content_sha256, content, uploaded_by)
        VALUES (v_p1, 'v9.9.9', 'json', 'openapi4.0', v_sha, '{}'::jsonb, v_u1);
        RAISE EXCEPTION 'FAIL [5]: Invalid spec_version allowed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [5]: Invalid OpenAPI spec_version rejected.';

    -- 6. Normalized JSONB content exceeding 5 MB
    BEGIN
        INSERT INTO public.api_specs (project_id, version_label, format, spec_version, content_sha256, content, uploaded_by)
        VALUES (v_p1, 'v-huge', 'json', 'openapi3.0', v_sha, jsonb_build_object('big', repeat('X', 5 * 1024 * 1024 + 1024)), v_u1);
        RAISE EXCEPTION 'FAIL [6]: >5MB JSONB content allowed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [6]: >5MB api_specs.content rejected.';

    -- 7. Cross-project comparisons blocked by composite FK
    BEGIN
        INSERT INTO public.comparisons (project_id, old_spec_id, new_spec_id)
        VALUES (v_p1, v_s1_old, v_s2_spec);
        RAISE EXCEPTION 'FAIL [7]: Cross-project comparison allowed';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [7]: Cross-project comparison blocked by composite FK.';

    -- 8. Comparing a specification against itself
    BEGIN
        INSERT INTO public.comparisons (project_id, old_spec_id, new_spec_id)
        VALUES (v_p1, v_s1_old, v_s1_old);
        RAISE EXCEPTION 'FAIL [8]: Self-comparison allowed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [8]: Self-comparison rejected.';

    -- 9. Invalid comparison statuses
    BEGIN
        INSERT INTO public.comparisons (project_id, old_spec_id, new_spec_id, status)
        VALUES (v_p1, v_s1_old, v_s1_new, 'cancelled');
        RAISE EXCEPTION 'FAIL [9]: Invalid comparison status allowed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [9]: Invalid comparison status rejected.';

    -- 10. Invalid triggered_by values
    BEGIN
        INSERT INTO public.comparisons (project_id, old_spec_id, new_spec_id, triggered_by)
        VALUES (v_p1, v_s1_old, v_s1_new, 'cron');
        RAISE EXCEPTION 'FAIL [10]: Invalid triggered_by allowed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [10]: Invalid triggered_by rejected.';

    -- 11. Invalid severity values
    BEGIN
        INSERT INTO public.changes (comparison_id, change_type, severity, is_breaking, method, path, location, description)
        VALUES (v_comp1, 'endpoint_removed', 'blocker', true, 'DELETE', '/v1/items', 'path', 'Removed');
        RAISE EXCEPTION 'FAIL [11]: Invalid severity allowed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [11]: Invalid change severity rejected.';

    -- 12. Invalid report formats
    BEGIN
        INSERT INTO public.reports (comparison_id, format, storage_key, created_by)
        VALUES (v_comp1, 'docx', 's3://bucket/rep.docx', v_u1);
        RAISE EXCEPTION 'FAIL [12]: Invalid report format allowed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [12]: Invalid report format rejected.';

    -- 13. Invalid pull request conclusions
    BEGIN
        INSERT INTO public.pull_request_checks (project_id, repository_id, pr_number, head_sha, comparison_id, conclusion)
        VALUES (v_p1, v_repo1, 42, v_pr_sha, v_comp1, 'timed_out');
        RAISE EXCEPTION 'FAIL [13]: Invalid PR conclusion allowed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [13]: Invalid PR conclusion rejected.';

    -- 14. Duplicate pull request checks
    INSERT INTO public.pull_request_checks (project_id, repository_id, pr_number, head_sha, comparison_id, conclusion)
    VALUES (v_p1, v_repo1, 42, v_pr_sha, v_comp1, 'success');
    BEGIN
        INSERT INTO public.pull_request_checks (project_id, repository_id, pr_number, head_sha, comparison_id, conclusion)
        VALUES (v_p1, v_repo1, 42, v_pr_sha, v_comp1, 'failure');
        RAISE EXCEPTION 'FAIL [14]: Duplicate PR check allowed';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [14]: Duplicate pull request check rejected.';

    -- 15. Duplicate webhook deliveries
    INSERT INTO public.webhook_deliveries (delivery_id, event_type) VALUES ('gh-deliv-001', 'pull_request');
    BEGIN
        INSERT INTO public.webhook_deliveries (delivery_id, event_type) VALUES ('gh-deliv-001', 'pull_request');
        RAISE EXCEPTION 'FAIL [15]: Duplicate webhook delivery_id allowed';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [15]: Duplicate webhook delivery rejected.';

    -- 16 & 17. Audit log UPDATE & DELETE prevention (both privilege and trigger)
    SET LOCAL ROLE app_rw;
    PERFORM set_config('app.current_user_id', v_u1::text, true);
    BEGIN
        UPDATE public.audit_log SET event_type = 'tampered';
        RAISE EXCEPTION 'FAIL [16]: app_rw updated audit_log';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        DELETE FROM public.audit_log;
        RAISE EXCEPTION 'FAIL [17]: app_rw deleted audit_log';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RESET ROLE;

    -- Also verify trigger blocks even superuser/owner from mutating audit_log
    BEGIN
        UPDATE public.audit_log SET event_type = 'tampered';
        RAISE EXCEPTION 'FAIL [16b]: audit_log trigger failed to block UPDATE';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        DELETE FROM public.audit_log;
        RAISE EXCEPTION 'FAIL [17b]: audit_log trigger failed to block DELETE';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RAISE NOTICE 'PASS [16 & 17]: audit_log UPDATE and DELETE blocked.';

    -- 18. Foreign-key integrity
    BEGIN
        INSERT INTO public.projects (owner_id, name) VALUES ('99999999-9999-4999-8999-999999999999', 'Orphan');
        RAISE EXCEPTION 'FAIL [18]: Orphan project FK allowed';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
    RAISE NOTICE 'PASS [18]: Foreign-key integrity enforced.';

    -- 19. Unauthorized DB operations under configured RLS & roles
    -- Unauthenticated app_rw sees 0 projects
    SET LOCAL ROLE app_rw;
    PERFORM set_config('app.current_user_id', '', true);
    SELECT count(*) INTO v_cnt FROM public.projects;
    IF v_cnt <> 0 THEN RAISE EXCEPTION 'FAIL [19a]: Unauthenticated app_rw saw projects'; END IF;
    BEGIN
        EXECUTE 'DROP TABLE public.projects';
        RAISE EXCEPTION 'FAIL [19b]: app_rw allowed to DROP TABLE';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RESET ROLE;

    -- github_worker cannot INSERT into projects or DELETE comparisons
    SET LOCAL ROLE github_worker;
    BEGIN
        INSERT INTO public.projects (owner_id, name) VALUES (v_u1, 'Worker Evil');
        RAISE EXCEPTION 'FAIL [19c]: github_worker inserted into projects';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        DELETE FROM public.comparisons;
        RAISE EXCEPTION 'FAIL [19d]: github_worker deleted comparisons';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RESET ROLE;

    RAISE NOTICE 'PASS [19]: Unauthorized RLS and role operations blocked.';

    -- 20. Soft-deleted project/spec cannot be un-deleted by owner (0 rows) and invisible to other users
    SET LOCAL ROLE app_rw;
    PERFORM set_config('app.current_user_id', v_u1::text, true);
    UPDATE public.api_specs SET deleted_at = now() WHERE id = v_s1_old;
    UPDATE public.projects  SET deleted_at = now() WHERE id = v_p1;

    UPDATE public.projects SET deleted_at = NULL WHERE id = v_p1;
    GET DIAGNOSTICS v_cnt = ROW_COUNT;
    IF v_cnt <> 0 THEN
        RAISE EXCEPTION 'FAIL [20a]: Owner un-deleted soft-deleted project (% rows)', v_cnt;
    END IF;

    UPDATE public.api_specs SET deleted_at = NULL WHERE id = v_s1_old;
    GET DIAGNOSTICS v_cnt = ROW_COUNT;
    IF v_cnt <> 0 THEN
        RAISE EXCEPTION 'FAIL [20b]: Owner un-deleted soft-deleted api_spec (% rows)', v_cnt;
    END IF;

    PERFORM set_config('app.current_user_id', v_u2::text, true);
    SELECT count(*) INTO v_cnt FROM public.projects WHERE id = v_p1;
    IF v_cnt <> 0 THEN
        RAISE EXCEPTION 'FAIL [20c]: Other user saw soft-deleted project';
    END IF;
    SELECT count(*) INTO v_cnt FROM public.api_specs WHERE id = v_s1_old;
    IF v_cnt <> 0 THEN
        RAISE EXCEPTION 'FAIL [20d]: Other user saw soft-deleted api_spec';
    END IF;
    RESET ROLE;

    RAISE NOTICE 'PASS [20]: Soft-deleted project/spec cannot be un-deleted and is hidden from other users.';

    -- 21. comparison_worker context cannot read sensitive tables and cannot UPDATE non-pending/non-running comparisons
    RESET ROLE;
    INSERT INTO public.comparisons (
        id, project_id, old_spec_id, new_spec_id, status, triggered_by
    ) VALUES (
        '66666666-6666-4666-8666-666666666666',
        v_p1,
        v_s1_old,
        v_s1_new,
        'completed',
        'manual'
    );

    SET LOCAL ROLE app_rw;
    PERFORM set_config('app.current_user_id', '', true);
    PERFORM set_config('app.auth_context', 'comparison_worker', true);

    SELECT count(*) INTO v_cnt FROM public.users;
    IF v_cnt <> 0 THEN RAISE EXCEPTION 'FAIL [21a]: comparison_worker saw users (% rows)', v_cnt; END IF;

    SELECT count(*) INTO v_cnt FROM public.sessions;
    IF v_cnt <> 0 THEN RAISE EXCEPTION 'FAIL [21b]: comparison_worker saw sessions (% rows)', v_cnt; END IF;

    SELECT count(*) INTO v_cnt FROM public.password_reset_tokens;
    IF v_cnt <> 0 THEN RAISE EXCEPTION 'FAIL [21c]: comparison_worker saw password_reset_tokens (% rows)', v_cnt; END IF;

    SELECT count(*) INTO v_cnt FROM public.github_installations;
    IF v_cnt <> 0 THEN RAISE EXCEPTION 'FAIL [21d]: comparison_worker saw github_installations (% rows)', v_cnt; END IF;

    UPDATE public.comparisons
       SET status = 'failed', error_code = 'TAMPERED'
     WHERE id = '66666666-6666-4666-8666-666666666666';
    GET DIAGNOSTICS v_cnt = ROW_COUNT;
    IF v_cnt <> 0 THEN
        RAISE EXCEPTION 'FAIL [21e]: comparison_worker updated a non-pending (completed) comparison (% rows)', v_cnt;
    END IF;
    RESET ROLE;

    RAISE NOTICE 'PASS [21]: comparison_worker context denied sensitive tables and non-pending comparison updates.';
END
$$;

ROLLBACK;
