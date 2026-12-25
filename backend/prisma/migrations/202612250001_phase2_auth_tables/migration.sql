-- =============================================================================
-- Migration: 202612250001_phase2_auth_tables
-- Purpose  : Add missing Phase 2 authentication columns on public.users and
--            create roles, user_roles, sessions (with family_id, revoked_at,
--            replaced_by, last_used_at), password_reset_tokens,
--            email_verification_tokens, and login_attempts with RLS & grants.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Extend public.users with verification, active status, and soft-delete
-- -----------------------------------------------------------------------------
ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS email_verified_at timestamptz(6) NULL,
    ADD COLUMN IF NOT EXISTS is_active         boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS deleted_at        timestamptz(6) NULL;

CREATE INDEX IF NOT EXISTS idx_users_active_email
    ON public.users (lower(email))
    WHERE deleted_at IS NULL;

-- -----------------------------------------------------------------------------
-- 2. ROLES & USER_ROLES
-- -----------------------------------------------------------------------------
CREATE TABLE public.roles (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name        varchar(32) NOT NULL UNIQUE,
    description varchar(255) NOT NULL DEFAULT '',
    created_at  timestamptz(6) NOT NULL DEFAULT now(),
    updated_at  timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT chk_roles_name_format CHECK (name ~ '^[a-z][a-z0-9_]{1,31}$')
);

CREATE TRIGGER trg_roles_updated_at
    BEFORE UPDATE ON public.roles
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

INSERT INTO public.roles (name, description) VALUES
    ('admin', 'Platform administrator'),
    ('staff', 'Internal support/operations staff'),
    ('user',  'Standard authenticated user')
ON CONFLICT (name) DO NOTHING;

CREATE TABLE public.user_roles (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    role_id    uuid NOT NULL REFERENCES public.roles(id) ON DELETE RESTRICT,
    granted_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamptz(6) NOT NULL DEFAULT now(),
    updated_at timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT uq_user_roles_user_role UNIQUE (user_id, role_id)
);

CREATE INDEX idx_user_roles_user_id ON public.user_roles (user_id);
CREATE INDEX idx_user_roles_role_id ON public.user_roles (role_id);

CREATE TRIGGER trg_user_roles_updated_at
    BEFORE UPDATE ON public.user_roles
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 3. SESSIONS (Rotating opaque refresh tokens, family_id reuse detection)
-- -----------------------------------------------------------------------------
CREATE TABLE public.sessions (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    token_hash   bytea NOT NULL UNIQUE,
    family_id    uuid NOT NULL,
    replaced_by  uuid NULL REFERENCES public.sessions(id) ON DELETE SET NULL,
    ip_address   varchar(45) NULL,
    user_agent   varchar(512) NULL,
    expires_at   timestamptz(6) NOT NULL,
    revoked_at   timestamptz(6) NULL,
    last_used_at timestamptz(6) NOT NULL DEFAULT now(),
    created_at   timestamptz(6) NOT NULL DEFAULT now(),
    updated_at   timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT chk_sessions_token_hash_sha256 CHECK (octet_length(token_hash) = 32),
    CONSTRAINT chk_sessions_expires_after_created CHECK (expires_at > created_at)
);

CREATE INDEX idx_sessions_user_active
    ON public.sessions (user_id, created_at ASC)
    WHERE revoked_at IS NULL;
CREATE INDEX idx_sessions_family_id ON public.sessions (family_id);
CREATE INDEX idx_sessions_expires_at ON public.sessions (expires_at);

CREATE TRIGGER trg_sessions_updated_at
    BEFORE UPDATE ON public.sessions
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. PASSWORD_RESET_TOKENS & EMAIL_VERIFICATION_TOKENS
-- -----------------------------------------------------------------------------
CREATE TABLE public.password_reset_tokens (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    token_hash bytea NOT NULL UNIQUE,
    expires_at timestamptz(6) NOT NULL,
    used_at    timestamptz(6) NULL,
    created_at timestamptz(6) NOT NULL DEFAULT now(),
    updated_at timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT chk_prt_token_hash_sha256 CHECK (octet_length(token_hash) = 32),
    CONSTRAINT chk_prt_expires_after_created CHECK (expires_at > created_at)
);

CREATE INDEX idx_prt_user_id    ON public.password_reset_tokens (user_id);
CREATE INDEX idx_prt_expires_at ON public.password_reset_tokens (expires_at);

CREATE TRIGGER trg_prt_updated_at
    BEFORE UPDATE ON public.password_reset_tokens
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.email_verification_tokens (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    email      varchar(254) NOT NULL,
    token_hash bytea NOT NULL UNIQUE,
    expires_at timestamptz(6) NOT NULL,
    used_at    timestamptz(6) NULL,
    created_at timestamptz(6) NOT NULL DEFAULT now(),
    updated_at timestamptz(6) NOT NULL DEFAULT now(),

    CONSTRAINT chk_evt_token_hash_sha256 CHECK (octet_length(token_hash) = 32),
    CONSTRAINT chk_evt_expires_after_created CHECK (expires_at > created_at)
);

CREATE INDEX idx_evt_user_id    ON public.email_verification_tokens (user_id);
CREATE INDEX idx_evt_expires_at ON public.email_verification_tokens (expires_at);

CREATE TRIGGER trg_evt_updated_at
    BEFORE UPDATE ON public.email_verification_tokens
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 5. LOGIN_ATTEMPTS (Brute-force tracking)
-- -----------------------------------------------------------------------------
CREATE TABLE public.login_attempts (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email          varchar(254) NOT NULL,
    user_id        uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
    ip_address     varchar(45) NOT NULL,
    user_agent     varchar(512) NULL,
    succeeded      boolean NOT NULL,
    failure_reason varchar(64) NULL,
    created_at     timestamptz(6) NOT NULL DEFAULT now()
);

CREATE INDEX idx_login_attempts_email_ip_time
    ON public.login_attempts (lower(email), ip_address, created_at DESC);
CREATE INDEX idx_login_attempts_created_at
    ON public.login_attempts (created_at DESC);

-- -----------------------------------------------------------------------------
-- 6. Grants & RLS for Phase 2 Auth Tables
-- -----------------------------------------------------------------------------
GRANT SELECT                         ON public.roles                     TO app_rw, app_ro;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_roles                TO app_rw;
GRANT SELECT                         ON public.user_roles                TO app_ro;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sessions                  TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.password_reset_tokens     TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.email_verification_tokens TO app_rw;
GRANT SELECT, INSERT                 ON public.login_attempts            TO app_rw;
GRANT SELECT                         ON public.login_attempts            TO app_ro;

ALTER TABLE public.roles                     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roles                     FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.user_roles                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles                FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.sessions                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions                  FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.password_reset_tokens     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_reset_tokens     FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.email_verification_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_verification_tokens FORCE  ROW LEVEL SECURITY;

ALTER TABLE public.login_attempts            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_attempts            FORCE  ROW LEVEL SECURITY;

-- Allow public_auth context on users for login/verify/reset/resend flows
CREATE POLICY users_select_public_auth ON public.users
    FOR SELECT USING (public.current_app_auth_context() = 'public_auth');

CREATE POLICY users_update_public_auth ON public.users
    FOR UPDATE
    USING (public.current_app_auth_context() = 'public_auth')
    WITH CHECK (public.current_app_auth_context() = 'public_auth');

-- ROLES
CREATE POLICY roles_select_auth ON public.roles
    FOR SELECT USING (
        public.current_app_user_id() IS NOT NULL
        OR public.current_app_auth_context() = 'public_auth'
    );

-- USER_ROLES
CREATE POLICY user_roles_select_self_or_auth ON public.user_roles
    FOR SELECT USING (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    );

CREATE POLICY user_roles_insert_auth ON public.user_roles
    FOR INSERT WITH CHECK (public.current_app_auth_context() = 'public_auth');

-- SESSIONS
CREATE POLICY sessions_select_self_or_auth ON public.sessions
    FOR SELECT USING (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    );

CREATE POLICY sessions_insert_self_or_auth ON public.sessions
    FOR INSERT WITH CHECK (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    );

CREATE POLICY sessions_update_self_or_auth ON public.sessions
    FOR UPDATE
    USING (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    )
    WITH CHECK (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    );

CREATE POLICY sessions_delete_self_or_auth ON public.sessions
    FOR DELETE USING (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    );

-- PASSWORD_RESET_TOKENS
CREATE POLICY prt_all_auth ON public.password_reset_tokens
    FOR ALL
    USING (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    )
    WITH CHECK (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    );

-- EMAIL_VERIFICATION_TOKENS
CREATE POLICY evt_all_auth ON public.email_verification_tokens
    FOR ALL
    USING (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    )
    WITH CHECK (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    );

-- LOGIN_ATTEMPTS
CREATE POLICY login_attempts_select_auth ON public.login_attempts
    FOR SELECT USING (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    );

CREATE POLICY login_attempts_insert_auth ON public.login_attempts
    FOR INSERT WITH CHECK (
        user_id = public.current_app_user_id()
        OR public.current_app_auth_context() = 'public_auth'
    );

COMMIT;
