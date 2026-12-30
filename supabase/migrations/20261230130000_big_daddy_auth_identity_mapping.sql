-- Supabase Auth identity mapping for existing BigDaddy application users.
-- Preserve BigDaddy TEXT user IDs; Supabase Auth UUIDs are separate identities.
-- No wallet, bet, ledger, referral, or audit identifiers are changed.

CREATE TABLE IF NOT EXISTS public.big_daddy_auth_identities (
  bigdaddy_user_id TEXT PRIMARY KEY
    REFERENCES public.users(id) ON DELETE CASCADE,
  supabase_auth_user_id UUID NOT NULL UNIQUE
    REFERENCES auth.users(id) ON DELETE CASCADE,
  migrated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_big_daddy_auth_identities_auth_user
  ON public.big_daddy_auth_identities (supabase_auth_user_id);

ALTER TABLE public.big_daddy_auth_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.big_daddy_auth_identities FROM anon, authenticated;
GRANT ALL PRIVILEGES ON public.big_daddy_auth_identities TO service_role;

COMMENT ON TABLE public.big_daddy_auth_identities IS
  'Maps immutable BigDaddy application user IDs to Supabase Auth UUIDs; server-only access.';
